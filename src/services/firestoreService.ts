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
import { db, getAuthProviderLabel, handleFirestoreError, OperationType } from './firebase';

export interface UserProfileRecord {
  uid: string;
  fullName: string;
  email: string;
  mobileNumber?: string;
  photoURL?: string;
  provider: string;
  role: 'user' | 'admin';
  accountStatus: 'active' | 'deactivated';
  emailVerified: boolean;
  preferredLanguage: string;
  theme: 'dark' | 'light';
  createdAtMs: number;
  lastLoginMs: number;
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
  requireEmailVerification: boolean;
  updatedBy: string;
}

export const DEFAULT_APP_CONFIG: AppConfigRecord = {
  dailyFreeLimit: 1000,
  maxFileSizeMb: 10,
  allowImageGen: true,
  maintenanceMode: false,
  requireEmailVerification: false,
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

function mapUserProfile(raw: Record<string, unknown>, fallbackUid: string): UserProfileRecord {
  return {
    uid: String(raw.uid || fallbackUid),
    fullName: String(raw.fullName || raw.displayName || 'Madhu User'),
    email: String(raw.email || ''),
    mobileNumber: typeof raw.mobileNumber === 'string' ? raw.mobileNumber : '',
    photoURL: typeof raw.photoURL === 'string' ? raw.photoURL : undefined,
    provider: String(raw.provider || 'password'),
    role: raw.role === 'admin' ? 'admin' : 'user',
    accountStatus: raw.accountStatus === 'deactivated' ? 'deactivated' : 'active',
    emailVerified: Boolean(raw.emailVerified),
    preferredLanguage: String(raw.preferredLanguage || 'Auto'),
    theme: raw.theme === 'light' ? 'light' : 'dark',
    createdAtMs: toMillis(raw.createdAt),
    lastLoginMs: toMillis(raw.lastLogin),
  };
}

export async function ensureUserProfile(
  user: User,
  overrides?: { fullName?: string; mobileNumber?: string }
): Promise<UserProfileRecord | null> {
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;
  const provider = getAuthProviderLabel(user);

  try {
    const snap = await getDoc(userRef);
    const today = new Date().toISOString().slice(0, 10);

    if (!snap.exists()) {
      const fullName = (
        overrides?.fullName ||
        user.displayName ||
        user.email?.split('@')[0] ||
        'Madhu User'
      )
        .trim()
        .slice(0, 120);

      const profilePayload: Record<string, unknown> = {
        uid: user.uid,
        fullName,
        email: (user.email || 'user@example.com').slice(0, 200),
        mobileNumber: (overrides?.mobileNumber || '').trim().slice(0, 30),
        provider,
        role: 'user',
        accountStatus: 'active',
        emailVerified: Boolean(user.emailVerified),
        preferredLanguage: 'Auto',
        theme: 'dark',
        createdAt: serverTimestamp(),
        lastLogin: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (user.photoURL) {
        profilePayload.photoURL = user.photoURL.slice(0, 8000);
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
        fullName,
        email: String(profilePayload.email),
        mobileNumber: String(profilePayload.mobileNumber),
        photoURL: user.photoURL || undefined,
        provider,
        role: 'user',
        accountStatus: 'active',
        emailVerified: Boolean(user.emailVerified),
        preferredLanguage: 'Auto',
        theme: 'dark',
        createdAtMs: Date.now(),
        lastLoginMs: Date.now(),
      };
    }

    const raw = snap.data() as Record<string, unknown>;
    const existing = mapUserProfile(raw, user.uid);
    const needsLegacyMigration =
      typeof raw.fullName !== 'string' ||
      typeof raw.provider !== 'string' ||
      typeof raw.role !== 'string' ||
      typeof raw.accountStatus !== 'string' ||
      typeof raw.emailVerified !== 'boolean' ||
      !raw.lastLogin ||
      !raw.updatedAt ||
      'displayName' in raw;

    if (needsLegacyMigration && existing.accountStatus === 'active') {
      const normalizedPayload: Record<string, unknown> = {
        uid: user.uid,
        fullName: (overrides?.fullName || existing.fullName || user.displayName || 'Madhu User')
          .trim()
          .slice(0, 120),
        email: (
          user.emailVerified && user.email ? user.email : existing.email || user.email || 'user@example.com'
        ).slice(0, 200),
        mobileNumber: (overrides?.mobileNumber ?? existing.mobileNumber ?? '').trim().slice(0, 30),
        provider: typeof raw.provider === 'string' && raw.provider ? raw.provider : provider,
        role: raw.role === 'admin' ? 'admin' : 'user',
        accountStatus: 'active',
        emailVerified: Boolean(user.emailVerified),
        preferredLanguage: existing.preferredLanguage || 'Auto',
        theme: existing.theme === 'light' ? 'light' : 'dark',
        createdAt: raw.createdAt || serverTimestamp(),
        lastLogin: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const photo = existing.photoURL || user.photoURL;
      if (photo) {
        normalizedPayload.photoURL = photo.slice(0, 8000);
      }
      await setDoc(userRef, normalizedPayload);
      return {
        ...existing,
        fullName: String(normalizedPayload.fullName),
        email: String(normalizedPayload.email),
        mobileNumber: String(normalizedPayload.mobileNumber),
        photoURL: photo || undefined,
        provider: String(normalizedPayload.provider),
        emailVerified: Boolean(user.emailVerified),
        lastLoginMs: Date.now(),
      };
    }

    if (existing.accountStatus === 'active') {
      const updatePayload: Record<string, unknown> = {
        lastLogin: serverTimestamp(),
        emailVerified: Boolean(user.emailVerified),
        updatedAt: serverTimestamp(),
      };
      if (user.emailVerified && user.email && user.email !== existing.email) {
        updatePayload.email = user.email.slice(0, 200);
      }
      if (overrides?.fullName && overrides.fullName.trim() !== existing.fullName) {
        updatePayload.fullName = overrides.fullName.trim().slice(0, 120);
      }
      if (overrides?.mobileNumber !== undefined && overrides.mobileNumber.trim() !== (existing.mobileNumber || '')) {
        updatePayload.mobileNumber = overrides.mobileNumber.trim().slice(0, 30);
      }
      await updateDoc(userRef, updatePayload);
      return {
        ...existing,
        fullName: (updatePayload.fullName as string) || existing.fullName,
        mobileNumber: (updatePayload.mobileNumber as string) ?? existing.mobileNumber,
        email: (updatePayload.email as string) || existing.email,
        emailVerified: Boolean(user.emailVerified),
        lastLoginMs: Date.now(),
      };
    }

    return existing;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserProfileDetails(
  uid: string,
  updates: {
    fullName?: string;
    mobileNumber?: string;
    photoURL?: string;
    preferredLanguage?: string;
    theme?: 'dark' | 'light';
  }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.fullName !== undefined) payload.fullName = updates.fullName.trim().slice(0, 120);
    if (updates.mobileNumber !== undefined) payload.mobileNumber = updates.mobileNumber.trim().slice(0, 30);
    if (updates.photoURL !== undefined) payload.photoURL = updates.photoURL.slice(0, 8000);
    if (updates.preferredLanguage !== undefined) {
      payload.preferredLanguage = updates.preferredLanguage.slice(0, 40);
    }
    if (updates.theme !== undefined) payload.theme = updates.theme;
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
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

// Private User Chats: users/{uid}/chats/{chatId}
export async function listUserChats(uid: string): Promise<ChatSessionRecord[]> {
  const path = `users/${uid}/chats`;
  try {
    const q = query(collection(db, 'users', uid, 'chats'), where('userId', '==', uid), limit(50));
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
  const path = `users/${params.userId}/chats/${params.id}`;
  try {
    await setDoc(doc(db, 'users', params.userId, 'chats', params.id), {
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
  uid: string,
  chatId: string,
  updates: { title?: string; category?: string; isSaved?: boolean; messageCount?: number }
): Promise<void> {
  const path = `users/${uid}/chats/${chatId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) payload.title = updates.title.trim().slice(0, 160);
    if (updates.category !== undefined) payload.category = updates.category.slice(0, 40);
    if (updates.isSaved !== undefined) payload.isSaved = updates.isSaved;
    if (updates.messageCount !== undefined) payload.messageCount = updates.messageCount;
    await updateDoc(doc(db, 'users', uid, 'chats', chatId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteChatSession(uid: string, chatId: string): Promise<void> {
  const path = `users/${uid}/chats/${chatId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'chats', chatId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function loadChatMessages(chatId: string, uid: string): Promise<ChatMessageRecord[]> {
  const path = `users/${uid}/chats/${chatId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'chats', chatId, 'messages'),
      where('userId', '==', uid),
      limit(100)
    );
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
  const path = `users/${msg.userId}/chats/${msg.chatId}/messages/${msg.id}`;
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
    await setDoc(doc(db, 'users', msg.userId, 'chats', msg.chatId, 'messages', msg.id), payload);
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
  const msgPath = `users/${userId}/chats/${chatId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'chats', chatId, 'messages', messageId), {
      feedback: rating,
    });
    const fbId = `${userId}_${messageId}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
    await setDoc(doc(db, 'users', userId, 'feedback', fbId), {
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

// Private User Documents: users/{uid}/documents/{documentId}
export async function listSavedFiles(uid: string): Promise<SavedFileRecord[]> {
  const path = `users/${uid}/documents`;
  try {
    const q = query(collection(db, 'users', uid, 'documents'), where('userId', '==', uid), limit(50));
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
  const path = `users/${file.userId}/documents/${file.id}`;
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
    await setDoc(doc(db, 'users', file.userId, 'documents', file.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteSavedFile(uid: string, fileId: string): Promise<void> {
  const path = `users/${uid}/documents/${fileId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'documents', fileId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchAppConfig(): Promise<AppConfigRecord> {
  try {
    const snap = await getDoc(doc(db, 'appConfig', 'limits'));
    if (!snap.exists()) return DEFAULT_APP_CONFIG;
    const raw = snap.data();
    return {
      dailyFreeLimit: Number(raw.dailyFreeLimit || DEFAULT_APP_CONFIG.dailyFreeLimit),
      maxFileSizeMb: Number(raw.maxFileSizeMb || DEFAULT_APP_CONFIG.maxFileSizeMb),
      allowImageGen: raw.allowImageGen !== false,
      maintenanceMode: Boolean(raw.maintenanceMode),
      requireEmailVerification: Boolean(raw.requireEmailVerification),
      updatedBy: String(raw.updatedBy || 'admin'),
    };
  } catch {
    return DEFAULT_APP_CONFIG;
  }
}
