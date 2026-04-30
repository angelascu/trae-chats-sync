import * as vscode from 'vscode';
import { SyncEngine } from './syncEngine';

let syncEngine: SyncEngine | null = null;

export function activate(context: vscode.ExtensionContext) {
  syncEngine = new SyncEngine(context);

  const syncNowCmd = vscode.commands.registerCommand('traechat-sync.syncNow', async () => {
    if (!syncEngine) { return; }
    const result = await syncEngine.syncAllChats();
    if (result.synced === 0 && result.skipped === 0) {
      vscode.window.showInformationMessage('No chats to sync. Make sure a workspace folder is open and Trae has chat data.');
    }
  });

  const toggleAutoSyncCmd = vscode.commands.registerCommand('traechat-sync.toggleAutoSync', () => {
    syncEngine?.toggleAutoSync();
  });

  const openSyncFolderCmd = vscode.commands.registerCommand('traechat-sync.openSyncFolder', () => {
    syncEngine?.openSyncFolder();
  });

  context.subscriptions.push(syncNowCmd, toggleAutoSyncCmd, openSyncFolderCmd);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('traechat-sync')) {
        syncEngine?.startWatching();
      }
    })
  );

  syncEngine.startWatching();
}

export function deactivate() {
  syncEngine?.dispose();
  syncEngine = null;
}
