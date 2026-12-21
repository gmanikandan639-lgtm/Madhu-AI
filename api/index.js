// Pure JavaScript ESM Vercel serverless entry point.
// Loads the pre-bundled server app lazily inside try/catch so startup errors
// are sanitized, logged, and returned as structured JSON instead of crashing
// the runtime with an opaque FUNCTION_INVOCATION_FAILED response.

let cachedAppPromise = null;
let lastStartupDiagnostic = null;

function sanitizeSensitiveText(input) {
  return String(input || '')
    .replace(/-----BEGIN[\s\S]*?END[^-]*-----/g, '[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED_KEY]')
    .replace(/ya29\.[0-9A-Za-z._-]+/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/("?(?:GEMINI_API_KEY|FIREBASE_SERVICE_ACCOUNT_JSON|private_key|private_key_id|client_email)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[REDACTED]');
}

function classifyStartupError(err) {
  const code = err && typeof err === 'object' && 'code' in err ? String(err.code || '') : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (code === 'ERR_UNKNOWN_FILE_EXTENSION') return 'UNKNOWN_FILE_EXTENSION';
  if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') return 'MODULE_NOT_FOUND';
  if (code === 'ERR_REQUIRE_ESM') return 'REQUIRE_ESM_INCOMPATIBILITY';
  if (err instanceof SyntaxError || code === 'ERR_INVALID_MODULE_SPECIFIER') return 'MODULE_SYNTAX_ERROR';
  if (/node.*version|unsupported.*node|engine/i.test(msg)) return 'NODE_VERSION_MISMATCH';
  if (/createApiApp/i.test(msg)) return 'HANDLER_EXPORT_ERROR';
  return 'HANDLER_INIT_ERROR';
}

function recordStartupFailure(err) {
  const category = classifyStartupError(err);
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown startup error');
  const rawStack = err instanceof Error && err.stack ? err.stack : '';
  const diagnostic = {
    nodeVersion: process.version,
    runtime: process.env.VERCEL ? 'vercel' : 'node',
    handlerStatus: 'failed',
    errorCategory: category,
    errorCode: err && typeof err === 'object' && 'code' in err ? String(err.code || '') : undefined,
    message: sanitizeSensitiveText(rawMessage).slice(0, 320),
    geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    firebaseEnvPresent: Boolean((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim()),
    recordedAtIso: new Date().toISOString(),
  };
  lastStartupDiagnostic = diagnostic;
  console.error(
    '[Madhu Startup Error]',
    JSON.stringify({
      ...diagnostic,
      stack: sanitizeSensitiveText(rawStack).slice(0, 2000),
    })
  );
  return diagnostic;
}

function normalizeVercelApiUrl(req) {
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

async function getOrInitApp() {
  if (!cachedAppPromise) {
    cachedAppPromise = (async () => {
      // Static literal import path ensures Vercel's file tracer includes api/_app.mjs
      // and all external runtime dependencies imported inside it.
      const mod = await import('./_app.mjs');
      if (!mod || typeof mod.createApiApp !== 'function') {
        throw new Error('Compiled server bundle does not export createApiApp()');
      }
      const app = mod.createApiApp();
      lastStartupDiagnostic = {
        nodeVersion: process.version,
        runtime: process.env.VERCEL ? 'vercel' : 'node',
        handlerStatus: 'ready',
        recordedAtIso: new Date().toISOString(),
      };
      return app;
    })();
  }
  try {
    return await cachedAppPromise;
  } catch (err) {
    cachedAppPromise = null;
    throw err;
  }
}

export default async function handler(req, res) {
  try {
    normalizeVercelApiUrl(req);
    const app = await getOrInitApp();
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        res.removeListener('finish', onDone);
        res.removeListener('close', onDone);
        res.removeListener('error', onError);
      };
      const onDone = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(err);
      };
      res.once('finish', onDone);
      res.once('close', onDone);
      res.once('error', onError);
      app(req, res);
    });
  } catch (err) {
    const diagnostic = recordStartupFailure(err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message: 'Backend failed to initialize',
          errorCode: diagnostic.errorCategory,
          error: 'Serverless startup failed. Check protected Vercel runtime logs for details.',
          nodeVersion: diagnostic.nodeVersion,
          handlerStatus: 'failed',
        })
      );
    }
  }
}

export function getLastStartupDiagnostic() {
  return lastStartupDiagnostic;
}
