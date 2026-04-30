import * as vscode from 'vscode';
import fs from 'fs/promises';
import { existsSync, watch, FSWatcher } from 'fs';
import path from 'path';
import {
  getAgentLogFile,
  parseLogFile,
  parseLogFileIncremental,
  groupByConversation,
  HistoryEvent,
  Conversation,
  getLogBasePath,
  getAllAgentLogFiles,
} from './logParser';
import { formatConversationMarkdown, sanitizeFileName } from './chatFormatter';

export class SyncEngine {
  private statusBarItem: vscode.StatusBarItem;
  private pollTimer: NodeJS.Timeout | null = null;
  private fileWatcher: FSWatcher | null = null;
  private isSyncing = false;
  private outputChannel: vscode.OutputChannel;
  private autoSyncEnabled = true;
  private lastLogOffset = 0;
  private knownConversationIds = new Set<string>();
  private currentLogFilePath: string | null = null;

  constructor(context: vscode.ExtensionContext) {
    this.outputChannel = vscode.window.createOutputChannel('Trae Chats Sync');
    context.subscriptions.push(this.outputChannel);

    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBarItem.command = 'traechat-sync.syncNow';
    this.updateStatusBar('idle');
    this.statusBarItem.show();
    context.subscriptions.push(this.statusBarItem);
  }

  private updateStatusBar(state: string, extra?: string) {
    switch (state) {
      case 'idle':
        this.statusBarItem.text = '$(sync) Trae Sync';
        this.statusBarItem.tooltip = 'Trae Chats Sync - Click to sync now';
        this.statusBarItem.backgroundColor = undefined;
        break;
      case 'syncing':
        this.statusBarItem.text = '$(sync~spin) Syncing...';
        this.statusBarItem.tooltip = 'Trae Chats Sync - Syncing in progress';
        this.statusBarItem.backgroundColor = undefined;
        break;
      case 'synced':
        this.statusBarItem.text = `$(check) Trae Sync${extra ? ` (${extra})` : ''}`;
        this.statusBarItem.tooltip = 'Trae Chats Sync - All synced';
        this.statusBarItem.backgroundColor = undefined;
        break;
      case 'watching':
        this.statusBarItem.text = `$(eye) Trae Sync${extra ? ` (${extra})` : ''}`;
        this.statusBarItem.tooltip = 'Trae Chats Sync - Watching for new chats';
        this.statusBarItem.backgroundColor = undefined;
        break;
      case 'error':
        this.statusBarItem.text = '$(error) Trae Sync';
        this.statusBarItem.tooltip = `Trae Chats Sync - Error: ${extra || 'unknown'}`;
        this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        break;
      case 'disabled':
        this.statusBarItem.text = '$(sync-ignored) Trae Sync';
        this.statusBarItem.tooltip = 'Trae Chats Sync - Auto-sync disabled';
        this.statusBarItem.backgroundColor = undefined;
        break;
    }
  }

  startWatching() {
    const config = vscode.workspace.getConfiguration('traechat-sync');
    this.autoSyncEnabled = config.get<boolean>('autoSync', true);

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    if (this.fileWatcher) {
      this.fileWatcher.close();
      this.fileWatcher = null;
    }

    this.outputChannel.appendLine(`Starting watcher, autoSync: ${this.autoSyncEnabled}`);

    if (!this.autoSyncEnabled) {
      this.updateStatusBar('disabled');
      return;
    }

    this.performInitialSync();
    this.startLogWatcher();

    const interval = Math.max(config.get<number>('pollInterval', 30000), 10000);
    this.pollTimer = setInterval(() => this.checkLogRotation(), interval);
  }

  stopWatching() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.fileWatcher) {
      this.fileWatcher.close();
      this.fileWatcher = null;
    }
    this.outputChannel.appendLine('Watcher stopped');
  }

  toggleAutoSync() {
    const config = vscode.workspace.getConfiguration('traechat-sync');
    const current = config.get<boolean>('autoSync', true);
    config.update('autoSync', !current, vscode.ConfigurationTarget.Global);
    this.autoSyncEnabled = !current;
    this.outputChannel.appendLine(`Auto-sync toggled: ${this.autoSyncEnabled}`);

    if (this.autoSyncEnabled) {
      this.startWatching();
      vscode.window.showInformationMessage('Trae Chats Sync: Auto-sync enabled');
    } else {
      this.stopWatching();
      this.updateStatusBar('disabled');
      vscode.window.showInformationMessage('Trae Chats Sync: Auto-sync disabled');
    }
  }

  private async performInitialSync() {
    this.outputChannel.appendLine('Performing initial sync from logs...');
    await this.syncFromLogs(false);
  }

  private async startLogWatcher() {
    try {
      const logFile = await getAgentLogFile();
      if (!logFile) {
        this.outputChannel.appendLine('No agent log file found, will retry on next check');
        return;
      }

      this.currentLogFilePath = logFile;
      const stat = await fs.stat(logFile);
      this.lastLogOffset = stat.size;

      this.outputChannel.appendLine(`Watching log file: ${logFile} (offset: ${this.lastLogOffset})`);
      this.updateStatusBar('watching');

      const watchDir = path.dirname(logFile);
      const watchFile = path.basename(logFile);

      this.fileWatcher = watch(watchDir, (eventType, filename) => {
        if (filename === watchFile) {
          this.onLogFileChange();
        }
      });

      this.fileWatcher.on('error', (err) => {
        this.outputChannel.appendLine(`File watcher error: ${err}`);
      });
    } catch (error) {
      this.outputChannel.appendLine(`Failed to start log watcher: ${error}`);
    }
  }

  private async onLogFileChange() {
    if (this.isSyncing) {
      return;
    }

    try {
      if (!this.currentLogFilePath || !existsSync(this.currentLogFilePath)) {
        return;
      }

      const { events, newOffset } = await parseLogFileIncremental(
        this.currentLogFilePath,
        this.lastLogOffset
      );

      this.lastLogOffset = newOffset;

      if (events.length > 0) {
        this.outputChannel.appendLine(`Detected ${events.length} new history events`);
        await this.processNewEvents(events);
      }
    } catch (error) {
      this.outputChannel.appendLine(`Error processing log change: ${error}`);
    }
  }

  private async checkLogRotation() {
    try {
      const newLogFile = await getAgentLogFile();
      if (newLogFile !== this.currentLogFilePath) {
        this.outputChannel.appendLine(`Log file changed: ${this.currentLogFilePath} -> ${newLogFile}`);
        if (this.fileWatcher) {
          this.fileWatcher.close();
          this.fileWatcher = null;
        }
        this.lastLogOffset = 0;
        this.knownConversationIds.clear();
        await this.startLogWatcher();
        await this.syncFromLogs(false);
      }
    } catch (error) {
      this.outputChannel.appendLine(`Error checking log rotation: ${error}`);
    }
  }

  private async processNewEvents(events: HistoryEvent[]) {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      return;
    }

    const config = vscode.workspace.getConfiguration('traechat-sync');
    const syncFolderName = config.get<string>('syncFolderName', '.trae-chats');
    const includeMetadata = config.get<boolean>('includeMetadata', true);
    const targetRoot = workspaceFolders[0].uri.fsPath;
    const syncDir = path.join(targetRoot, syncFolderName);

    const currentWorkspaceFsPath = workspaceFolders[0].uri.fsPath.replace(/\\/g, '/');

    const conversations = groupByConversation(events);
    let newCount = 0;

    for (const [convId, conv] of conversations) {
      const convWorkspace = conv.workspaceFolder?.replace(/\\/g, '/');
      if (convWorkspace && convWorkspace !== currentWorkspaceFsPath) {
        continue;
      }

      const hasUserInput = conv.events.some(e => e.source === 'user_input');
      if (!hasUserInput) {
        continue;
      }

      await this.writeConversationFile(conv, syncDir, includeMetadata);
      this.knownConversationIds.add(convId);
      newCount++;
    }

    if (newCount > 0) {
      this.updateStatusBar('watching', `${this.knownConversationIds.size} convs`);
      this.outputChannel.appendLine(`Processed ${newCount} new conversations`);
    }
  }

  private async writeConversationFile(
    conv: Conversation,
    syncDir: string,
    includeMetadata: boolean
  ): Promise<void> {
    await fs.mkdir(syncDir, { recursive: true });

    const firstEvent = conv.events[0];
    const dateStr = firstEvent?.createdAt
      ? new Date(firstEvent.createdAt * 1000).toISOString().slice(0, 10)
      : 'unknown-date';

    let title = '';
    for (const event of conv.events) {
      for (const msg of event.messages) {
        if (msg.role === 'user') {
          const input = this.extractUserInput(msg.content);
          if (input) {
            title = input.split('\n')[0].trim().slice(0, 40);
            break;
          }
        }
      }
      if (title) break;
    }

    const safeName = sanitizeFileName(title || conv.conversationId.slice(0, 8));
    const fileName = `${dateStr}_${safeName}.md`;
    const filePath = path.join(syncDir, fileName);

    const existing = await this.loadExistingConversation(filePath, conv.conversationId);
    const mergedConv = existing
      ? this.mergeConversations(existing, conv)
      : conv;

    const content = formatConversationMarkdown(mergedConv, includeMetadata);
    await fs.writeFile(filePath, content, 'utf-8');
    this.outputChannel.appendLine(`Written: ${fileName} (${mergedConv.events.length} events)`);
  }

  private extractUserInput(content: string): string {
    const match = content.match(/<user_input>\s*\n([\s\S]*?)\n<\/user_input>/);
    return match ? match[1].trim() : '';
  }

  private async loadExistingConversation(
    filePath: string,
    conversationId: string
  ): Promise<Conversation | null> {
    if (!existsSync(filePath)) {
      return null;
    }

    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const idMatch = content.match(/\*\*会话ID\*\*\s*\|\s*([a-f0-9]+)/);
      if (idMatch && idMatch[1] === conversationId) {
        return {
          conversationId,
          events: [],
        };
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  private mergeConversations(existing: Conversation, newConv: Conversation): Conversation {
    const eventMap = new Map<string, HistoryEvent>();

    for (const e of existing.events) {
      eventMap.set(e.historyId, e);
    }
    for (const e of newConv.events) {
      eventMap.set(e.historyId, e);
    }

    const mergedEvents = Array.from(eventMap.values()).sort((a, b) => a.createdAt - b.createdAt);

    return {
      conversationId: newConv.conversationId,
      events: mergedEvents,
      workspaceFolder: newConv.workspaceFolder || existing.workspaceFolder,
      workspaceId: newConv.workspaceId || existing.workspaceId,
    };
  }

  async syncFromLogs(fullSync: boolean = true): Promise<{ synced: number; skipped: number }> {
    if (this.isSyncing) {
      this.outputChannel.appendLine('Sync already in progress, skipping');
      return { synced: 0, skipped: 0 };
    }

    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      this.outputChannel.appendLine('No workspace folder open, cannot sync');
      this.updateStatusBar('error', 'No workspace');
      return { synced: 0, skipped: 0 };
    }

    this.isSyncing = true;
    this.updateStatusBar('syncing');

    const config = vscode.workspace.getConfiguration('traechat-sync');
    const syncFolderName = config.get<string>('syncFolderName', '.trae-chats');
    const includeMetadata = config.get<boolean>('includeMetadata', true);
    const targetRoot = workspaceFolders[0].uri.fsPath;
    const syncDir = path.join(targetRoot, syncFolderName);
    const currentWorkspaceFsPath = workspaceFolders[0].uri.fsPath.replace(/\\/g, '/');

    let syncedCount = 0;
    let skippedCount = 0;

    try {
      const logFiles = fullSync ? await getAllAgentLogFiles() : [];
      const latestLog = await getAgentLogFile();
      if (logFiles.length === 0 && !latestLog) {
        this.outputChannel.appendLine('No agent log file found');
        this.updateStatusBar('error', 'No log file');
        this.isSyncing = false;
        return { synced: 0, skipped: 0 };
      }

      if (fullSync && latestLog && !logFiles.includes(latestLog)) {
        logFiles.push(latestLog);
      }

      if (!fullSync && latestLog) {
        logFiles.push(latestLog);
      }

      this.currentLogFilePath = latestLog;
      this.outputChannel.appendLine(`Parsing ${logFiles.length} log file(s)`);

      let allEvents: HistoryEvent[] = [];
      for (const logFile of logFiles) {
        this.outputChannel.appendLine(`  Parsing: ${logFile}`);
        const events = await parseLogFile(logFile);
        this.outputChannel.appendLine(`  Found ${events.length} events`);
        allEvents = allEvents.concat(events);
      }

      this.outputChannel.appendLine(`Total ${allEvents.length} history events from all logs`);

      const conversations = groupByConversation(allEvents);
      this.outputChannel.appendLine(`Found ${conversations.size} unique conversations`);

      for (const [convId, conv] of conversations) {
        const convWorkspace = conv.workspaceFolder?.replace(/\\/g, '/');
        if (!fullSync && convWorkspace && convWorkspace !== currentWorkspaceFsPath) {
          skippedCount++;
          continue;
        }

        const hasUserInput = conv.events.some(e => e.source === 'user_input');
        if (!hasUserInput) {
          skippedCount++;
          continue;
        }

        await this.writeConversationFile(conv, syncDir, includeMetadata);
        this.knownConversationIds.add(convId);
        syncedCount++;
      }

      if (latestLog) {
        const stat = await fs.stat(latestLog);
        this.lastLogOffset = stat.size;
      }

      this.updateStatusBar('watching', `${syncedCount} convs`);
      if (syncedCount > 0 && fullSync) {
        vscode.window.showInformationMessage(`Trae Chats Sync: ${syncedCount} conversations synced from logs`);
      }
      this.outputChannel.appendLine(`Sync complete: ${syncedCount} synced, ${skippedCount} skipped`);
    } catch (error) {
      this.outputChannel.appendLine(`Sync error: ${error}`);
      this.updateStatusBar('error', String(error));
      vscode.window.showErrorMessage(`Trae Chats Sync error: ${error}`);
    } finally {
      this.isSyncing = false;
    }

    return { synced: syncedCount, skipped: skippedCount };
  }

  async syncAllChats(): Promise<{ synced: number; skipped: number }> {
    return this.syncFromLogs(true);
  }

  async openSyncFolder() {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      vscode.window.showWarningMessage('No workspace folder open');
      return;
    }

    const config = vscode.workspace.getConfiguration('traechat-sync');
    const syncFolderName = config.get<string>('syncFolderName', '.trae-chats');
    const syncDir = path.join(workspaceFolders[0].uri.fsPath, syncFolderName);

    if (!existsSync(syncDir)) {
      vscode.window.showWarningMessage('Sync folder does not exist yet. Run a sync first.');
      return;
    }

    const uri = vscode.Uri.file(syncDir);
    await vscode.commands.executeCommand('revealFileInOS', uri);
  }

  dispose() {
    this.stopWatching();
    this.statusBarItem.dispose();
    this.outputChannel.dispose();
  }
}
