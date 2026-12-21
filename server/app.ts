import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  checkAdminFirestoreConnectivity,
  getFirebaseProjectInfo,
  verifyBearerUser,
} from './firebaseAdmin.ts';
import { classifyPrompt } from './classifier.ts';
import {
  ConcurrencyLimitError,
  checkAndConsumePublicQuota,
  checkDuplicateRequest,
  getConcurrencyStats,
  getPublicUsageSummary,
  withGeminiConcurrencySlot,
} from './rateLimiter.ts';
import { parseUploadedBuffer, type ParsedAttachment } from './fileParser.ts';
import {
  GeminiServiceError,
  classifyGeminiError,
  generateImageWithMadhu,
  generateMadhuResponse,
  generateMadhuResponseStream,
  getConfiguredGeminiModels,
  getModelHealthSummary,
  translateTextWithMadhu,
  type ChatTurn,
} from './gemini.ts';
import { fetchLiveCricketData, isCricketApiConfigured } from './services/cricketService.ts';
import { fetchLiveWeatherData } from './services/weatherService.ts';
import { isGoogleSearchGroundingInCooldown } from './services/webSearchService.ts';
import {
  loadVoicePreferencesFromServer,
  saveVoicePreferencesToServer,
  synthesizeSpeechWithGemini,
  transcribeAudioWithGemini,
} from './services/voiceService.ts';
import {
  createUserSuggestion,
  listAllSuggestionsForAdmin,
  listSuggestionsForUser,
  makePublicSessionUid,
  reviewSuggestionAsAdmin,
  type SuggestionStatus,
} from './services/suggestionService.ts';
import {
  getDailyDiscoveriesBundle,
  runScheduledDailyResearchJob,
} from './services/dailyResearchService.ts';
import { getResponseMetricsSummary, recordResponseMetric } from './services/metricsService.ts';

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

function createRequestId(): string {
  return `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function logDiagnosticEvent(fields: {
  requestId: string;
  route: string;
  model: string;
  startTimeIso: string;
  ttftMs: number | null;
  totalMs: number;
  httpStatus: number;
  geminiErrorCode: string | null;
  outcome: string;
  authenticated?: boolean;
}): void {
  // Structured non-sensitive diagnostic log (never logs API keys, tokens, emails, or prompts)
  console.info('[Madhu Diagnostic]', JSON.stringify(fields));
}

function formatGeminiErrorMessage(err: unknown): {
  status: number;
  message: string;
  error: string;
  retryable: boolean;
  errorCode: string;
  retryAfterSec?: number;
} {
  if (err instanceof ConcurrencyLimitError) {
    return {
      status: 503,
      message: 'AI service temporarily busy',
      error: err.message,
      retryable: true,
      errorCode: 'CONCURRENCY_BUSY',
      retryAfterSec: err.retryAfterSec,
    };
  }

  const rawMessage = err instanceof Error ? err.message : 'Unable to process your request.';
  if (
    rawMessage.includes('Unsupported file') ||
    rawMessage.includes('exceeds') ||
    rawMessage.includes('Invalid PDF')
  ) {
    return {
      status: 400,
      message: 'Invalid file upload',
      error: rawMessage,
      retryable: false,
      errorCode: 'INVALID_FILE',
    };
  }

  const classified = classifyGeminiError(err);

  if (classified.category === 'CONFIG_ERROR') {
    return {
      status: 500,
      message: 'AI service configuration error',
      error: 'AI service is temporarily unavailable due to a server configuration issue.',
      retryable: false,
      errorCode: 'CONFIG_ERROR',
    };
  }

  if (classified.category === 'QUOTA_EXCEEDED') {
    return {
      status: 429,
      message: 'AI API quota exhausted',
      error: classified.cleanMessage,
      retryable: false,
      errorCode: 'QUOTA_EXCEEDED',
    };
  }

  if (classified.category === 'RATE_LIMIT_429') {
    const retryAfterSec = err instanceof GeminiServiceError ? err.retryAfterSec ?? 5 : 5;
    return {
      status: 429,
      message: 'AI rate limit reached',
      error: classified.cleanMessage,
      retryable: true,
      errorCode: 'RATE_LIMIT_429',
      retryAfterSec,
    };
  }

  if (
    classified.category === 'UNAVAILABLE_503' ||
    classified.category === 'INTERNAL_500' ||
    classified.category === 'NETWORK'
  ) {
    const retryAfterSec = err instanceof GeminiServiceError ? err.retryAfterSec ?? 3 : 3;
    return {
      status: 503,
      message: 'AI service temporarily busy',
      error: classified.cleanMessage,
      retryable: true,
      errorCode: classified.category,
      retryAfterSec,
    };
  }

  if (classified.category === 'TIMEOUT') {
    return {
      status: 504,
      message: 'AI request timed out',
      error: classified.cleanMessage,
      retryable: true,
      errorCode: 'TIMEOUT',
      retryAfterSec: 3,
    };
  }

  if (classified.category === 'PERMISSION_ERROR') {
    return {
      status: 403,
      message: 'AI permission denied',
      error: classified.cleanMessage,
      retryable: false,
      errorCode: 'PERMISSION_ERROR',
    };
  }

  if (classified.category === 'INVALID_REQUEST') {
    return {
      status: 400,
      message: 'Invalid AI request',
      error: classified.cleanMessage,
      retryable: false,
      errorCode: 'INVALID_REQUEST',
    };
  }

  if (classified.category === 'MODEL_NOT_FOUND') {
    return {
      status: 502,
      message: 'AI model unavailable',
      error: 'The selected AI model is currently unavailable. Please try again later.',
      retryable: false,
      errorCode: 'MODEL_NOT_FOUND',
    };
  }

  if (classified.category === 'LIVE_PROVIDER_ERROR') {
    return {
      status: classified.httpStatus >= 400 && classified.httpStatus < 600 ? classified.httpStatus : 502,
      message: 'Live data provider error',
      error: classified.cleanMessage,
      retryable: classified.retryable,
      errorCode: 'LIVE_PROVIDER_ERROR',
      retryAfterSec: 3,
    };
  }

  return {
    status: 500,
    message: 'Unable to process your request',
    error: 'Something went wrong while generating your response. Please try again.',
    retryable: true,
    errorCode: 'UNKNOWN',
  };
}

function sendFormattedError(res: Response, formatted: ReturnType<typeof formatGeminiErrorMessage>): void {
  if (formatted.retryAfterSec) {
    res.setHeader('Retry-After', String(formatted.retryAfterSec));
  }
  res.status(formatted.status).json({
    success: false,
    message: formatted.message,
    error: formatted.error,
    retryable: formatted.retryable,
    errorCode: formatted.errorCode,
    ...(formatted.retryAfterSec ? { retryAfterSec: formatted.retryAfterSec } : {}),
  });
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createApiApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const jsonParser = express.json({ limit: '4mb' });
  app.use((req, res, next) => {
    if (req.body !== undefined && typeof req.body === 'object' && !(req as { _body?: boolean })._body) {
      (req as { _body?: boolean })._body = true;
      next();
      return;
    }
    jsonParser(req, res, next);
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 10 * 1024 * 1024,
      files: 3,
    },
  });

  const startupFirebaseInfo = getFirebaseProjectInfo();
  const startupModels = getConfiguredGeminiModels();
  const startupGeminiConfigured = Boolean((process.env.GEMINI_API_KEY || '').trim());
  console.info(
    '[Madhu Startup]',
    JSON.stringify({
      nodeVersion: process.version,
      runtime: process.env.VERCEL ? 'vercel' : 'node',
      handlerStatus: 'initialized',
      firebaseProjectId: startupFirebaseInfo.projectId,
      firebaseDatabaseId: startupFirebaseInfo.databaseId,
      firebaseAdminStatus: startupFirebaseInfo.adminInitStatus,
      firebaseAdminConfigured: startupFirebaseInfo.adminSdkConfigured,
      geminiConfigured: startupGeminiConfigured,
      primaryModel: startupModels.primaryModel,
      fallbackModel: startupModels.fallbackModel,
      startedAtIso: new Date().toISOString(),
    })
  );

  app.get(
    '/api/health',
    asyncHandler(async (req, res) => {
      const firebaseInfo = getFirebaseProjectInfo();
      const models = getConfiguredGeminiModels();
      const modelHealth = getModelHealthSummary();
      const groundingInCooldown = isGoogleSearchGroundingInCooldown();
      const runFirestoreCheck = req.query.check === 'firestore';
      const firestoreProbe = runFirestoreCheck ? await checkAdminFirestoreConnectivity() : undefined;

      res.json({
        success: true,
        message: 'Service healthy',
        data: {
          ok: true,
          service: 'madhu-assistant',
          runtime: process.env.VERCEL ? 'vercel' : 'node',
          nodeVersion: process.version,
          handlerStatus: 'ready',
          accessMode: 'public',
          geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
          models,
          modelHealth: {
            cooldownModels: modelHealth.cooldownModels,
            groundingInCooldown,
          },
          concurrency: getConcurrencyStats(),
          liveCapabilities: {
            googleSearchGrounding: Boolean((process.env.GEMINI_API_KEY || '').trim()) && !groundingInCooldown,
            liveWeather: 'open-meteo+wttr.in',
            liveWebSearch: 'google_search+live_web_feeds',
            liveCurrency: 'exchange-rate-api+frankfurter',
            liveCricketApiConfigured: isCricketApiConfigured(),
          },
          firebaseProjectId: firebaseInfo.projectId,
          firebaseDatabaseId: firebaseInfo.databaseId,
          firebaseAdminConfigured: firebaseInfo.adminSdkConfigured,
          firebaseAdminStatus: firebaseInfo.adminInitStatus,
          tokenVerificationReady: firebaseInfo.tokenVerificationReady,
          ...(firestoreProbe ? { firestoreProbe } : {}),
          maxFileSizeMb: 10,
        },
      });
    })
  );

  app.get('/api/metrics', (_req, res) => {
    res.json({
      success: true,
      message: 'Response latency and model metrics',
      data: getResponseMetricsSummary(),
    });
  });

  app.get('/api/usage', (req, res) => {
    const ip = getClientIp(req);
    const summary = getPublicUsageSummary(ip);
    res.json({
      success: true,
      message: 'Usage fetched successfully',
      data: summary,
    });
  });

  app.get(
    '/api/live/weather',
    asyncHandler(async (req, res) => {
      const city = typeof req.query.city === 'string' && req.query.city.trim()
        ? req.query.city.trim().slice(0, 80)
        : 'Chennai';
      try {
        const card = await fetchLiveWeatherData(`weather in ${city}`);
        res.json({
          success: true,
          message: `Live weather retrieved from ${card.providerName}`,
          data: card,
        });
      } catch (err) {
        const formatted = formatGeminiErrorMessage(err);
        sendFormattedError(res, formatted);
      }
    })
  );

  app.get(
    '/api/live/cricket',
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : 'India cricket score';
      const matchId = typeof req.query.matchId === 'string' ? req.query.matchId.slice(0, 80) : undefined;
      const force = req.query.refresh === '1' || req.query.refresh === 'true';

      const cricket = await fetchLiveCricketData({
        prompt: q,
        matchId,
        forceRefresh: force,
      });

      res.json({
        success: true,
        message: cricket.configured ? 'Live cricket feed checked' : 'CRICKET_API_KEY not configured',
        data: {
          configured: cricket.configured,
          card: cricket.card,
          error: cricket.error,
        },
      });
    })
  );

  app.post(
    '/api/chat',
    upload.array('files', 3),
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const requestId = createRequestId();
      const startedAt = Date.now();
      const startTimeIso = new Date(startedAt).toISOString();
      const isStreamFallback = req.headers['x-stream-fallback'] === '1';
      let executedModel = 'auto';
      const optionalUser = req.headers.authorization
        ? await verifyBearerUser(req.headers.authorization).catch(() => null)
        : null;
      const authenticated = Boolean(optionalUser);

      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const requestedMode = typeof body.mode === 'string' ? body.mode : 'auto';
        const preferredLanguage = typeof body.preferredLanguage === 'string' ? body.preferredLanguage : 'Auto';
        const actionType =
          body.actionType === 'continue' || body.actionType === 'regenerate' ? body.actionType : 'normal';

        if (!prompt && (!req.files || (req.files as Express.Multer.File[]).length === 0)) {
          logDiagnosticEvent({
            requestId,
            route: '/api/chat',
            model: 'none',
            startTimeIso,
            ttftMs: null,
            totalMs: Date.now() - startedAt,
            httpStatus: 400,
            geminiErrorCode: 'MISSING_INPUT',
            outcome: 'failed_validation',
          });
          res.status(400).json({
            success: false,
            message: 'Missing prompt or attachment',
            error: 'Please enter a message or attach a file.',
            retryable: false,
            errorCode: 'MISSING_INPUT',
          });
          return;
        }
        if (prompt.length > 24000) {
          res.status(400).json({
            success: false,
            message: 'Prompt too long',
            error: 'Prompt exceeds maximum allowed length (24,000 characters).',
            retryable: false,
            errorCode: 'PROMPT_TOO_LONG',
          });
          return;
        }

        if (!isStreamFallback && actionType === 'normal' && checkDuplicateRequest(ip, `${requestedMode}:${prompt.slice(0, 200)}`)) {
          res.setHeader('Retry-After', '2');
          res.status(429).json({
            success: false,
            message: 'Duplicate request blocked',
            error: 'Duplicate request detected. Please wait a moment before sending again.',
            retryable: true,
            errorCode: 'DUPLICATE_REQUEST',
            retryAfterSec: 2,
          });
          return;
        }

        const quota = isStreamFallback
          ? (() => {
              const s = getPublicUsageSummary(ip);
              return {
                allowed: s.remainingDaily > 0,
                reason:
                  s.remainingDaily > 0
                    ? undefined
                    : `Daily fair-use limit (${s.dailyLimit} requests/day) reached for your connection. Please try again tomorrow.`,
                retryAfterSec: 60,
                remainingDaily: s.remainingDaily,
                dailyLimit: s.dailyLimit,
                dailyUsed: s.dailyUsed,
                isGuest: false,
                unlimited: s.unlimited,
              };
            })()
          : checkAndConsumePublicQuota(ip);

        if (!quota.allowed) {
          if (quota.retryAfterSec) {
            res.setHeader('Retry-After', String(quota.retryAfterSec));
          }
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
            retryable: true,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }

        let history: ChatTurn[] = [];
        if (typeof body.history === 'string') {
          try {
            const parsed = JSON.parse(body.history);
            if (Array.isArray(parsed)) {
              history = parsed
                .filter(
                  (t): t is ChatTurn =>
                    Boolean(t) &&
                    (t.role === 'user' || t.role === 'assistant') &&
                    typeof t.content === 'string'
                )
                .slice(-10);
            }
          } catch {
            history = [];
          }
        } else if (Array.isArray(body.history)) {
          history = (body.history as unknown[])
            .filter(
              (t): t is ChatTurn =>
                Boolean(t) &&
                typeof t === 'object' &&
                ((t as ChatTurn).role === 'user' || (t as ChatTurn).role === 'assistant') &&
                typeof (t as ChatTurn).content === 'string'
            )
            .slice(-10);
        }

        const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
        const parsedAttachments: ParsedAttachment[] = [];
        for (const file of uploadedFiles) {
          const parsed = await parseUploadedBuffer(file.buffer, file.originalname, file.mimetype);
          parsedAttachments.push(parsed);
        }

        const classification = classifyPrompt(
          prompt || 'Analyze the attached file thoroughly.',
          parsedAttachments.length > 0,
          parsedAttachments[0]?.extension,
          requestedMode,
          history
        );

        const result = await withGeminiConcurrencySlot(() =>
          generateMadhuResponse({
            prompt: prompt || 'Please analyze the attached file and summarize key insights.',
            history,
            attachments: parsedAttachments,
            classification,
            preferredLanguage,
            actionType,
          })
        );

        executedModel = result.modelMeta?.modelUsed || 'auto';
        const totalMs = result.timing?.totalMs ?? Date.now() - startedAt;

        recordResponseMetric({
          endpoint: '/api/chat',
          taskType: result.taskType,
          modelUsed: executedModel,
          streamed: false,
          cacheHit: Boolean(result.timing?.cacheHit),
          ttftMs: result.timing?.ttftMs ?? totalMs,
          firstSentenceMs: result.timing?.firstSentenceMs ?? null,
          totalMs,
          status: 'ok',
        });

        logDiagnosticEvent({
          requestId,
          route: '/api/chat',
          model: executedModel,
          startTimeIso,
          ttftMs: result.timing?.ttftMs ?? totalMs,
          totalMs,
          httpStatus: 200,
          geminiErrorCode: null,
          outcome: isStreamFallback ? 'completed_via_fallback' : 'completed',
          authenticated,
        });

        res.json({
          success: true,
          message: 'Response generated successfully',
          data: {
            ...result,
            attachments: parsedAttachments.map((a) => ({
              filename: a.filename,
              extension: a.extension,
              sizeBytes: a.sizeBytes,
              summaryInfo: a.summaryInfo,
            })),
            usage: {
              dailyUsed: quota.dailyUsed,
              dailyLimit: quota.dailyLimit,
              remainingDaily: quota.remainingDaily,
              isGuest: false,
              unlimited: quota.unlimited,
            },
          },
        });
      } catch (err) {
        const formatted = formatGeminiErrorMessage(err);
        const totalMs = Date.now() - startedAt;
        recordResponseMetric({
          endpoint: '/api/chat',
          taskType: 'error',
          modelUsed: executedModel,
          streamed: false,
          cacheHit: false,
          ttftMs: 0,
          firstSentenceMs: null,
          totalMs,
          status: formatted.errorCode === 'TIMEOUT' ? 'timeout' : 'error',
        });
        logDiagnosticEvent({
          requestId,
          route: '/api/chat',
          model: executedModel,
          startTimeIso,
          ttftMs: null,
          totalMs,
          httpStatus: formatted.status,
          geminiErrorCode: formatted.errorCode,
          outcome: 'failed',
          authenticated,
        });
        sendFormattedError(res, formatted);
      }
    })
  );

  // Module 4: SSE Streaming Chat Endpoint
  app.post(
    '/api/chat/stream',
    upload.array('files', 3),
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const requestId = createRequestId();
      const startedAt = Date.now();
      const startTimeIso = new Date(startedAt).toISOString();
      const body = (req.body || {}) as Record<string, unknown>;
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      const requestedMode = typeof body.mode === 'string' ? body.mode : 'auto';
      const preferredLanguage = typeof body.preferredLanguage === 'string' ? body.preferredLanguage : 'Auto';
      const actionType =
        body.actionType === 'continue' || body.actionType === 'regenerate' ? body.actionType : 'normal';
      const optionalUser = req.headers.authorization
        ? await verifyBearerUser(req.headers.authorization).catch(() => null)
        : null;
      const authenticated = Boolean(optionalUser);

      if (!prompt && (!req.files || (req.files as Express.Multer.File[]).length === 0)) {
        logDiagnosticEvent({
          requestId,
          route: '/api/chat/stream',
          model: 'none',
          startTimeIso,
          ttftMs: null,
          totalMs: Date.now() - startedAt,
          httpStatus: 400,
          geminiErrorCode: 'MISSING_INPUT',
          outcome: 'failed_validation',
        });
        res.status(400).json({
          success: false,
          message: 'Missing prompt or attachment',
          error: 'Please enter a message or attach a file.',
          retryable: false,
          errorCode: 'MISSING_INPUT',
        });
        return;
      }
      if (prompt.length > 24000) {
        res.status(400).json({
          success: false,
          message: 'Prompt too long',
          error: 'Prompt exceeds maximum allowed length (24,000 characters).',
          retryable: false,
          errorCode: 'PROMPT_TOO_LONG',
        });
        return;
      }

      if (actionType === 'normal' && checkDuplicateRequest(ip, `stream:${requestedMode}:${prompt.slice(0, 200)}`)) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({
          success: false,
          message: 'Duplicate request blocked',
          error: 'Duplicate request detected. Please wait a moment before sending again.',
          retryable: true,
          errorCode: 'DUPLICATE_REQUEST',
          retryAfterSec: 2,
        });
        return;
      }

      const quota = checkAndConsumePublicQuota(ip);
      if (!quota.allowed) {
        if (quota.retryAfterSec) {
          res.setHeader('Retry-After', String(quota.retryAfterSec));
        }
        res.status(429).json({
          success: false,
          message: 'Usage limit reached',
          error: quota.reason || 'Rate limit exceeded.',
          retryable: true,
          errorCode: 'PUBLIC_QUOTA_EXCEEDED',
          ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
        });
        return;
      }

      let history: ChatTurn[] = [];
      if (typeof body.history === 'string') {
        try {
          const parsed = JSON.parse(body.history);
          if (Array.isArray(parsed)) {
            history = parsed
              .filter(
                (t): t is ChatTurn =>
                  Boolean(t) &&
                  (t.role === 'user' || t.role === 'assistant') &&
                  typeof t.content === 'string'
              )
              .slice(-10);
          }
        } catch {
          history = [];
        }
      } else if (Array.isArray(body.history)) {
        history = (body.history as unknown[])
          .filter(
            (t): t is ChatTurn =>
              Boolean(t) &&
              typeof t === 'object' &&
              ((t as ChatTurn).role === 'user' || (t as ChatTurn).role === 'assistant') &&
              typeof (t as ChatTurn).content === 'string'
          )
          .slice(-10);
      }

      const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
      const parsedAttachments: ParsedAttachment[] = [];
      for (const file of uploadedFiles) {
        const parsed = await parseUploadedBuffer(file.buffer, file.originalname, file.mimetype);
        parsedAttachments.push(parsed);
      }

      const classification = classifyPrompt(
        prompt || 'Analyze the attached file thoroughly.',
        parsedAttachments.length > 0,
        parsedAttachments[0]?.extension,
        requestedMode,
        history
      );

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Request-Id', requestId);
      if (typeof (res as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (res as { flushHeaders: () => void }).flushHeaders();
      }

      const writeEvent = (event: string, payload: unknown) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      // NOTE: Listen on `res` (NOT `req`) because Node 22 emits `req.close` once multipart body finishes reading!
      let clientClosed = false;
      res.on('close', () => {
        if (!res.writableFinished) {
          clientClosed = true;
        }
      });

      writeEvent('status', { stage: 'Connecting to Madhu AI...', requestId });

      let firstChunkMs: number | null = null;
      let streamCompleted = false;
      let executedModel = 'auto';

      try {
        await withGeminiConcurrencySlot(async () => {
          const gen = generateMadhuResponseStream({
            prompt: prompt || 'Please analyze the attached file and summarize key insights.',
            history,
            attachments: parsedAttachments,
            classification,
            preferredLanguage,
            actionType,
          });

          for await (const ev of gen) {
            if (clientClosed) break;
            if (ev.type === 'status') {
              writeEvent('status', { stage: ev.stage, requestId });
            } else if (ev.type === 'chunk') {
              if (firstChunkMs === null) {
                firstChunkMs = Math.max(1, Date.now() - startedAt);
              }
              writeEvent('chunk', { delta: ev.delta });
            } else if (ev.type === 'done') {
              executedModel = ev.result.modelMeta?.modelUsed || 'auto';
              const totalMs = ev.result.timing?.totalMs ?? Date.now() - startedAt;
              const ttftMs = ev.result.timing?.ttftMs ?? firstChunkMs ?? totalMs;

              recordResponseMetric({
                endpoint: '/api/chat/stream',
                taskType: ev.result.taskType,
                modelUsed: executedModel,
                streamed: true,
                cacheHit: Boolean(ev.result.timing?.cacheHit),
                ttftMs,
                firstSentenceMs: ev.result.timing?.firstSentenceMs ?? null,
                totalMs,
                status: 'ok',
              });

              writeEvent('done', {
                ...ev.result,
                requestId,
                attachments: parsedAttachments.map((a) => ({
                  filename: a.filename,
                  extension: a.extension,
                  sizeBytes: a.sizeBytes,
                  summaryInfo: a.summaryInfo,
                })),
                usage: {
                  dailyUsed: quota.dailyUsed,
                  dailyLimit: quota.dailyLimit,
                  remainingDaily: quota.remainingDaily,
                  isGuest: false,
                  unlimited: quota.unlimited,
                },
              });
              streamCompleted = true;

              logDiagnosticEvent({
                requestId,
                route: '/api/chat/stream',
                model: executedModel,
                startTimeIso,
                ttftMs,
                totalMs,
                httpStatus: 200,
                geminiErrorCode: null,
                outcome: 'stream_completed',
                authenticated,
              });
            }
          }
        });

        if (clientClosed && !streamCompleted) {
          logDiagnosticEvent({
            requestId,
            route: '/api/chat/stream',
            model: executedModel,
            startTimeIso,
            ttftMs: firstChunkMs,
            totalMs: Date.now() - startedAt,
            httpStatus: 499,
            geminiErrorCode: 'CLIENT_ABORTED',
            outcome: 'stream_aborted_by_client',
          });
        }
      } catch (err) {
        const formatted = formatGeminiErrorMessage(err);
        const totalMs = Date.now() - startedAt;
        recordResponseMetric({
          endpoint: '/api/chat/stream',
          taskType: classification.taskType,
          modelUsed: executedModel,
          streamed: true,
          cacheHit: false,
          ttftMs: firstChunkMs ?? 0,
          firstSentenceMs: null,
          totalMs,
          status: formatted.errorCode === 'TIMEOUT' ? 'timeout' : 'error',
        });
        logDiagnosticEvent({
          requestId,
          route: '/api/chat/stream',
          model: executedModel,
          startTimeIso,
          ttftMs: firstChunkMs,
          totalMs,
          httpStatus: formatted.status,
          geminiErrorCode: formatted.errorCode,
          outcome: 'stream_failed',
          authenticated,
        });
        writeEvent('error', {
          requestId,
          message: formatted.error,
          retryable: formatted.retryable,
          errorCode: formatted.errorCode,
          retryAfterSec: formatted.retryAfterSec,
          httpStatus: formatted.status,
        });
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    })
  );

  // Module 1: Complete Voice Assistant Endpoints
  app.post(
    '/api/voice/transcribe',
    upload.single('audio'),
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      try {
        if (!req.file) {
          res.status(400).json({
            success: false,
            message: 'Missing audio recording',
            error: 'No audio recording uploaded for transcription.',
            retryable: false,
            errorCode: 'MISSING_AUDIO',
          });
          return;
        }
        const quota = checkAndConsumePublicQuota(ip);
        if (!quota.allowed) {
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
            retryable: true,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED',
          });
          return;
        }
        const languageHint = typeof req.body?.languageHint === 'string' ? req.body.languageHint : 'auto';
        const out = await withGeminiConcurrencySlot(() =>
          transcribeAudioWithGemini({
            audioBuffer: req.file!.buffer,
            mimeType: req.file!.mimetype,
            languageHint,
          })
        );
        res.json({
          success: true,
          message: 'Audio transcribed successfully',
          data: out,
        });
      } catch (err) {
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.post(
    '/api/voice/tts',
    asyncHandler(async (req, res) => {
      try {
        const { text, language, voice } = (req.body || {}) as {
          text?: string;
          language?: string;
          voice?: string;
        };
        if (!text || typeof text !== 'string' || !text.trim()) {
          res.status(400).json({
            success: false,
            message: 'Missing text for speech',
            error: 'Please provide text to synthesize.',
            retryable: false,
            errorCode: 'INVALID_REQUEST',
          });
          return;
        }
        const out = await withGeminiConcurrencySlot(() =>
          synthesizeSpeechWithGemini({ text, language, voice })
        );
        res.json({
          success: true,
          message: out.available ? 'Speech generated' : out.message || 'Fallback recommended',
          data: out,
        });
      } catch (err) {
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.get(
    '/api/voice/preferences',
    asyncHandler(async (req, res) => {
      const user = await verifyBearerUser(req.headers.authorization);
      if (!user) {
        res.status(401).json({
          success: false,
          message: 'Authentication required',
          error: 'Sign in with a verified account to load cloud voice preferences.',
          errorCode: 'UNAUTHORIZED',
        });
        return;
      }
      const prefs = await loadVoicePreferencesFromServer(user.uid);
      res.json({
        success: true,
        message: 'Voice preferences fetched',
        data: { preferences: prefs },
      });
    })
  );

  app.post(
    '/api/voice/preferences',
    asyncHandler(async (req, res) => {
      const user = await verifyBearerUser(req.headers.authorization);
      if (!user || !user.emailVerified) {
        res.status(401).json({
          success: false,
          message: 'Verified account required',
          error: 'Sign in with a verified account to sync voice preferences to Firestore.',
          errorCode: 'UNAUTHORIZED',
        });
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      const result = await saveVoicePreferencesToServer(user.uid, body);
      res.json({
        success: true,
        message: result.savedToFirestore
          ? 'Voice preferences saved in Firestore'
          : 'Voice preferences validated',
        data: result,
      });
    })
  );

  // Module 2: User Suggestions & Continuous Improvement
  app.post(
    '/api/suggestions',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const user = await verifyBearerUser(req.headers.authorization);
      const body = (req.body || {}) as { suggestion?: unknown };
      const suggestionText = typeof body.suggestion === 'string' ? body.suggestion.trim() : '';

      if (suggestionText.length < 3 || suggestionText.length > 2000) {
        res.status(400).json({
          success: false,
          message: 'Invalid suggestion',
          error: 'Please enter a suggestion between 3 and 2,000 characters.',
          retryable: false,
          errorCode: 'INVALID_REQUEST',
        });
        return;
      }

      const uid = user?.uid || makePublicSessionUid(ip);
      const created = await createUserSuggestion({
        uid,
        userEmail: user?.email || undefined,
        suggestion: suggestionText,
      });

      res.json({
        success: true,
        message: 'Thank you! Your suggestion has been categorized and submitted for review.',
        data: created,
      });
    })
  );

  app.get(
    '/api/suggestions/mine',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const user = await verifyBearerUser(req.headers.authorization);
      const uid = user?.uid || makePublicSessionUid(ip);
      const items = await listSuggestionsForUser(uid);
      res.json({
        success: true,
        message: 'Your submitted suggestions loaded',
        data: { items, authenticated: Boolean(user) },
      });
    })
  );

  app.get(
    '/api/admin/suggestions',
    asyncHandler(async (req, res) => {
      const user = await verifyBearerUser(req.headers.authorization);
      if (!user) {
        res.status(401).json({
          success: false,
          message: 'Authentication required',
          error: 'Administrator sign-in required.',
          errorCode: 'UNAUTHORIZED',
        });
        return;
      }
      if (!user.isAdmin) {
        res.status(403).json({
          success: false,
          message: 'Administrator permission required',
          error: 'Only administrators may review all user suggestions.',
          errorCode: 'FORBIDDEN',
        });
        return;
      }
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const items = await listAllSuggestionsForAdmin(status);
      res.json({
        success: true,
        message: 'Admin suggestion queue fetched',
        data: { items },
      });
    })
  );

  app.patch(
    '/api/admin/suggestions/:id',
    asyncHandler(async (req, res) => {
      const user = await verifyBearerUser(req.headers.authorization);
      if (!user) {
        res.status(401).json({
          success: false,
          message: 'Authentication required',
          error: 'Administrator sign-in required.',
          errorCode: 'UNAUTHORIZED',
        });
        return;
      }
      if (!user.isAdmin) {
        res.status(403).json({
          success: false,
          message: 'Administrator permission required',
          error: 'Only administrators may moderate suggestions.',
          errorCode: 'FORBIDDEN',
        });
        return;
      }
      const id = String(req.params.id || '').trim();
      const body = (req.body || {}) as {
        status?: SuggestionStatus;
        adminNote?: string;
        approvedRoutingHint?: string;
      };
      if (!body.status || !['pending', 'approved', 'rejected', 'implemented'].includes(body.status)) {
        res.status(400).json({
          success: false,
          message: 'Invalid status',
          error: 'Status must be pending, approved, rejected, or implemented.',
          errorCode: 'INVALID_REQUEST',
        });
        return;
      }
      const updated = await reviewSuggestionAsAdmin({
        id,
        status: body.status,
        adminNote: body.adminNote,
        approvedRoutingHint: body.approvedRoutingHint,
        reviewedBy: user.email || user.uid,
      });
      if (!updated) {
        res.status(404).json({
          success: false,
          message: 'Suggestion not found',
          error: 'No suggestion exists with that ID.',
          errorCode: 'NOT_FOUND',
        });
        return;
      }
      res.json({
        success: true,
        message: `Suggestion marked as ${updated.status}`,
        data: { item: updated },
      });
    })
  );

  // Module 3: Daily Internet Knowledge & Research
  app.get(
    '/api/discoveries',
    asyncHandler(async (_req, res) => {
      const bundle = await getDailyDiscoveriesBundle();
      res.json({
        success: true,
        message: 'Daily discoveries loaded',
        data: bundle,
      });
    })
  );

  const handleDailyResearchRun = asyncHandler(async (req, res) => {
    const cronSecret = (process.env.CRON_SECRET || '').trim();
    const authHeader = req.headers.authorization || '';
    const bearerCronOk = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);
    const user = bearerCronOk ? null : await verifyBearerUser(authHeader);

    if (!bearerCronOk && (!user || !user.isAdmin)) {
      res.status(user ? 403 : 401).json({
        success: false,
        message: 'Administrator or cron authorization required',
        error: 'Only scheduled jobs or verified administrators may trigger daily research.',
        errorCode: user ? 'FORBIDDEN' : 'UNAUTHORIZED',
      });
      return;
    }

    const bundle = await runScheduledDailyResearchJob();
    res.json({
      success: true,
      message: `Daily research run completed (${bundle.items.length} verified items).`,
      data: bundle,
    });
  });

  app.get('/api/cron/daily-research', handleDailyResearchRun);
  app.post('/api/cron/daily-research', handleDailyResearchRun);

  app.post(
    '/api/translate',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      try {
        const { text, targetLanguage, tone } = (req.body || {}) as {
          text?: string;
          targetLanguage?: string;
          tone?: 'formal' | 'conversational' | 'professional';
        };

        if (
          !text ||
          typeof text !== 'string' ||
          !text.trim() ||
          !targetLanguage ||
          typeof targetLanguage !== 'string' ||
          !targetLanguage.trim()
        ) {
          res.status(400).json({
            success: false,
            message: 'Invalid translation request',
            error: 'Both text and targetLanguage are required.',
            retryable: false,
            errorCode: 'INVALID_REQUEST',
          });
          return;
        }

        const quota = checkAndConsumePublicQuota(ip);
        if (!quota.allowed) {
          if (quota.retryAfterSec) {
            res.setHeader('Retry-After', String(quota.retryAfterSec));
          }
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
            retryable: true,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }

        const { translated, modelMeta } = await withGeminiConcurrencySlot(() =>
          translateTextWithMadhu({
            text: text.slice(0, 20000),
            targetLanguage: targetLanguage.slice(0, 40),
            tone,
          })
        );

        res.json({
          success: true,
          message: 'Translation completed successfully',
          data: { translated, modelMeta, usage: quota },
        });
      } catch (err) {
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.post(
    '/api/analyze-file',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      try {
        if (!req.file) {
          res.status(400).json({
            success: false,
            message: 'Missing file',
            error: 'No file uploaded.',
            retryable: false,
            errorCode: 'MISSING_INPUT',
          });
          return;
        }

        const quota = checkAndConsumePublicQuota(ip);
        if (!quota.allowed) {
          if (quota.retryAfterSec) {
            res.setHeader('Retry-After', String(quota.retryAfterSec));
          }
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
            retryable: true,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }

        const parsed = await parseUploadedBuffer(
          req.file.buffer,
          req.file.originalname,
          req.file.mimetype
        );

        const prompt =
          typeof req.body?.prompt === 'string' && req.body.prompt.trim().length > 0
            ? req.body.prompt.trim().slice(0, 4000)
            : 'Analyze this file completely. Provide a clear executive summary, key metrics or tables if applicable, and actionable takeaways.';

        const classification = classifyPrompt(prompt, true, parsed.extension, 'file_analyzer');
        const result = await withGeminiConcurrencySlot(() =>
          generateMadhuResponse({
            prompt,
            history: [],
            attachments: [parsed],
            classification,
          })
        );

        res.json({
          success: true,
          message: 'File analyzed successfully',
          data: {
            file: {
              filename: parsed.filename,
              extension: parsed.extension,
              sizeBytes: parsed.sizeBytes,
              summaryInfo: parsed.summaryInfo,
              extractedPreview: parsed.extractedText?.slice(0, 2000) ?? '',
            },
            analysis: result.replyMarkdown,
            modelMeta: result.modelMeta,
            usage: quota,
          },
        });
      } catch (err) {
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.post(
    '/api/image',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      try {
        const { prompt, aspectRatio } = (req.body || {}) as { prompt?: string; aspectRatio?: string };
        if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
          res.status(400).json({
            success: false,
            message: 'Invalid image prompt',
            error: 'Please describe the image you want to create.',
            retryable: false,
            errorCode: 'INVALID_REQUEST',
          });
          return;
        }

        const quota = checkAndConsumePublicQuota(ip);
        if (!quota.allowed) {
          if (quota.retryAfterSec) {
            res.setHeader('Retry-After', String(quota.retryAfterSec));
          }
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
            retryable: true,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }

        const imgResult = await withGeminiConcurrencySlot(() =>
          generateImageWithMadhu({
            prompt: prompt.trim().slice(0, 2000),
            aspectRatio,
          })
        );
        res.json({
          success: true,
          message: imgResult.message,
          data: { ...imgResult, usage: quota },
        });
      } catch (err) {
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.all('/api/*', (req, res) => {
    res.status(404).json({
      success: false,
      message: 'API endpoint not found',
      error: `No API handler matches ${req.method} ${req.originalUrl}`,
      retryable: false,
      errorCode: 'NOT_FOUND',
    });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Uploaded file exceeds the 10 MB limit.'
          : err.code === 'LIMIT_FILE_COUNT'
            ? 'Maximum 3 files can be uploaded at once.'
            : err.message;
      res.status(400).json({
        success: false,
        message: 'File upload rejected',
        error: msg,
        retryable: false,
        errorCode: 'UPLOAD_ERROR',
      });
      return;
    }

    if (err instanceof SyntaxError) {
      res.status(400).json({
        success: false,
        message: 'Invalid JSON request body',
        error: 'Malformed JSON payload sent to API.',
        retryable: false,
        errorCode: 'INVALID_JSON',
      });
      return;
    }

    sendFormattedError(res, formatGeminiErrorMessage(err));
  });

  return app;
}
