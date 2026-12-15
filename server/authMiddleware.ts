import { createRemoteJWKSet, jwtVerify } from 'jose';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { adminStore } from './adminStore.ts';

function loadFirebaseProjectId(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
      if (raw.projectId) return raw.projectId;
    }
  } catch {
    // ignore
  }
  return process.env.FIREBASE_PROJECT_ID || '';
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();
const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export interface AuthenticatedUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  provider: string;
  isAdmin: boolean;
}

export interface RequestWithAuth extends Request {
  authUser?: AuthenticatedUser;
}

/**
 * Mandatory Firebase ID token verification for protected API routes.
 * Rejects unauthenticated / guest / anonymous / deactivated callers.
 */
export async function verifyFirebaseBearer(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      message: 'Authentication required',
      error: 'Please sign in with Google or your registered account to access Madhu AI.',
    });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token || !FIREBASE_PROJECT_ID) {
    res.status(401).json({
      success: false,
      message: 'Authentication failed',
      error: 'Authentication token missing or Firebase project not configured.',
    });
    return;
  }

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });

    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    if (!uid) {
      res.status(401).json({
        success: false,
        message: 'Authentication failed',
        error: 'Invalid Firebase ID token subject.',
      });
      return;
    }

    const firebaseMeta = (payload.firebase as { sign_in_provider?: string } | undefined) || {};
    const provider = typeof firebaseMeta.sign_in_provider === 'string' ? firebaseMeta.sign_in_provider : 'password';
    if (provider === 'anonymous') {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
        error: 'Guest or anonymous access is disabled. Please sign in with a registered account.',
      });
      return;
    }

    if (adminStore.isUserDeactivated(uid)) {
      res.status(403).json({
        success: false,
        message: 'Account deactivated',
        error: 'Your account has been deactivated by an administrator.',
      });
      return;
    }

    const email = typeof payload.email === 'string' ? payload.email : null;
    const emailVerified = payload.email_verified === true;
    const isAdmin = emailVerified && adminStore.isServerAdmin(uid);

    req.authUser = { uid, email, emailVerified, provider, isAdmin };
    next();
  } catch {
    res.status(401).json({
      success: false,
      message: 'Authentication expired',
      error: 'Expired or invalid authentication token. Please sign in again.',
    });
  }
}

export function requireVerifiedIfPolicyEnabled(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction
): void {
  const settings = adminStore.getSettings();
  if (settings.requireEmailVerification && !req.authUser?.emailVerified) {
    res.status(403).json({
      success: false,
      message: 'Email verification required',
      error: 'Please verify your email address before using AI features.',
    });
    return;
  }
  next();
}

export function requireAdmin(req: RequestWithAuth, res: Response, next: NextFunction): void {
  if (!req.authUser?.isAdmin) {
    res.status(403).json({
      success: false,
      message: 'Access denied',
      error: 'Server-verified administrator privileges are required.',
    });
    return;
  }
  next();
}
