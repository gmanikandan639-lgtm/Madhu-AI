import { getAdminSessionToken, safeFetchJson } from './apiClient';

export interface ChatSessionRecord {
  id: string;
  title: string;
  category: string;
  isSaved: boolean;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ChatMessageRecord {
  id: string;
  chatId: string;
  role: 'user' | 'assistant';
  content: string;
  taskType: string;
  taskLabel: string;
  feedback: 'none' | 'up' | 'down';
  artifactType: 'none' | 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'txt' | 'image';
  artifactName?: string;
  artifactData?: string;
  createdAtMs: number;
}

export interface SavedFileRecord {
  id: string;
  name: string;
  fileType: 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'txt' | 'csv' | 'image';
  source: 'generated' | 'uploaded' | 'pdf_edited';
  summary: string;
  sizeBytes: number;
  payloadJson?: string;
  createdAtMs: number;
}

export interface AppConfigRecord {
  dailyFreeLimit: number;
  maxFileSizeMb: number;
  allowImageGen: boolean;
  maintenanceMode: boolean;
  updatedBy: string;
}

export const DEFAULT_APP_CONFIG: AppConfigRecord = {
  dailyFreeLimit: 1000,
  maxFileSizeMb: 10,
  allowImageGen: true,
  maintenanceMode: false,
  updatedBy: 'admin',
};

const CHATS_KEY = 'madhu_admin_chats_v1';
const MESSAGES_KEY = 'madhu_admin_messages_v1';
const FILES_KEY = 'madhu_admin_files_v1';

export function makeSafeId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '_');
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota overflow
  }
}

function authHeader(): Record<string, string> {
  const token = getAdminSessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function listWorkspaceChats(): Promise<ChatSessionRecord[]> {
  const local = readLocalJson<ChatSessionRecord[]>(CHATS_KEY, []);
  const token = getAdminSessionToken();
  if (!token) return local.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  try {
    const res = await safeFetchJson<{ chats: ChatSessionRecord[]; remoteSynced: boolean }>(
      '/api/workspace/chats',
      { headers: authHeader() }
    );
    if (res.remoteSynced && res.chats.length > 0) {
      writeLocalJson(CHATS_KEY, res.chats);
      return res.chats.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    }
  } catch {
    // Fall back to local cache
  }
  return local.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export async function createChatSession(params: {
  id: string;
  title: string;
  category: string;
}): Promise<ChatSessionRecord> {
  const now = Date.now();
  const rec: ChatSessionRecord = {
    id: params.id,
    title: params.title.slice(0, 160),
    category: params.category.slice(0, 40),
    isSaved: false,
    messageCount: 0,
    createdAtMs: now,
    updatedAtMs: now,
  };
  const current = readLocalJson<ChatSessionRecord[]>(CHATS_KEY, []);
  writeLocalJson(CHATS_KEY, [rec, ...current.filter((c) => c.id !== rec.id)].slice(0, 50));

  if (getAdminSessionToken()) {
    void safeFetchJson('/api/workspace/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify(rec),
    }).catch(() => undefined);
  }
  return rec;
}

export async function updateChatSession(
  chatId: string,
  updates: { title?: string; category?: string; isSaved?: boolean; messageCount?: number }
): Promise<void> {
  const current = readLocalJson<ChatSessionRecord[]>(CHATS_KEY, []);
  let updatedRecord: ChatSessionRecord | null = null;
  const next = current.map((c) => {
    if (c.id !== chatId) return c;
    updatedRecord = {
      ...c,
      ...(updates.title !== undefined ? { title: updates.title.trim().slice(0, 160) } : {}),
      ...(updates.category !== undefined ? { category: updates.category.slice(0, 40) } : {}),
      ...(updates.isSaved !== undefined ? { isSaved: updates.isSaved } : {}),
      ...(updates.messageCount !== undefined ? { messageCount: updates.messageCount } : {}),
      updatedAtMs: Date.now(),
    };
    return updatedRecord;
  });
  writeLocalJson(CHATS_KEY, next);

  if (updatedRecord && getAdminSessionToken()) {
    void safeFetchJson('/api/workspace/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify(updatedRecord),
    }).catch(() => undefined);
  }
}

export async function deleteChatSession(chatId: string): Promise<void> {
  const current = readLocalJson<ChatSessionRecord[]>(CHATS_KEY, []);
  writeLocalJson(
    CHATS_KEY,
    current.filter((c) => c.id !== chatId)
  );
  const allMsgs = readLocalJson<Record<string, ChatMessageRecord[]>>(MESSAGES_KEY, {});
  delete allMsgs[chatId];
  writeLocalJson(MESSAGES_KEY, allMsgs);

  if (getAdminSessionToken()) {
    void safeFetchJson(`/api/workspace/chats/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
      headers: authHeader(),
    }).catch(() => undefined);
  }
}

export async function loadChatMessages(chatId: string): Promise<ChatMessageRecord[]> {
  const allMsgs = readLocalJson<Record<string, ChatMessageRecord[]>>(MESSAGES_KEY, {});
  const local = allMsgs[chatId] || [];

  if (getAdminSessionToken()) {
    try {
      const res = await safeFetchJson<{ messages: ChatMessageRecord[]; remoteSynced: boolean }>(
        `/api/workspace/chats/${encodeURIComponent(chatId)}/messages`,
        { headers: authHeader() }
      );
      if (res.remoteSynced && res.messages.length > 0) {
        allMsgs[chatId] = res.messages;
        writeLocalJson(MESSAGES_KEY, allMsgs);
        return res.messages.sort((a, b) => a.createdAtMs - b.createdAtMs);
      }
    } catch {
      // Fall back to local cache
    }
  }
  return local.sort((a, b) => a.createdAtMs - b.createdAtMs);
}

export async function saveChatMessage(
  msg: Omit<ChatMessageRecord, 'createdAtMs'>
): Promise<void> {
  const record: ChatMessageRecord = {
    ...msg,
    content: msg.content.slice(0, 60000),
    createdAtMs: Date.now(),
  };
  const allMsgs = readLocalJson<Record<string, ChatMessageRecord[]>>(MESSAGES_KEY, {});
  const existing = allMsgs[msg.chatId] || [];
  allMsgs[msg.chatId] = [...existing.filter((m) => m.id !== msg.id), record].slice(-100);
  writeLocalJson(MESSAGES_KEY, allMsgs);

  if (getAdminSessionToken()) {
    void safeFetchJson(`/api/workspace/chats/${encodeURIComponent(msg.chatId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify(record),
    }).catch(() => undefined);
  }
}

export async function updateMessageFeedback(
  chatId: string,
  messageId: string,
  rating: 'up' | 'down'
): Promise<void> {
  const allMsgs = readLocalJson<Record<string, ChatMessageRecord[]>>(MESSAGES_KEY, {});
  if (allMsgs[chatId]) {
    allMsgs[chatId] = allMsgs[chatId].map((m) =>
      m.id === messageId ? { ...m, feedback: rating } : m
    );
    writeLocalJson(MESSAGES_KEY, allMsgs);
  }

  if (getAdminSessionToken()) {
    void safeFetchJson(
      `/api/workspace/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/feedback`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader() },
        body: JSON.stringify({ rating }),
      }
    ).catch(() => undefined);
  }
}

export async function listSavedFiles(): Promise<SavedFileRecord[]> {
  const local = readLocalJson<SavedFileRecord[]>(FILES_KEY, []);
  if (getAdminSessionToken()) {
    try {
      const res = await safeFetchJson<{ files: SavedFileRecord[]; remoteSynced: boolean }>(
        '/api/workspace/documents',
        { headers: authHeader() }
      );
      if (res.remoteSynced && res.files.length > 0) {
        writeLocalJson(FILES_KEY, res.files);
        return res.files.sort((a, b) => b.createdAtMs - a.createdAtMs);
      }
    } catch {
      // Fall back to local cache
    }
  }
  return local.sort((a, b) => b.createdAtMs - a.createdAtMs);
}

export async function saveFileRecord(file: Omit<SavedFileRecord, 'createdAtMs'>): Promise<SavedFileRecord> {
  const record: SavedFileRecord = {
    ...file,
    name: file.name.slice(0, 160),
    summary: file.summary.slice(0, 2000),
    createdAtMs: Date.now(),
  };
  const current = readLocalJson<SavedFileRecord[]>(FILES_KEY, []);
  writeLocalJson(FILES_KEY, [record, ...current.filter((f) => f.id !== record.id)].slice(0, 50));

  if (getAdminSessionToken()) {
    void safeFetchJson('/api/workspace/documents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify(record),
    }).catch(() => undefined);
  }
  return record;
}

export async function deleteSavedFile(fileId: string): Promise<void> {
  const current = readLocalJson<SavedFileRecord[]>(FILES_KEY, []);
  writeLocalJson(
    FILES_KEY,
    current.filter((f) => f.id !== fileId)
  );

  if (getAdminSessionToken()) {
    void safeFetchJson(`/api/workspace/documents/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: authHeader(),
    }).catch(() => undefined);
  }
}
