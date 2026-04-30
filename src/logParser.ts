import fs from 'fs/promises';
import { existsSync, watch, FSWatcher } from 'fs';
import path from 'path';
import os from 'os';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface HistoryEvent {
  historyId: string;
  conversationId: string;
  sessionId: string | null;
  taskId: string;
  agentRunId: string | null;
  messages: ChatMessage[];
  source: string;
  agentType: string;
  agentName: string;
  createdAt: number;
  tokenUsage: number;
  workspaceFolder?: string;
  workspaceId?: string;
}

export interface Conversation {
  conversationId: string;
  events: HistoryEvent[];
  workspaceFolder?: string;
  workspaceId?: string;
}

const HISTORY_EVENT_REGEX = /History:\s*HistoryEvent\s*\{/;

export function getLogBasePath(): string {
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData/Roaming/Trae CN/logs');
  }
  return path.join(os.homedir(), 'Library/Logs/Trae/logs');
}

export async function getAgentLogDirs(): Promise<string[]> {
  const basePath = getLogBasePath();
  if (!existsSync(basePath)) {
    return [];
  }

  const entries = await fs.readdir(basePath, { withFileTypes: true });
  return entries
    .filter(e => e.isDirectory() && /^\d{8}T\d{6}$/.test(e.name))
    .map(e => path.join(basePath, e.name))
    .sort();
}

export async function getAgentLogFile(): Promise<string | null> {
  const dirs = await getAgentLogDirs();
  const reversed = [...dirs].reverse();

  for (const logDir of reversed) {
    const modularDir = path.join(logDir, 'Modular');
    if (!existsSync(modularDir)) {
      continue;
    }

    const entries = await fs.readdir(modularDir);
    const agentLog = entries.find(e => e.startsWith('ai-agent_') && e.endsWith('_stdout.log'));
    if (agentLog) {
      return path.join(modularDir, agentLog);
    }
  }

  return null;
}

export async function getAllAgentLogFiles(): Promise<string[]> {
  const dirs = await getAgentLogDirs();
  const files: string[] = [];

  for (const logDir of dirs) {
    const modularDir = path.join(logDir, 'Modular');
    if (!existsSync(modularDir)) {
      continue;
    }

    const entries = await fs.readdir(modularDir);
    const agentLog = entries.find(e => e.startsWith('ai-agent_') && e.endsWith('_stdout.log'));
    if (agentLog) {
      files.push(path.join(modularDir, agentLog));
    }
  }

  return files;
}

function extractQuotedString(line: string, prefix: string): string | null {
  const startIdx = line.indexOf(prefix);
  if (startIdx === -1) {
    return null;
  }

  const quoteStart = startIdx + prefix.length;
  if (quoteStart >= line.length || line[quoteStart] !== '"') {
    return null;
  }

  let i = quoteStart + 1;
  const chars: string[] = [];
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      if (i + 1 < line.length) {
        chars.push(line[i]);
        chars.push(line[i + 1]);
        i += 2;
      } else {
        break;
      }
    } else if (ch === '"') {
      break;
    } else {
      chars.push(ch);
      i++;
    }
  }

  return chars.join('');
}

function unescapeRustString(s: string): string {
  return s
    .replace(/\\\\/g, '\x00BS\x00')
    .replace(/\\"/g, '"')
    .replace(/\\u003c/g, '<')
    .replace(/\\u003e/g, '>')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\x00BS\x00/g, '\\');
}

export function parseHistoryEventFromLine(line: string): HistoryEvent | null {
  if (!HISTORY_EVENT_REGEX.test(line)) {
    return null;
  }

  try {
    const conversationIdMatch = line.match(/conversation_id:\s*"([^"]+)"/);
    if (!conversationIdMatch) {
      return null;
    }

    const historyIdMatch = line.match(/history_id:\s*"([^"]+)"/);
    const sessionIdMatch = line.match(/session_id:\s*Some\("([^"]+)"\)/);
    const taskIdMatch = line.match(/task_id:\s*"([^"]+)"/);
    const agentRunIdMatch = line.match(/agent_run_id:\s*Some\("([^"]+)"\)/);
    const agentIdMatch = line.match(/agent_id:\s*"([^"]+)"/);
    const agentNameMatch = line.match(/agent_name:\s*"([^"]+)"/);
    const agentTypeMatch = line.match(/agent_type:\s*"([^"]+)"/);
    const sourceMatch = line.match(/source:\s*"([^"]+)"/);
    const createdAtMatch = line.match(/created_at:\s*(\d+)/);
    const tokenUsageMatch = line.match(/token_usage:\s*(\d+)/);

    const messagesRaw = extractQuotedString(line, 'messages: ');
    let messages: ChatMessage[] = [];

    if (messagesRaw) {
      try {
        const rawJson = unescapeRustString(messagesRaw);
        const parsed = JSON.parse(rawJson);
        if (parsed && parsed.raw_messages && Array.isArray(parsed.raw_messages)) {
          messages = parsed.raw_messages.map((msg: any) => {
            const contentParts: string[] = [];
            if (msg.content && Array.isArray(msg.content)) {
              for (const part of msg.content) {
                if (part.type === 'text' && part.text) {
                  contentParts.push(part.text);
                }
              }
            } else if (typeof msg.content === 'string') {
              contentParts.push(msg.content);
            }

            const chatMsg: ChatMessage = {
              role: msg.role || 'unknown',
              content: contentParts.join('\n'),
            };

            if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
              chatMsg.toolCalls = msg.tool_calls.map((tc: any) => ({
                id: tc.id || '',
                name: tc.function_call?.name || tc.function?.name || '',
                arguments: tc.function_call?.arguments || tc.function?.arguments || '',
              }));
            }

            if (msg.tool_call_id) {
              chatMsg.toolCallId = msg.tool_call_id;
            }

            return chatMsg;
          });
        }
      } catch (e) {
        // ignore parse errors for individual messages
      }
    }

    let workspaceFolder: string | undefined;
    let workspaceId: string | undefined;
    const extraInfoRaw = extractQuotedString(line, 'extra_info: Some(');
    if (extraInfoRaw) {
      try {
        const extraJson = unescapeRustString(extraInfoRaw);
        const extra = JSON.parse(extraJson);
        workspaceFolder = extra.workspace_folder;
        workspaceId = extra.workspace_id;
      } catch (_) {}
    }

    return {
      historyId: historyIdMatch?.[1] || '',
      conversationId: conversationIdMatch[1],
      sessionId: sessionIdMatch?.[1] || null,
      taskId: taskIdMatch?.[1] || '',
      agentRunId: agentRunIdMatch?.[1] || null,
      messages,
      source: sourceMatch?.[1] || '',
      agentType: agentTypeMatch?.[1] || agentIdMatch?.[1] || '',
      agentName: agentNameMatch?.[1] || '',
      createdAt: createdAtMatch ? parseInt(createdAtMatch[1]) : 0,
      tokenUsage: tokenUsageMatch ? parseInt(tokenUsageMatch[1]) : 0,
      workspaceFolder,
      workspaceId,
    };
  } catch (_) {
    return null;
  }
}

function extractUserInput(content: string | undefined): string {
  if (!content) return '';
  const userInputMatch = content.match(/<user_input>\s*\n([\s\S]*?)\n<\/user_input>/);
  if (userInputMatch) {
    return userInputMatch[1].trim();
  }
  return '';
}

function cleanSystemReminders(content: string | undefined): string {
  if (!content) return '';
  return content
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<user_input>[\s\S]*?<\/user_input>/g, '')
    .trim();
}

export function getUserMessageContent(msg: ChatMessage): string {
  const userInput = extractUserInput(msg.content);
  if (userInput) {
    return userInput;
  }
  const cleaned = cleanSystemReminders(msg.content);
  return cleaned;
}

export function getAssistantMessageContent(msg: ChatMessage): string {
  let parts: string[] = [];

  const textContent = msg.content
    .replace(/<toolcall_status>[\s\S]*?<\/toolcall_status>/g, '')
    .replace(/<toolcall_result>[\s\S]*?<\/toolcall_result>/g, '')
    .replace(/<command_run_logs>[\s\S]*?<\/command_run_logs>/g, '')
    .trim();

  if (textContent) {
    parts.push(textContent);
  }

  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      parts.push(`[Tool: ${tc.name}]`);
    }
  }

  return parts.join('\n\n');
}

export function getToolResultContent(msg: ChatMessage): string {
  const resultMatch = msg.content.match(/<toolcall_result>([\s\S]*?)<\/toolcall_result>/);
  if (resultMatch) {
    return resultMatch[1].trim();
  }
  return msg.content.trim();
}

export async function parseLogFile(filePath: string): Promise<HistoryEvent[]> {
  if (!existsSync(filePath)) {
    return [];
  }

  const content = await fs.readFile(filePath, 'utf-8');
  const lines = content.split('\n');
  const events: HistoryEvent[] = [];

  for (const line of lines) {
    const event = parseHistoryEventFromLine(line);
    if (event) {
      events.push(event);
    }
  }

  return events;
}

export async function parseLogFileIncremental(
  filePath: string,
  offset: number
): Promise<{ events: HistoryEvent[]; newOffset: number }> {
  if (!existsSync(filePath)) {
    return { events: [], newOffset: offset };
  }

  const stat = await fs.stat(filePath);
  const fileSize = stat.size;

  if (fileSize <= offset) {
    return { events: [], newOffset: offset };
  }

  const stream = require('fs').createReadStream(filePath, {
    start: offset,
    encoding: 'utf-8',
  });

  const chunks: string[] = [];
  await new Promise<void>((resolve, reject) => {
    stream.on('data', (chunk: string) => chunks.push(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });

  const newContent = chunks.join('');
  const lines = newContent.split('\n');
  const events: HistoryEvent[] = [];

  for (const line of lines) {
    const event = parseHistoryEventFromLine(line);
    if (event) {
      events.push(event);
    }
  }

  return { events, newOffset: fileSize };
}

export function groupByConversation(events: HistoryEvent[]): Map<string, Conversation> {
  const conversations = new Map<string, Conversation>();

  for (const event of events) {
    const convId = event.conversationId;
    if (!conversations.has(convId)) {
      conversations.set(convId, {
        conversationId: convId,
        events: [],
        workspaceFolder: event.workspaceFolder,
        workspaceId: event.workspaceId,
      });
    }
    const conv = conversations.get(convId)!;
    conv.events.push(event);
    if (!conv.workspaceFolder && event.workspaceFolder) {
      conv.workspaceFolder = event.workspaceFolder;
    }
    if (!conv.workspaceId && event.workspaceId) {
      conv.workspaceId = event.workspaceId;
    }
  }

  for (const conv of conversations.values()) {
    conv.events.sort((a, b) => a.createdAt - b.createdAt);
  }

  return conversations;
}
