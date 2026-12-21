import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const ADMIN_BOOTSTRAP_EMAIL = 'gmanikandan639@gmail.com';

interface BundledConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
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
const EFFECTIVE_DATABASE_ID = (() => {
  const bundledDbId = BUNDLED_CONFIG.firestoreDatabaseId || '(default)';
  if (!RAW_ENV_DATABASE_ID) return bundledDbId;
  if (RAW_ENV_DATABASE_ID === EFFECTIVE_PROJECT_ID && bundledDbId === '(default)') {
    console.warn(
      `[Madhu Firebase] FIREBASE_DATABASE_ID matches projectId (${EFFECTIVE_PROJECT_ID}); using bundled databaseId "(default)" instead.`
    );
    return '(default)';
  }
  return RAW_ENV_DATABASE_ID;
})();

export type AdminInitStatus =
  | 'configured'
  | 'missing_env'
  | 'invalid_json'
  | 'project_id_mismatch'
  | 'missing_credentials'
  | 'missing_private_key_id'
  | 'invalid_private_key'
  | 'init_error';

let cachedApp: App | null = null;
let cachedTokenApp: App | null = null;
let cachedDb: Firestore | null = null;
let cachedAuth: Auth | null = null;
let cachedEnvFingerprint: string | null = null;
let adminInitStatus: AdminInitStatus = 'missing_env';

function getEnvFingerprint(): string {
  const material = [
    (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim(),
    (process.env.FIREBASE_PROJECT_ID || '').trim(),
    (process.env.FIREBASE_DATABASE_ID || '').trim(),
  ].join('\0');
  return crypto.createHash('sha256').update(material).digest('hex');
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.replace(/^\uFEFF/, '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('`') && trimmed.endsWith('`'))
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

function escapeLiteralNewlinesInJsonStrings(input: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        result += ch;
        escaped = false;
      } else if (ch === '\\') {
        result += ch;
        escaped = true;
      } else if (ch === '"') {
        result += ch;
        inString = false;
      } else if (ch === '\n') {
        result += '\\n';
      } else if (ch === '\r') {
        result += '\\r';
      } else if (ch === '\t') {
        result += '\\t';
      } else {
        result += ch;
      }
    } else {
      result += ch;
      if (ch === '"') {
        inString = true;
      }
    }
  }
  return result;
}

function tryParseServiceAccountJson(rawInput: string): Record<string, unknown> | null {
  let candidate = rawInput.replace(/^\uFEFF/, '').trim();
  if (!candidate) return null;

  // Attempt base64 decode when input doesn't look like raw or quoted JSON
  if (!candidate.startsWith('{') && !candidate.startsWith('"') && !candidate.startsWith("'") && !candidate.startsWith('`')) {
    try {
      const compact = candidate.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
      const decoded = Buffer.from(compact, 'base64').toString('utf-8').replace(/^\uFEFF/, '').trim();
      if (decoded.startsWith('{')) {
        candidate = decoded;
      }
    } catch {
      // ignore non-base64
    }
  }

  for (let i = 0; i < 3; i++) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'string') {
        candidate = parsed.trim();
        continue;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Unwrap single quotes or backticks if present
      if (
        (candidate.startsWith("'") && candidate.endsWith("'")) ||
        (candidate.startsWith('`') && candidate.endsWith('`'))
      ) {
        candidate = candidate.slice(1, -1).trim();
        continue;
      }
      // Handle escaped JSON pasted without outer quotes: {\"type\":\"service_account\",...}
      if (candidate.startsWith('{\\"') || candidate.startsWith('{ \\"')) {
        candidate = candidate.replace(/\\"/g, '"').replace(/\\\\n/g, '\\n');
        continue;
      }
      // Repair literal control newlines pasted inside JSON string values (e.g. private_key)
      const repaired = escapeLiteralNewlinesInJsonStrings(candidate);
      if (repaired !== candidate) {
        candidate = repaired;
        continue;
      }
      break;
    }
  }
  return null;
}

function parseServiceAccountFromEnv(): {
  account: (ServiceAccount & { project_id?: string }) | null;
  status: AdminInitStatus;
} {
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!rawJson) {
    return { account: null, status: 'missing_env' };
  }

  const parsed = tryParseServiceAccountJson(rawJson) as
    | (ServiceAccount & {
        project_id?: string;
        private_key_id?: string;
        client_email?: string;
        private_key?: string;
      })
    | null;
  if (!parsed) {
    return { account: null, status: 'invalid_json' };
  }

  const proj = String(parsed.project_id || parsed.projectId || '').trim();
  if (!proj || proj !== EFFECTIVE_PROJECT_ID) {
    return { account: null, status: 'project_id_mismatch' };
  }

  const privateKeyId = String(parsed.private_key_id || '').trim();
  const clientEmail = String(parsed.client_email || parsed.clientEmail || '').trim();
  const rawPrivateKey = String(parsed.private_key || parsed.privateKey || '');
  const privateKey = normalizePrivateKey(rawPrivateKey);

  if (!clientEmail || !privateKey) {
    return { account: null, status: 'missing_credentials' };
  }
  if (!privateKeyId) {
    return { account: null, status: 'missing_private_key_id' };
  }
  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    return { account: null, status: 'invalid_private_key' };
  }

  return {
    account: {
      ...parsed,
      projectId: proj,
      clientEmail,
      privateKey,
    },
    status: 'configured',
  };
}

function ensureAdminSdk(): { app: App | null; db: Firestore | null; auth: Auth | null } {
  const fingerprint = getEnvFingerprint();
  if (cachedEnvFingerprint === fingerprint) {
    return { app: cachedApp, db: cachedDb, auth: cachedAuth };
  }
  cachedEnvFingerprint = fingerprint;

  const { account: sa, status: parseStatus } = parseServiceAccountFromEnv();
  adminInitStatus = parseStatus;

  if (sa) {
    try {
      const existingDefault = getApps().some((a) => a.name === '[DEFAULT]');
      if (existingDefault && cachedApp) {
        // Already initialized cleanly in this runtime
        adminInitStatus = 'configured';
        return { app: cachedApp, db: cachedDb, auth: cachedAuth };
      }
      cachedApp = existingDefault
        ? getApp()
        : initializeApp({
            credential: cert(sa),
            projectId: EFFECTIVE_PROJECT_ID,
          });
      cachedDb =
        EFFECTIVE_DATABASE_ID && EFFECTIVE_DATABASE_ID !== '(default)'
          ? getFirestore(cachedApp, EFFECTIVE_DATABASE_ID)
          : getFirestore(cachedApp);
      cachedAuth = getAuth(cachedApp);
      cachedTokenApp = cachedApp;
      adminInitStatus = 'configured';
      return { app: cachedApp, db: cachedDb, auth: cachedAuth };
    } catch (err) {
      adminInitStatus = 'init_error';
      const errCode =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : 'unknown';
      console.warn(`[Madhu Firebase] Admin SDK init failed (reason=init_error, code=${errCode}). Falling back to token verifier.`);
      cachedApp = null;
      cachedDb = null;
      cachedAuth = null;
    }
  } else if (parseStatus !== 'missing_env') {
    console.warn(
      `[Madhu Firebase] Service account env ignored (reason=${parseStatus}). Verify FIREBASE_SERVICE_ACCOUNT_JSON matches projectId=${EFFECTIVE_PROJECT_ID}.`
    );
  }

  // Fallback token verifier app (projectId only; requires zero IAM per firebase-admin docs)
  try {
    const verifierName = 'madhu-token-verifier';
    cachedTokenApp = getApps().some((a) => a.name === verifierName)
      ? getApp(verifierName)
      : initializeApp({ projectId: EFFECTIVE_PROJECT_ID }, verifierName);
    cachedAuth = getAuth(cachedTokenApp);
  } catch {
    cachedAuth = null;
  }

  return { app: cachedApp, db: cachedDb, auth: cachedAuth };
}

export function getAdminFirestore(): Firestore | null {
  const { db } = ensureAdminSdk();
  return db;
}

export function getAdminAuth(): Auth | null {
  const { auth } = ensureAdminSdk();
  return auth;
}

export function getFirebaseProjectInfo(): {
  projectId: string;
  databaseId: string;
  adminSdkConfigured: boolean;
  adminInitStatus: AdminInitStatus;
  tokenVerificationReady: boolean;
} {
  const { db, auth } = ensureAdminSdk();
  return {
    projectId: EFFECTIVE_PROJECT_ID,
    databaseId: EFFECTIVE_DATABASE_ID,
    adminSdkConfigured: Boolean(db),
    adminInitStatus,
    tokenVerificationReady: Boolean(auth),
  };
}

let lastProbeResult: {
  checkedAtMs: number;
  data: {
    ok: boolean;
    writeOk: boolean;
    readOk: boolean;
    deleteOk: boolean;
    latencyMs: number;
    projectId: string;
    databaseId: string;
    errorCode?: string | number;
    errorReason?: string;
  };
} | null = null;

function sanitizeErrorReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED_KEY]')
    .replace(/ya29\.[0-9A-Za-z._-]+/g, '[REDACTED_TOKEN]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .slice(0, 220);
}

export async function checkAdminFirestoreConnectivity(): Promise<{
  ok: boolean;
  writeOk: boolean;
  readOk: boolean;
  deleteOk: boolean;
  latencyMs: number;
  projectId: string;
  databaseId: string;
  errorCode?: string | number;
  errorReason?: string;
}> {
  if (lastProbeResult && Date.now() - lastProbeResult.checkedAtMs < 10_000) {
    return lastProbeResult.data;
  }

  const startedAt = Date.now();
  const db = getAdminFirestore();
  if (!db) {
    const data = {
      ok: false,
      writeOk: false,
      readOk: false,
      deleteOk: false,
      latencyMs: Date.now() - startedAt,
      projectId: EFFECTIVE_PROJECT_ID,
      databaseId: EFFECTIVE_DATABASE_ID,
      errorCode: adminInitStatus,
      errorReason: 'Firebase Admin SDK is not initialized.',
    };
    lastProbeResult = { checkedAtMs: Date.now(), data };
    return data;
  }

  const docRef = db.collection('appConfig').doc('madhu_healthcheck');
  const marker = `chk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  let writeOk = false;
  let readOk = false;
  let deleteOk = false;

  try {
    await docRef.set({
      ok: true,
      marker,
      checkedAtIso: new Date().toISOString(),
    });
    writeOk = true;

    const snap = await docRef.get();
    readOk = snap.exists && snap.data()?.marker === marker;

    await docRef.delete();
    deleteOk = true;

    const data = {
      ok: writeOk && readOk && deleteOk,
      writeOk,
      readOk,
      deleteOk,
      latencyMs: Date.now() - startedAt,
      projectId: EFFECTIVE_PROJECT_ID,
      databaseId: EFFECTIVE_DATABASE_ID,
    };
    lastProbeResult = { checkedAtMs: Date.now(), data };
    return data;
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? ((err as { code?: unknown }).code as string | number)
        : 'UNKNOWN';
    const data = {
      ok: false,
      writeOk,
      readOk,
      deleteOk,
      latencyMs: Date.now() - startedAt,
      projectId: EFFECTIVE_PROJECT_ID,
      databaseId: EFFECTIVE_DATABASE_ID,
      errorCode: code,
      errorReason: sanitizeErrorReason(err),
    };
    lastProbeResult = { checkedAtMs: Date.now(), data };
    return data;
  }
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

export interface VerifiedBearerIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAnonymous: boolean;
  isAdmin: boolean;
  signInProvider: string;
}

function hasAdminClaim(decoded: Record<string, unknown>): boolean {
  return decoded.admin === true || decoded.role === 'admin';
}

export async function verifyBearerIdentity(
  authHeader?: string
): Promise<VerifiedBearerIdentity | null> {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) return null;

  const { db, auth } = ensureAdminSdk();
  if (!auth) return null;

  try {
    const decoded = await auth.verifyIdToken(token);
    const signInProvider = String(decoded.firebase?.sign_in_provider || 'unknown');
    const isAnonymous = signInProvider === 'anonymous';
    const email = (decoded.email || '').toLowerCase();
    const emailVerified = Boolean(decoded.email_verified);

    let isAdmin = false;
    if (!isAnonymous && emailVerified) {
      isAdmin =
        email === ADMIN_BOOTSTRAP_EMAIL ||
        hasAdminClaim(decoded as unknown as Record<string, unknown>);

      if (!isAdmin && db) {
        try {
          const adminDoc = await db.collection('admins').doc(decoded.uid).get();
          isAdmin = adminDoc.exists;
        } catch {
          // ignore admin collection lookup error if DB IAM not yet granted
        }
      }
    }

    return {
      uid: decoded.uid,
      email: isAnonymous ? '' : decoded.email || '',
      emailVerified,
      isAnonymous,
      isAdmin,
      signInProvider,
    };
  } catch {
    return null;
  }
}

export async function verifyBearerUser(authHeader?: string): Promise<VerifiedFirebaseUser | null> {
  const identity = await verifyBearerIdentity(authHeader);
  if (!identity || identity.isAnonymous) {
    return null;
  }
  return {
    uid: identity.uid,
    email: identity.email,
    emailVerified: identity.emailVerified,
    isAdmin: identity.isAdmin,
  };
}
