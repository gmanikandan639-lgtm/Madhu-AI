import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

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

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;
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
    if (!parsed) return null;

    const proj = String(parsed.project_id || parsed.projectId || '').trim();
    if (proj && proj !== EFFECTIVE_PROJECT_ID) return null;

    const clientEmail = String(parsed.client_email || parsed.clientEmail || '').trim();
    const rawPrivateKey = String(parsed.private_key || parsed.privateKey || '');
    const privateKey = normalizePrivateKey(rawPrivateKey);

    if (!clientEmail || !privateKey) return null;
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) return null;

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
    if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) return null;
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
  } catch {
    cachedApp = null;
    cachedDb = null;
  }

  return { app: cachedApp, db: cachedDb };
}

export function getFirebaseProjectInfo(): {
  projectId: string;
  adminSdkConfigured: boolean;
} {
  const { db } = ensureAdminSdk();
  return {
    projectId: EFFECTIVE_PROJECT_ID,
    adminSdkConfigured: Boolean(db),
  };
}
