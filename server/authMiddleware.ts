import type { Request, Response, NextFunction } from 'express';
import { adminStore } from './adminStore.ts';
import {
  checkFirestoreUserAccess,
  getEffectiveFirebaseProjectId,
  verifyIdTokenSecure,
} from './firebaseAdmin.ts';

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
 * Validates against FIREBASE_PROJECT_ID (madhu-ai-23221) and checks
 * deactivation / admin status in both server store and Firestore Admin SDK.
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
  const projectId = getEffectiveFirebaseProjectId();
  if (!token || !projectId) {
    res.status(401).json({
      success: false,
      message: 'Authentication failed',
      error: 'Authentication token missing or Firebase project not configured.',
    });
    return;
  }

  try {
    const decoded = await verifyIdTokenSecure(token);

    if (decoded.provider === 'anonymous') {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
        error: 'Guest or anonymous access is disabled. Please sign in with a registered account.',
      });
      return;
    }

    const fsAccess = await checkFirestoreUserAccess(decoded.uid);

    if (adminStore.isUserDeactivated(decoded.uid) || fsAccess?.isDeactivated) {
      res.status(403).json({
        success: false,
        message: 'Account deactivated',
        error: 'Your account has been deactivated by an administrator.',
      });
      return;
    }

    const isAdmin =
      decoded.emailVerified &&
      (adminStore.isServerAdmin(decoded.uid) || Boolean(fsAccess?.isAdmin));

    if (isAdmin && !adminStore.isServerAdmin(decoded.uid)) {
      adminStore.registerAdminFromPersistence(decoded.uid, decoded.email);
    }

    req.authUser = {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: decoded.emailVerified,
      provider: decoded.provider,
      isAdmin,
    };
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
