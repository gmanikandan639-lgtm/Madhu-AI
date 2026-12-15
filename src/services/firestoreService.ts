import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase';

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  photoURL?: string;
  preferredLanguage: string;
  theme: 'dark' | 'light';
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface UserPrivateStats {
  uid: string;
  email: string;
  dailyRequests: number;
  lastResetDate: string;
  totalRequests: number;
  totalFilesProcessed: number;
}

export interface ChatSessionRecord {
  id: string;
  userId: string;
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
  userId: string;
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
  userId: string;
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
  dailyFreeLimit: 40,
  maxFileSizeMb: 10,
  allowImageGen: true,
  maintenanceMode: false,
  updatedBy: 'system',
};

export function makeSafeId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '_');
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'seconds' in val) {
    return Number((val as { seconds: number }).seconds) * 1000;
  }
  return Date.now();
}

export async function ensureUserProfile(user: User): Promise<UserProfileRecord | null> {
  if (!user.emailVerified) return null;
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;
  try {
    const snap = await getDoc(userRef);
    const today = new Date().toISOString().slice(0, 10);
    if (!snap.exists()) {
      const profilePayload: Record<string, unknown> = {
        uid: user.uid,
        displayName: (user.displayName || user.email?.split('@')[0] || 'Madhu User').slice(0, 120),
        preferredLanguage: 'Auto',
        theme: 'dark',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (user.photoURL) {
        profilePayload.photoURL = user.photoURL.slice(0, 500);
      }
      await setDoc(userRef, profilePayload);

      const privRef = doc(db, 'users', user.uid, 'private', 'info');
      await setDoc(privRef, {
        uid: user.uid,
        email: (user.email || 'user@example.com').slice(0, 200),
        dailyRequests: 0,
        lastResetDate: today,
        totalRequests: 0,
        totalFilesProcessed: 0,
        updatedAt: serverTimestamp(),
      });

      return {
        uid: user.uid,
        displayName: String(profilePayload.displayName),
        photoURL: user.photoURL || undefined,
        preferredLanguage: 'Auto',
        theme: 'dark',
      };
    }
    return snap.data() as UserProfileRecord;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserPreferences(
  uid: string,
  updates: { displayName?: string; preferredLanguage?: string; theme?: 'dark' | 'light' }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.displayName) payload.displayName = updates.displayName.trim().slice(0, 120);
    if (updates.preferredLanguage) payload.preferredLanguage = updates.preferredLanguage.slice(0, 40);
    if (updates.theme) payload.theme = updates.theme;
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function getUserPrivateStats(uid: string): Promise<UserPrivateStats | null> {
  const path = `users/${uid}/private/info`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'info'));
    if (!snap.exists()) return null;
    return snap.data() as UserPrivateStats;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function incrementUserUsageStats(
  uid: string,
  email: string,
  filesDelta = 0
): Promise<void> {
  const path = `users/${uid}/private/info`;
  try {
    const ref = doc(db, 'users', uid, 'private', 'info');
    const snap = await getDoc(ref);
    const today = new Date().toISOString().slice(0, 10);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email: email.slice(0, 200),
        dailyRequests: 1,
        lastResetDate: today,
        totalRequests: 1,
        totalFilesProcessed: filesDelta,
        updatedAt: serverTimestamp(),
      });
      return;
    }
    const data = snap.data() as UserPrivateStats;
    const isSameDay = data.lastResetDate === today;
    await updateDoc(ref, {
      dailyRequests: isSameDay ? (data.dailyRequests || 0) + 1 : 1,
      lastResetDate: today,
      totalRequests: (data.totalRequests || 0) + 1,
      totalFilesProcessed: (data.totalFilesProcessed || 0) + filesDelta,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function listUserChats(uid: string): Promise<ChatSessionRecord[]> {
  const path = 'chats';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(40));
    const snap = await getDocs(q);
    const items: ChatSessionRecord[] = snap.docs.map((d) => {
      const raw = d.data();
      return {
        id: String(raw.id || d.id),
        userId: String(raw.userId),
        title: String(raw.title || 'New Chat'),
        category: String(raw.category || 'general'),
        isSaved: Boolean(raw.isSaved),
        messageCount: Number(raw.messageCount || 0),
        createdAtMs: toMillis(raw.createdAt),
        updatedAtMs: toMillis(raw.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createChatSession(params: {
  id: string;
  userId: string;
  title: string;
  category: string;
}): Promise<void> {
  const path = `chats/${params.id}`;
  try {
    await setDoc(doc(db, 'chats', params.id), {
      id: params.id,
      userId: params.userId,
      title: params.title.slice(0, 160),
      category: params.category.slice(0, 40),
      isSaved: false,
      messageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateChatSession(
  chatId: string,
  updates: { title?: string; category?: string; isSaved?: boolean; messageCount?: number }
): Promise<void> {
  const path = `chats/${chatId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) payload.title = updates.title.slice(0, 160);
    if (updates.category !== undefined) payload.category = updates.category.slice(0, 40);
    if (updates.isSaved !== undefined) payload.isSaved = updates.isSaved;
    if (updates.messageCount !== undefined) payload.messageCount = updates.messageCount;
    await updateDoc(doc(db, 'chats', chatId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteChatSession(chatId: string): Promise<void> {
  const path = `chats/${chatId}`;
  try {
    await deleteDoc(doc(db, 'chats', chatId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function loadChatMessages(chatId: string, uid: string): Promise<ChatMessageRecord[]> {
  const path = `chats/${chatId}/messages`;
  try {
    const q = query(collection(db, 'chats', chatId, 'messages'), where('userId', '==', uid), limit(100));
    const snap = await getDocs(q);
    const msgs: ChatMessageRecord[] = snap.docs.map((d) => {
      const raw = d.data();
      return {
        id: String(raw.id || d.id),
        chatId: String(raw.chatId || chatId),
        userId: String(raw.userId),
        role: raw.role === 'assistant' ? 'assistant' : 'user',
        content: String(raw.content || ''),
        taskType: String(raw.taskType || 'general'),
        taskLabel: String(raw.taskLabel || 'General Intelligence'),
        feedback: (raw.feedback as 'none' | 'up' | 'down') || 'none',
        artifactType: (raw.artifactType as ChatMessageRecord['artifactType']) || 'none',
        artifactName: raw.artifactName ? String(raw.artifactName) : undefined,
        artifactData: raw.artifactData ? String(raw.artifactData) : undefined,
        createdAtMs: toMillis(raw.createdAt),
      };
    });
    return msgs.sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveChatMessage(msg: Omit<ChatMessageRecord, 'createdAtMs'>): Promise<void> {
  const path = `chats/${msg.chatId}/messages/${msg.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: msg.id,
      chatId: msg.chatId,
      userId: msg.userId,
      role: msg.role,
      content: msg.content.slice(0, 60000),
      taskType: msg.taskType.slice(0, 40),
      taskLabel: msg.taskLabel.slice(0, 80),
      feedback: msg.feedback,
      artifactType: msg.artifactType,
      createdAt: serverTimestamp(),
    };
    if (msg.artifactName) payload.artifactName = msg.artifactName.slice(0, 160);
    if (msg.artifactData && msg.artifactData.length <= 120000) {
      payload.artifactData = msg.artifactData;
    }
    await setDoc(doc(db, 'chats', msg.chatId, 'messages', msg.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateMessageFeedback(
  chatId: string,
  messageId: string,
  userId: string,
  rating: 'up' | 'down'
): Promise<void> {
  const msgPath = `chats/${chatId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'chats', chatId, 'messages', messageId), {
      feedback: rating,
    });
    const fbId = `${userId}_${messageId}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
    await setDoc(doc(db, 'feedback', fbId), {
      id: fbId,
      userId,
      chatId,
      messageId,
      rating,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, msgPath);
  }
}

export async function listSavedFiles(uid: string): Promise<SavedFileRecord[]> {
  const path = 'savedFiles';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(40));
    const snap = await getDocs(q);
    const list: SavedFileRecord[] = snap.docs.map((d) => {
      const raw = d.data();
      return {
        id: String(raw.id || d.id),
        userId: String(raw.userId),
        name: String(raw.name),
        fileType: raw.fileType as SavedFileRecord['fileType'],
        source: raw.source as SavedFileRecord['source'],
        summary: String(raw.summary || ''),
        sizeBytes: Number(raw.sizeBytes || 0),
        payloadJson: raw.payloadJson ? String(raw.payloadJson) : undefined,
        createdAtMs: toMillis(raw.createdAt),
      };
    });
    return list.sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveFileRecord(file: Omit<SavedFileRecord, 'createdAtMs'>): Promise<void> {
  const path = `savedFiles/${file.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: file.id,
      userId: file.userId,
      name: file.name.slice(0, 160),
      fileType: file.fileType,
      source: file.source,
      summary: file.summary.slice(0, 2000),
      sizeBytes: file.sizeBytes,
      createdAt: serverTimestamp(),
    };
    if (file.payloadJson && file.payloadJson.length <= 150000) {
      payload.payloadJson = file.payloadJson;
    }
    await setDoc(doc(db, 'savedFiles', file.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteSavedFile(fileId: string): Promise<void> {
  const path = `savedFiles/${fileId}`;
  try {
    await deleteDoc(doc(db, 'savedFiles', fileId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchAppConfig(): Promise<AppConfigRecord> {
  const path = 'appConfig/limits';
  try {
    const snap = await getDoc(doc(db, 'appConfig', 'limits'));
    if (!snap.exists()) return DEFAULT_APP_CONFIG;
    const raw = snap.data();
    return {
      dailyFreeLimit: Number(raw.dailyFreeLimit || DEFAULT_APP_CONFIG.dailyFreeLimit),
      maxFileSizeMb: Number(raw.maxFileSizeMb || DEFAULT_APP_CONFIG.maxFileSizeMb),
      allowImageGen: raw.allowImageGen !== false,
      maintenanceMode: Boolean(raw.maintenanceMode),
      updatedBy: String(raw.updatedBy || 'admin'),
    };
  } catch {
    return DEFAULT_APP_CONFIG;
  }
}

export async function saveAppConfig(config: AppConfigRecord): Promise<void> {
  const path = 'appConfig/limits';
  try {
    await setDoc(doc(db, 'appConfig', 'limits'), {
      dailyFreeLimit: Number(config.dailyFreeLimit),
      maxFileSizeMb: Number(config.maxFileSizeMb),
      allowImageGen: Boolean(config.allowImageGen),
      maintenanceMode: Boolean(config.maintenanceMode),
      updatedBy: config.updatedBy.slice(0, 128),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchAdminUsersList(): Promise<UserProfileRecord[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(50)));
    return snap.docs.map((d) => d.data() as UserProfileRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}
