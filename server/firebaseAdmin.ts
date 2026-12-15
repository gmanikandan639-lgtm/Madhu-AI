import fs from 'fs';
import path from 'path';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { ManagedUserRecord, ServerAppSettings } from './adminStore.ts';

interface BundledConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

function readBundledConfig(): BundledConfig {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as BundledConfig;
    }
  } catch {
    // ignore
  }
  return {};
}

const BUNDLED_CONFIG = readBundledConfig();
const EFFECTIVE_PROJECT_ID =
  (process.env.FIREBASE_PROJECT_ID || '').trim() || BUNDLED_CONFIG.projectId || 'madhu-ai-23221';
const EFFECTIVE_DATABASE_ID =
  (process.env.FIREBASE_DATABASE_ID || '').trim() || BUNDLED_CONFIG.firestoreDatabaseId || '(default)';

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let initError: string | null = null;
let initAttempted = false;

function parseServiceAccountFromEnv(): (ServiceAccount & { project_id?: string }) | null {
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as ServiceAccount & {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      const proj = (parsed.project_id || parsed.projectId || '').trim();
      if (proj && proj !== EFFECTIVE_PROJECT_ID) {
        initError = `Service-account project_id (${proj}) does not match configured Firebase project (${EFFECTIVE_PROJECT_ID}).`;
        return null;
      }
      if ((parsed.client_email || parsed.clientEmail) && (parsed.private_key || parsed.privateKey)) {
        return {
          ...parsed,
          projectId: proj || EFFECTIVE_PROJECT_ID,
          clientEmail: parsed.client_email || parsed.clientEmail,
          privateKey: (parsed.private_key || parsed.privateKey || '').replace(/\\n/g, '\n'),
        };
      }
    } catch {
      initError = 'Invalid FIREBASE_SERVICE_ACCOUNT_JSON format.';
      return null;
    }
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (clientEmail && privateKey) {
    return {
      projectId: EFFECTIVE_PROJECT_ID,
      clientEmail,
      privateKey,
    };
  }

  return null;
}

function ensureAdminSdk(): { app: App | null; auth: Auth | null; db: Firestore | null } {
  if (initAttempted) {
    return { app: cachedApp, auth: cachedAuth, db: cachedDb };
  }
  initAttempted = true;

  const sa = parseServiceAccountFromEnv();
  if (!sa) {
    return { app: null, auth: null, db: null };
  }

  try {
    cachedApp = getApps().length
      ? getApp()
      : initializeApp({
          credential: cert(sa),
          projectId: EFFECTIVE_PROJECT_ID,
        });
    cachedAuth = getAuth(cachedApp);
    cachedDb =
      EFFECTIVE_DATABASE_ID && EFFECTIVE_DATABASE_ID !== '(default)'
        ? getFirestore(cachedApp, EFFECTIVE_DATABASE_ID)
        : getFirestore(cachedApp);
  } catch (err) {
    initError = err instanceof Error ? err.message : 'Failed to initialize Firebase Admin SDK.';
    cachedApp = null;
    cachedAuth = null;
    cachedDb = null;
  }

  return { app: cachedApp, auth: cachedAuth, db: cachedDb };
}

export function getEffectiveFirebaseProjectId(): string {
  return EFFECTIVE_PROJECT_ID;
}

export function getAdminSdkDiagnostics(): {
  projectId: string;
  databaseId: string;
  adminSdkConfigured: boolean;
  initError: string | null;
} {
  const { db } = ensureAdminSdk();
  return {
    projectId: EFFECTIVE_PROJECT_ID,
    databaseId: EFFECTIVE_DATABASE_ID,
    adminSdkConfigured: Boolean(db),
    initError,
  };
}

export interface VerifiedTokenPayload {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  provider: string;
}

/**
 * Verifies a Firebase ID token against EFFECTIVE_PROJECT_ID (madhu-ai-23221).
 * Uses Firebase Admin Auth verifyIdToken when service-account credentials are configured,
 * and falls back to Google JWKS signature verification pinned to EFFECTIVE_PROJECT_ID.
 */
export async function verifyIdTokenSecure(token: string): Promise<VerifiedTokenPayload> {
  const { auth } = ensureAdminSdk();
  if (auth) {
    const decoded = await auth.verifyIdToken(token);
    const provider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : 'password';
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      emailVerified: decoded.email_verified === true,
      provider,
    };
  }

  const { payload } = await jwtVerify(token, JWKS, {
    issuer: `https://securetoken.google.com/${EFFECTIVE_PROJECT_ID}`,
    audience: EFFECTIVE_PROJECT_ID,
  });

  const uid = typeof payload.sub === 'string' ? payload.sub : '';
  if (!uid) {
    throw new Error('Invalid Firebase ID token subject.');
  }

  const firebaseMeta = (payload.firebase as { sign_in_provider?: string } | undefined) || {};
  const provider =
    typeof firebaseMeta.sign_in_provider === 'string' ? firebaseMeta.sign_in_provider : 'password';

  return {
    uid,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: payload.email_verified === true,
    provider,
  };
}

export async function checkFirestoreUserAccess(uid: string): Promise<{
  isAdmin: boolean;
  isDeactivated: boolean;
  adminClaimed: boolean;
} | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;

  try {
    const [adminSnap, userSnap, lockSnap, anyAdminSnap] = await Promise.all([
      db.doc(`admins/${uid}`).get(),
      db.doc(`users/${uid}`).get(),
      db.doc('appConfig/adminSetup').get(),
      db.collection('admins').limit(1).get(),
    ]);

    const userData = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : null;
    const isAdmin = adminSnap.exists || userData?.role === 'admin';
    const isDeactivated = userData?.accountStatus === 'deactivated';
    const adminClaimed = lockSnap.exists || !anyAdminSnap.empty;

    return { isAdmin, isDeactivated, adminClaimed };
  } catch {
    return null;
  }
}

export async function claimInitialAdminInFirestore(params: {
  uid: string;
  email: string | null;
  fullName?: string;
}): Promise<{ ok: boolean; error?: string } | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;

  try {
    return await db.runTransaction(async (tx) => {
      const lockRef = db.doc('appConfig/adminSetup');
      const adminRef = db.doc(`admins/${params.uid}`);
      const userRef = db.doc(`users/${params.uid}`);

      const [lockSnap, existingAdminsSnap, userSnap] = await Promise.all([
        tx.get(lockRef),
        tx.get(db.collection('admins').limit(1)),
        tx.get(userRef),
      ]);

      if (lockSnap.exists || !existingAdminsSnap.empty) {
        return {
          ok: false,
          error: 'Initial administrator setup has already been completed and locked in Firestore.',
        };
      }

      const now = FieldValue.serverTimestamp();
      tx.set(lockRef, {
        adminClaimed: true,
        initialAdminUid: params.uid,
        claimedAt: now,
      });

      tx.set(adminRef, {
        uid: params.uid,
        email: (params.email || 'admin@example.com').slice(0, 200),
        createdAt: now,
      });

      if (userSnap.exists) {
        tx.update(userRef, {
          role: 'admin',
          accountStatus: 'active',
          updatedAt: now,
        });
      } else {
        tx.set(userRef, {
          uid: params.uid,
          fullName: (params.fullName || params.email?.split('@')[0] || 'Administrator').slice(0, 120),
          email: (params.email || 'admin@example.com').slice(0, 200),
          mobileNumber: '',
          provider: 'firebase',
          role: 'admin',
          accountStatus: 'active',
          emailVerified: true,
          preferredLanguage: 'Auto',
          theme: 'dark',
          createdAt: now,
          lastLogin: now,
          updatedAt: now,
        });
      }

      return { ok: true };
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to save initial admin role in Firestore.',
    };
  }
}

export async function listUsersFromFirestoreAdmin(): Promise<ManagedUserRecord[] | null> {
  const { db } = ensureAdminSdk();
  if (!db) return null;
  try {
    const snap = await db.collection('users').limit(200).get();
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      const toIso = (val: unknown): string => {
        if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
          return (val as { toDate: () => Date }).toDate().toISOString();
        }
        return new Date().toISOString();
      };
      return {
        uid: String(raw.uid || d.id),
        fullName: String(raw.fullName || 'Madhu User'),
        email: String(raw.email || ''),
        mobileNumber: String(raw.mobileNumber || ''),
        photoURL: String(raw.photoURL || ''),
        provider: String(raw.provider || 'password'),
        role: raw.role === 'admin' ? 'admin' : 'user',
        accountStatus: raw.accountStatus === 'deactivated' ? 'deactivated' : 'active',
        emailVerified: Boolean(raw.emailVerified),
        createdAt: toIso(raw.createdAt),
        lastLogin: toIso(raw.lastLogin),
        totalRequests: Number(raw.totalRequests || 0),
        totalFilesProcessed: Number(raw.totalFilesProcessed || 0),
      };
    });
  } catch {
    return null;
  }
}

export async function setUserStatusInFirestoreAdmin(
  targetUid: string,
  status: 'active' | 'deactivated'
): Promise<boolean> {
  const { db } = ensureAdminSdk();
  if (!db) return false;
  try {
    await db.doc(`users/${targetUid}`).update({
      accountStatus: status,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  } catch {
    return false;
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
        requireEmailVerification: settings.requireEmailVerification,
        updatedBy: settings.updatedBy,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return true;
  } catch {
    return false;
  }
}
