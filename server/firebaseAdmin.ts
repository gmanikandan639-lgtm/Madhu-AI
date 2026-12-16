import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { ServerAppSettings } from './adminStore.ts';

interface BundledConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export interface WorkspaceChatRecord {
  id: string;
  title: string;
  category: string;
  isSaved: boolean;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface WorkspaceMessageRecord {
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

export interface WorkspaceFileRecord {
  id: string;
  name: string;
  fileType: 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'txt' | 'csv' | 'image';
  source: 'generated' | 'uploaded' | 'pdf_edited';
  summary: string;
  sizeBytes: number;
  payloadJson?: string;
  createdAtMs: number;
}

function readBundledConfig(): BundledConfig {
  const candidates = [path.resolve(process.cwd(), 'firebase-applet-config.json')];
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(dir, '..', 'firebase-applet-config.json'));
  } catch {
    // ignore if import.meta.url unavailable
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, 'utf-8')) as BundledConfig;
      }
    } catch {
      // try next
    }
  }
  return {};
}

const BUNDLED_CONFIG = readBundledConfig();
const EFFECTIVE_PROJECT_ID =
  (process.env.FIREBASE_PROJECT_ID || '').trim() ||
  BUNDLED_CONFIG.projectId ||
  'madhu-ai-23221';

const RAW_ENV_DATABASE_ID = (process.env.FIREBASE_DATABASE_ID || '').trim();
const EFFECTIVE_DATABASE_ID =
  RAW_ENV_DATABASE_ID || BUNDLED_CONFIG.firestoreDatabaseId || '(default)';

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;
let initError: string | null = null;
let initAttempted = false;

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizePrivateKey(rawKey: string): string {
  let key = stripWrappingQuotes(rawKey);
  key = key.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
  return key;
}

function tryParseServiceAccountJson(rawInput: string): Record<string, unknown> | null {
  let candidate = rawInput.trim();
  if (!candidate) return null;

  if (!candidate.startsWith('{') && !candidate.startsWith('"')) {
    try {
      const decoded = Buffer.from(candidate, 'base64').toString('utf-8').trim();
      if (decoded.startsWith('{')) {
        candidate = decoded;
      }
    } catch {
      // ignore non-base64
    }
  }

  for (let i = 0; i < 2; i++) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'string') {
        candidate = parsed.trim();
        continue;
      }
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      if (candidate.startsWith("'") && candidate.endsWith("'")) {
        candidate = candidate.slice(1, -1).trim();
        continue;
      }
      break;
    }
  }
  return null;
}

function parseServiceAccountFromEnv(): (ServiceAccount & { project_id?: string }) | null {
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    const parsed = tryParseServiceAccountJson(rawJson) as
      | (ServiceAccount & {
          project_id?: string;
          client_email?: string;
          private_key?: string;
        })
      | null;
    if (!parsed) {
      initError =
        'Invalid FIREBASE_SERVICE_ACCOUNT_JSON format. Paste the raw JSON object or base64-encoded service account key.';
      return null;
    }

    const proj = String(parsed.project_id || parsed.projectId || '').trim();
    if (proj && proj !== EFFECTIVE_PROJECT_ID) {
      initError = `Service-account project_id (${proj}) does not match configured Firebase project (${EFFECTIVE_PROJECT_ID}).`;
      return null;
    }

    const clientEmail = String(parsed.client_email || parsed.clientEmail || '').trim();
    const rawPrivateKey = String(parsed.private_key || parsed.privateKey || '');
    const privateKey = normalizePrivateKey(rawPrivateKey);

    if (!clientEmail || !privateKey) {
      initError = 'FIREBASE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.';
      return null;
    }
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
      initError = 'FIREBASE_SERVICE_ACCOUNT_JSON private_key is malformed (missing PEM header).';
      return null;
    }

    return {
      ...parsed,
      projectId: proj || EFFECTIVE_PROJECT_ID,
      clientEmail,
      privateKey,
    };
  }

  const clientEmail = stripWrappingQuotes(process.env.FIREBASE_CLIENT_EMAIL || '');
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY || '');
  if (clientEmail && privateKey) {
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
      initError = 'FIREBASE_PRIVATE_KEY is malformed (missing PEM header).';
      return null;
    }
    return {
      projectId: EFFECTIVE_PROJECT_ID,
      clientEmail,
      privateKey,
    };
  }

  return null;
}

function ensureAdminSdk(): { app: App | null; db: Firestore | null } {
  if (initAttempted) {
    return { app: cachedApp, db: cachedDb };
  }
  initAttempted = true;

  const sa = parseServiceAccountFromEnv();
  if (!sa) {
    return { app: null, db: null };
  }

  try {
    cachedApp = getApps().length
      ? getApp()
      : initializeApp({
          credential: cert(sa),
          projectId: EFFECTIVE_PROJECT_ID,
        });
    cachedDb =
      EFFECTIVE_DATABASE_ID && EFFECTIVE_DATABASE_ID !== '(default)'
        ? getFirestore(cachedApp, EFFECTIVE_DATABASE_ID)
        : getFirestore(cachedApp);
  } catch (err) {
    initError = err instanceof Error ? err.message : 'Failed to initialize Firebase Admin SDK.';
    cachedApp = null;
    cachedDb = null;
  }

  return { app: cachedApp, db: cachedDb };
}

export function getAdminSdkDiagnostics(): {
  projectId: string;
  databaseId: string;
  adminSdkConfigured: boolean;
  initError: string | null;
  databaseWarning: string | null;
} {
  const { db } = ensureAdminSdk();
  const databaseWarning =
    EFFECTIVE_DATABASE_ID === EFFECTIVE_PROJECT_ID
      ? `FIREBASE_DATABASE_ID is set to "${EFFECTIVE_DATABASE_ID}" (same as projectId). Most Firestore setups use "(default)".`
      : null;
  return {
    projectId: EFFECTIVE_PROJECT_ID,
    databaseId: EFFECTIVE_DATABASE_ID,
    adminSdkConfigured: Boolean(db),
    initError,
    databaseWarning,
  };
}

export async function getAdminPassphraseHashFromFirestore(): Promise<string | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db.doc('appConfig/adminSetup').get();
    if (!snap.exists) return null;
    const data = snap.data() as Record<string, unknown>;
    return typeof data.setupPassphraseHash === 'string' ? data.setupPassphraseHash : null;
  } catch {
    return null;
  }
}

export async function saveAdminPasscodeHashToFirestore(
  hash: string
): Promise<{ ok: boolean; error?: string } | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;

  try {
    return await db.runTransaction(async (tx) => {
      const lockRef = db.doc('appConfig/adminSetup');
      const lockSnap = await tx.get(lockRef);
      const existingData = lockSnap.exists ? (lockSnap.data() as Record<string, unknown>) : null;
      if (existingData?.setupPassphraseHash) {
        return {
          ok: false,
          error: 'Initial administrator passcode has already been claimed and locked.',
        };
      }
      tx.set(
        lockRef,
        {
          adminClaimed: true,
          setupPassphraseHash: hash,
          claimedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { ok: true };
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to persist administrator passcode.',
    };
  }
}

export async function getSettingsFromFirestoreAdmin(): Promise<Partial<ServerAppSettings> | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db.doc('appConfig/limits').get();
    if (!snap.exists) return null;
    const raw = snap.data() as Record<string, unknown>;
    return {
      dailyFreeLimit: typeof raw.dailyFreeLimit === 'number' ? raw.dailyFreeLimit : undefined,
      maxFileSizeMb: typeof raw.maxFileSizeMb === 'number' ? raw.maxFileSizeMb : undefined,
      allowImageGen: typeof raw.allowImageGen === 'boolean' ? raw.allowImageGen : undefined,
      maintenanceMode: typeof raw.maintenanceMode === 'boolean' ? raw.maintenanceMode : undefined,
      updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : 'admin',
      updatedAt:
        raw.updatedAt && typeof raw.updatedAt === 'object' && 'toDate' in raw.updatedAt
          ? (raw.updatedAt as { toDate: () => Date }).toDate().toISOString()
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function saveSettingsToFirestoreAdmin(settings: ServerAppSettings): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    await db.doc('appConfig/limits').set(
      {
        dailyFreeLimit: settings.dailyFreeLimit,
        maxFileSizeMb: settings.maxFileSizeMb,
        allowImageGen: settings.allowImageGen,
        maintenanceMode: settings.maintenanceMode,
        updatedBy: 'admin',
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return true;
  } catch {
    return false;
  }
}

export async function listAdminChatsFirestore(): Promise<WorkspaceChatRecord[] | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db
      .collection('adminWorkspace')
      .doc('chats')
      .collection('items')
      .orderBy('updatedAtMs', 'desc')
      .limit(50)
      .get();
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      return {
        id: String(raw.id || d.id),
        title: String(raw.title || 'New Chat'),
        category: String(raw.category || 'general'),
        isSaved: Boolean(raw.isSaved),
        messageCount: Number(raw.messageCount || 0),
        createdAtMs: Number(raw.createdAtMs || Date.now()),
        updatedAtMs: Number(raw.updatedAtMs || Date.now()),
      };
    });
  } catch {
    return null;
  }
}

export async function upsertAdminChatFirestore(chat: WorkspaceChatRecord): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    await db
      .collection('adminWorkspace')
      .doc('chats')
      .collection('items')
      .doc(chat.id)
      .set(
        {
          id: chat.id,
          title: chat.title.slice(0, 160),
          category: chat.category.slice(0, 40),
          isSaved: Boolean(chat.isSaved),
          messageCount: Number(chat.messageCount || 0),
          createdAtMs: Number(chat.createdAtMs || Date.now()),
          updatedAtMs: Number(chat.updatedAtMs || Date.now()),
        },
        { merge: true }
      );
    return true;
  } catch {
    return false;
  }
}

export async function deleteAdminChatFirestore(chatId: string): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    const chatRef = db.collection('adminWorkspace').doc('chats').collection('items').doc(chatId);
    const msgs = await chatRef.collection('messages').limit(200).get();
    if (!msgs.empty) {
      const batch = db.batch();
      for (const m of msgs.docs) {
        batch.delete(m.ref);
      }
      await batch.commit();
    }
    await chatRef.delete();
    return true;
  } catch {
    return false;
  }
}

export async function listAdminChatMessagesFirestore(
  chatId: string
): Promise<WorkspaceMessageRecord[] | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db
      .collection('adminWorkspace')
      .doc('chats')
      .collection('items')
      .doc(chatId)
      .collection('messages')
      .orderBy('createdAtMs', 'asc')
      .limit(100)
      .get();
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      return {
        id: String(raw.id || d.id),
        chatId: String(raw.chatId || chatId),
        role: raw.role === 'assistant' ? 'assistant' : 'user',
        content: String(raw.content || ''),
        taskType: String(raw.taskType || 'general'),
        taskLabel: String(raw.taskLabel || 'General Intelligence'),
        feedback: (raw.feedback as 'none' | 'up' | 'down') || 'none',
        artifactType: (raw.artifactType as WorkspaceMessageRecord['artifactType']) || 'none',
        artifactName: typeof raw.artifactName === 'string' ? raw.artifactName : undefined,
        artifactData: typeof raw.artifactData === 'string' ? raw.artifactData : undefined,
        createdAtMs: Number(raw.createdAtMs || Date.now()),
      };
    });
  } catch {
    return null;
  }
}

export async function saveAdminChatMessageFirestore(msg: WorkspaceMessageRecord): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    const payload: Record<string, unknown> = {
      id: msg.id,
      chatId: msg.chatId,
      role: msg.role,
      content: msg.content.slice(0, 60000),
      taskType: msg.taskType.slice(0, 40),
      taskLabel: msg.taskLabel.slice(0, 80),
      feedback: msg.feedback,
      artifactType: msg.artifactType,
      createdAtMs: Number(msg.createdAtMs || Date.now()),
    };
    if (msg.artifactName) payload.artifactName = msg.artifactName.slice(0, 160);
    if (msg.artifactData && msg.artifactData.length <= 120000) {
      payload.artifactData = msg.artifactData;
    }
    await db
      .collection('adminWorkspace')
      .doc('chats')
      .collection('items')
      .doc(msg.chatId)
      .collection('messages')
      .doc(msg.id)
      .set(payload, { merge: true });
    return true;
  } catch {
    return false;
  }
}

export async function updateAdminMessageFeedbackFirestore(
  chatId: string,
  messageId: string,
  rating: 'up' | 'down'
): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    await db
      .collection('adminWorkspace')
      .doc('chats')
      .collection('items')
      .doc(chatId)
      .collection('messages')
      .doc(messageId)
      .update({ feedback: rating });
    return true;
  } catch {
    return false;
  }
}

export async function listAdminDocumentsFirestore(): Promise<WorkspaceFileRecord[] | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db
      .collection('adminWorkspace')
      .doc('documents')
      .collection('items')
      .orderBy('createdAtMs', 'desc')
      .limit(50)
      .get();
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      return {
        id: String(raw.id || d.id),
        name: String(raw.name || 'Document'),
        fileType: (raw.fileType as WorkspaceFileRecord['fileType']) || 'txt',
        source: (raw.source as WorkspaceFileRecord['source']) || 'generated',
        summary: String(raw.summary || ''),
        sizeBytes: Number(raw.sizeBytes || 0),
        payloadJson: typeof raw.payloadJson === 'string' ? raw.payloadJson : undefined,
        createdAtMs: Number(raw.createdAtMs || Date.now()),
      };
    });
  } catch {
    return null;
  }
}

export async function saveAdminDocumentFirestore(file: WorkspaceFileRecord): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    const payload: Record<string, unknown> = {
      id: file.id,
      name: file.name.slice(0, 160),
      fileType: file.fileType,
      source: file.source,
      summary: file.summary.slice(0, 2000),
      sizeBytes: Number(file.sizeBytes || 0),
      createdAtMs: Number(file.createdAtMs || Date.now()),
    };
    if (file.payloadJson && file.payloadJson.length <= 150000) {
      payload.payloadJson = file.payloadJson;
    }
    await db
      .collection('adminWorkspace')
      .doc('documents')
      .collection('items')
      .doc(file.id)
      .set(payload, { merge: true });
    return true;
  } catch {
    return false;
  }
}

export async function deleteAdminDocumentFirestore(fileId: string): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    await db
      .collection('adminWorkspace')
      .doc('documents')
      .collection('items')
      .doc(fileId)
      .delete();
    return true;
  } catch {
    return false;
  }
}
