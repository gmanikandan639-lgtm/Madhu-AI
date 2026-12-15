import { createRemoteJWKSet, jwtVerify } from 'jose';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';

const ADMIN_EMAIL = 'gmanikandan639@gmail.com';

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
  isAdmin: boolean;
}

export interface RequestWithAuth extends Request {
  authUser?: AuthenticatedUser;
}

export async function verifyFirebaseBearer(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    // Guest access allowed for initial preview, strictly limited by IP rate limiter
    next();
    return;
  }

  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      message: 'Authentication failed',
      error: 'Invalid authorization header format.',
    });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token || !FIREBASE_PROJECT_ID) {
    res.status(401).json({
      success: false,
      message: 'Authentication failed',
      error: 'Authentication token missing or project not configured.',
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

    const email = typeof payload.email === 'string' ? payload.email : null;
    const emailVerified = payload.email_verified === true;
    const isAdmin = emailVerified && email === ADMIN_EMAIL;

    req.authUser = { uid, email, emailVerified, isAdmin };
    next();
  } catch {
    res.status(401).json({
      success: false,
      message: 'Authentication expired',
      error: 'Expired or invalid authentication token. Please sign in again.',
    });
  }
}

export function requireAdmin(req: RequestWithAuth, res: Response, next: NextFunction): void {
  if (!req.authUser?.isAdmin) {
    res.status(403).json({
      success: false,
      message: 'Access denied',
      error: 'Administrator privileges required.',
    });
    return;
  }
  next();
}
