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
const EFFECTIVE_DATABASE_ID =
  RAW_ENV_DATABASE_ID || BUNDLED_CONFIG.firestoreDatabaseId || '(default)';

export type AdminInitStatus =
  | 'configured'
  | 'missing_env'
  | 'invalid_json'
  | 'project_id_mismatch'
  | 'missing_credentials'
  | 'invalid_private_key'
  | 'init_error';

let cachedApp: App | null = null;
let cachedTokenApp: App | null = null;
let cachedDb: Firestore | null = null;
let cachedAuth: Auth | null = null;
let initAttempted = false;
let adminInitStatus: AdminInitStatus = 'missing_env';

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

function parseServiceAccountFromEnv(): {
  account: (ServiceAccount & { project_id?: string }) | null;
  status: AdminInitStatus;
} {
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
      return { account: null, status: 'invalid_json' };
    }

    const proj = String(parsed.project_id || parsed.projectId || '').trim();
    if (proj && proj !== EFFECTIVE_PROJECT_ID) {
      return { account: null, status: 'project_id_mismatch' };
    }

    const clientEmail = String(parsed.client_email || parsed.clientEmail || '').trim();
    const rawPrivateKey = String(parsed.private_key || parsed.privateKey || '');
    const privateKey = normalizePrivateKey(rawPrivateKey);

    if (!clientEmail || !privateKey) {
      return { account: null, status: 'missing_credentials' };
    }
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
      return { account: null, status: 'invalid_private_key' };
    }

    return {
      account: {
        ...parsed,
        projectId: proj || EFFECTIVE_PROJECT_ID,
        clientEmail,
        privateKey,
      },
      status: 'configured',
    };
  }

  const clientEmail = stripWrappingQuotes(process.env.FIREBASE_CLIENT_EMAIL || '');
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY || '');
  if (clientEmail || privateKey) {
    if (!clientEmail || !privateKey) {
      return { account: null, status: 'missing_credentials' };
    }
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
      return { account: null, status: 'invalid_private_key' };
    }
    return {
      account: {
        projectId: EFFECTIVE_PROJECT_ID,
        clientEmail,
        privateKey,
      },
      status: 'configured',
    };
  }

  return { account: null, status: 'missing_env' };
}

function ensureAdminSdk(): { app: App | null; db: Firestore | null; auth: Auth | null } {
  if (initAttempted) {
    return { app: cachedApp, db: cachedDb, auth: cachedAuth };
  }
  initAttempted = true;

  const { account: sa, status: parseStatus } = parseServiceAccountFromEnv();
  adminInitStatus = parseStatus;

  if (sa) {
    try {
      cachedApp = getApps().some((a) => a.name === '[DEFAULT]')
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

export function getFirebaseProjectInfo(): {
  projectId: string;
  adminSdkConfigured: boolean;
  adminInitStatus: AdminInitStatus;
  tokenVerificationReady: boolean;
} {
  const { db, auth } = ensureAdminSdk();
  return {
    projectId: EFFECTIVE_PROJECT_ID,
    adminSdkConfigured: Boolean(db),
    adminInitStatus,
    tokenVerificationReady: Boolean(auth),
  };
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

export async function verifyBearerUser(authHeader?: string): Promise<VerifiedFirebaseUser | null> {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) return null;

  const { db, auth } = ensureAdminSdk();
  if (!auth) return null;

  try {
    const decoded = await auth.verifyIdToken(token);
    if (decoded.firebase?.sign_in_provider === 'anonymous') {
      return null;
    }
    const email = (decoded.email || '').toLowerCase();
    const emailVerified = Boolean(decoded.email_verified);
    let isAdmin = emailVerified && email === ADMIN_BOOTSTRAP_EMAIL;

    if (!isAdmin && emailVerified && db) {
      try {
        const adminDoc = await db.collection('admins').doc(decoded.uid).get();
        isAdmin = adminDoc.exists;
      } catch {
        // ignore admin collection lookup error if DB IAM not yet granted
      }
    }

    return {
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified,
      isAdmin,
    };
  } catch {
    return null;
  }
}
