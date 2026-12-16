import type { Request, Response, NextFunction } from 'express';
import { adminStore, type AdminTokenPayload } from './adminStore.ts';

export interface RequestWithAdminAuth extends Request {
  adminSession?: AdminTokenPayload;
}

/**
 * Mandatory server-signed Admin Bearer token check for every protected API route.
 * Public user access and Firebase client user sessions are disabled.
 */
export function requireAdminAuth(
  req: RequestWithAdminAuth,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      message: 'Admin authentication required',
      error: 'Please sign in with your administrator access key to continue.',
    });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = adminStore.verifyAdminToken(token);
  if (!payload) {
    res.status(401).json({
      success: false,
      message: 'Admin session expired',
      error: 'Your administrator session has expired or is invalid. Please sign in again.',
    });
    return;
  }

  req.adminSession = payload;
  next();
}
