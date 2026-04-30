import path from 'path';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import initSqlJs from 'sql.js';

async function openSqlJsDb(filePath: string) {
  const SQL = await initSqlJs({
    locateFile: (file: string) => require.resolve('sql.js/dist/' + file),
  });
  const data = await fs.readFile(filePath);
  const db = new SQL.Database(new Uint8Array(data));
  return { SQL, db };
}

function queryOneByKey(db: any, key: string): { value: string } | null {
  const stmt = db.prepare('SELECT value FROM ItemTable WHERE [key] = ?');
  stmt.bind([key]);
  const row = stmt.step() ? (stmt.getAsObject() as any) : null;
  stmt.free();
  return row;
}

function queryAll(db: any, sql: string): { key: string; value: string }[] {
  const res = db.exec(sql);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  const keyIdx = columns.indexOf('key');
  const valueIdx = columns.indexOf('value');
  return values.map((row: any[]) => ({ key: row[keyIdx], value: row[valueIdx] }));
}

export interface WorkspaceInfo {
  id: string;
  path: string;
  folder?: string;
  lastModified: string;
  inputCount: number;
  sessionCount: number;
}

export interface InputHistoryItem {
  inputText: string;
  parsedQuery: any[];
  multiMedia: any[];
}

export interface SessionMeta {
  sessionId: string;
  isCurrent?: boolean;
}

export interface WorkspaceChatData {
  workspaceId: string;
  folder?: string;
  sessions: SessionMeta[];
  inputHistory: InputHistoryItem[];
  sessionAgentMap: Record<string, string>;
  sessionModelMap: Record<string, Record<string, string>>;
}

export function getWorkspaceStoragePath(): string {
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData/Roaming/Trae CN/User/workspaceStorage');
  } else {
    return path.join(os.homedir(), 'Library/Application Support/Trae/User/workspaceStorage');
  }
}

export async function getWorkspaces(): Promise<WorkspaceInfo[]> {
  const workspacePath = process.env.WORKSPACE_PATH || getWorkspaceStoragePath();
  const workspaces: WorkspaceInfo[] = [];

  if (!existsSync(workspacePath)) {
    return workspaces;
  }

  const entries = await fs.readdir(workspacePath, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const dbPath = path.join(workspacePath, entry.name, 'state.vscdb');
    const workspaceJsonPath = path.join(workspacePath, entry.name, 'workspace.json');

    if (!existsSync(dbPath)) {
      continue;
    }

    try {
      const stats = await fs.stat(dbPath);
      const { db } = await openSqlJsDb(dbPath);

      let inputCount = 0;
      let sessionCount = 0;

      const historyResult = queryOneByKey(db, 'icube-ai-agent-storage-input-history');
      if (historyResult?.value) {
        try {
          const historyData = JSON.parse(historyResult.value);
          if (Array.isArray(historyData)) {
            inputCount = historyData.length;
          }
        } catch (_) {}
      }

      const agentResult = queryOneByKey(db, 'memento/icube-ai-agent-storage');
      if (agentResult?.value) {
        try {
          const agentData = JSON.parse(agentResult.value);
          if (agentData.list && Array.isArray(agentData.list)) {
            sessionCount = agentData.list.length;
          }
        } catch (_) {}
      }

      let folder: string | undefined;
      try {
        const workspaceData = JSON.parse(await fs.readFile(workspaceJsonPath, 'utf-8'));
        folder = workspaceData.folder;
      } catch (_) {}

      workspaces.push({
        id: entry.name,
        path: dbPath,
        folder,
        lastModified: stats.mtime.toISOString(),
        inputCount,
        sessionCount
      });

      db.close();
    } catch (_) {}
  }

  return workspaces;
}

export async function getWorkspaceChatData(dbPath: string): Promise<WorkspaceChatData | null> {
  try {
    const { db } = await openSqlJsDb(dbPath);

    const result: WorkspaceChatData = {
      workspaceId: '',
      sessions: [],
      inputHistory: [],
      sessionAgentMap: {},
      sessionModelMap: {}
    };

    const agentResult = queryOneByKey(db, 'memento/icube-ai-agent-storage');
    if (agentResult?.value) {
      try {
        const agentData = JSON.parse(agentResult.value);
        if (agentData.list && Array.isArray(agentData.list)) {
          result.sessions = agentData.list.map((item: any) => ({
            sessionId: item.sessionId || item.id,
            isCurrent: item.isCurrent || false
          }));
        }
      } catch (_) {}
    }

    const historyResult = queryOneByKey(db, 'icube-ai-agent-storage-input-history');
    if (historyResult?.value) {
      try {
        const historyData = JSON.parse(historyResult.value);
        if (Array.isArray(historyData)) {
          result.inputHistory = historyData;
        }
      } catch (_) {}
    }

    const agentMapResult = queryOneByKey(db, 'icube_session_agent_map');
    if (agentMapResult?.value) {
      try {
        result.sessionAgentMap = JSON.parse(agentMapResult.value);
      } catch (_) {}
    }

    const modelMapKeySuffix = '_ai-chat:sessionRelation:modelMap';
    const modelMapRows = queryAll(db, `SELECT [key], value FROM ItemTable WHERE [key] LIKE '%${modelMapKeySuffix}'`);
    for (const row of modelMapRows) {
      try {
        result.sessionModelMap = JSON.parse(row.value);
        break;
      } catch (_) {}
    }

    db.close();
    return result;
  } catch (error) {
    console.error('Error reading workspace chat data:', error);
    return null;
  }
}

export async function getWorkspaceLastModified(): Promise<string | null> {
  const workspacePath = process.env.WORKSPACE_PATH || getWorkspaceStoragePath();
  if (!existsSync(workspacePath)) {
    return null;
  }

  try {
    const entries = await fs.readdir(workspacePath, { withFileTypes: true });
    let latest: Date | null = null;

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const dbPath = path.join(workspacePath, entry.name, 'state.vscdb');
        if (existsSync(dbPath)) {
          const stats = await fs.stat(dbPath);
          if (!latest || stats.mtime > latest) {
            latest = stats.mtime;
          }
        }
      }
    }

    return latest ? latest.toISOString() : null;
  } catch (_) {
    return null;
  }
}
