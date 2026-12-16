import type { IncomingMessage, ServerResponse } from 'http';
import type express from 'express';
import { createApiApp } from '../server/app.ts';

let cachedApp: express.Express | null = null;

function getApp(): express.Express {
  if (!cachedApp) {
    cachedApp = createApiApp();
  }
  return cachedApp;
}

function normalizeVercelApiUrl(req: IncomingMessage): void {
  const rawUrl = req.url || '/api/health';
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const rewrittenPath = parsed.searchParams.get('__path');
    if (rewrittenPath) {
      parsed.searchParams.delete('__path');
      const normalizedPath = rewrittenPath.startsWith('/api/')
        ? rewrittenPath
        : `/api/${rewrittenPath.replace(/^\/+/, '')}`;
      const qs = parsed.searchParams.toString();
      req.url = qs ? `${normalizedPath}?${qs}` : normalizedPath;
      return;
    }

    if (parsed.pathname === '/api/index') {
      const original =
        (typeof req.headers['x-vercel-original-url'] === 'string' &&
          req.headers['x-vercel-original-url']) ||
        (typeof req.headers['x-invoke-path'] === 'string' && req.headers['x-invoke-path']) ||
        '';
      if (original.startsWith('/api/') && original !== '/api/index') {
        const qs = parsed.searchParams.toString();
        req.url = qs ? `${original}?${qs}` : original;
      }
    }
  } catch {
    // Keep req.url as-is if URL parsing fails
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    normalizeVercelApiUrl(req);
    const app = getApp();
    await new Promise<void>((resolve, reject) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      res.once('error', reject);
      app(req as unknown as express.Request, res as unknown as express.Response);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected serverless backend error';
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message: 'Backend server error',
          error: message,
        })
      );
    }
  }
}

