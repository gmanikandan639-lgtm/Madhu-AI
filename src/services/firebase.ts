import { initializeApp, getApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  EmailAuthProvider,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updatePassword,
  updateProfile,
  sendEmailVerification,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId || 'madhu-ai-23221';
export const ADMIN_EMAIL = 'gmanikandan639@gmail.com';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

try {
  appInstance = getApps().length ? getApp() : initializeApp(firebaseConfig);
  authInstance = getAuth(appInstance);
  dbInstance =
    firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(appInstance, firebaseConfig.firestoreDatabaseId)
      : getFirestore(appInstance);

  // Non-blocking boot connection check per Firestore SDK guidance
  void getDocFromServer(doc(dbInstance, 'test', 'connection')).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  });
} catch (err) {
  console.warn('[Madhu Firebase] Client SDK initialization skipped:', err);
}

export const firebaseApp = appInstance;
export const auth = authInstance;
export const db = dbInstance;

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = auth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isAnonymousUser(user: User | null): boolean {
  return Boolean(user && user.isAnonymous);
}

export function isVerifiedAdminUser(user: User | null): boolean {
  if (!user || user.isAnonymous || !user.emailVerified) return false;
  return (user.email || '').toLowerCase() === ADMIN_EMAIL;
}

export function subscribeToAuth(cb: (user: User | null) => void): () => void {
  if (!auth) {
    cb(null);
    return () => undefined;
  }
  return onAuthStateChanged(auth, cb);
}

let pendingAnonymousSession: Promise<User | null> | null = null;

/**
 * Quietly establishes a Firebase Anonymous Auth session in the background
 * for public visitors without displaying any login prompt or signup modal.
 */
export async function ensureAnonymousVisitorSession(): Promise<User | null> {
  if (!auth) return null;
  if (auth.currentUser) return auth.currentUser;
  if (pendingAnonymousSession) return pendingAnonymousSession;

  pendingAnonymousSession = (async () => {
    try {
      // Wait briefly for Firebase to restore any persisted session before signing in anonymously.
      const existing = await new Promise<User | null>((resolve) => {
        const timer = setTimeout(() => {
          unsub();
          resolve(auth?.currentUser ?? null);
        }, 1200);
        const unsub = onAuthStateChanged(auth!, (u) => {
          clearTimeout(timer);
          unsub();
          resolve(u);
        });
      });
      if (existing) return existing;
      if (auth!.currentUser) return auth!.currentUser;
      const cred = await signInAnonymously(auth!);
      return cred.user;
    } catch (err) {
      // If Anonymous sign-in is disabled in Firebase Console, fall back cleanly to server-side hashed identity.
      console.warn(
        '[Madhu Firebase] Background anonymous visitor session unavailable:',
        err instanceof Error ? err.message : String(err)
      );
      return null;
    } finally {
      pendingAnonymousSession = null;
    }
  })();

  return pendingAnonymousSession;
}

async function ensureUserProfileDoc(user: User): Promise<void> {
  if (!db || user.isAnonymous || !user.emailVerified) return;
  const profilePath = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || user.email?.split('@')[0] || 'User').slice(0, 120),
        email: (user.email || '').slice(0, 180),
        role: 'user',
        accountStatus: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    // Non-fatal if user email isn't verified or rules restrict write
    console.warn(`[Madhu Firebase] Could not sync ${profilePath}:`, err);
  }
}

export async function signInWithGoogleAccount(): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Authentication is not available in this browser session.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  await ensureUserProfileDoc(cred.user);
  return cred.user;
}

export async function signInWithEmailAccount(email: string, password: string): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Authentication is not available.');
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  await ensureUserProfileDoc(cred.user);
  return cred.user;
}

export async function registerWithEmailAccount(
  email: string,
  password: string,
  displayName?: string
): Promise<User> {
  if (!auth) {
    throw new Error('Firebase Authentication is not available.');
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName?.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 120) });
  }
  try {
    await sendEmailVerification(cred.user);
  } catch {
    // Ignore email rate limit during rapid signups
  }
  return cred.user;
}

export async function signOutFirebase(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export async function getOptionalFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth?.currentUser) return null;
  try {
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function getNonAnonymousFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth?.currentUser || auth.currentUser.isAnonymous) return null;
  try {
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function sendAdminPasswordReset(email: string): Promise<void> {
  if (!auth) {
    throw new Error('Firebase Authentication is not available.');
  }
  const cleanEmail = email.trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function changeCurrentUserPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  if (!auth?.currentUser || auth.currentUser.isAnonymous) {
    throw new Error('You must be signed in as a verified administrator to change your password.');
  }
  const user = auth.currentUser;
  if (!user.email) {
    throw new Error('No email address is attached to this account.');
  }
  if (newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters long.');
  }
  const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
  if (!hasPasswordProvider) {
    throw new Error(
      'This account currently signs in via Google only. Use "Forgot Password" on the login screen to set an email password or manage your password in Google.'
    );
  }
  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

export function getCurrentUserProviders(): string[] {
  if (!auth?.currentUser || auth.currentUser.isAnonymous) return [];
  return auth.currentUser.providerData.map((p) => p.providerId);
}

