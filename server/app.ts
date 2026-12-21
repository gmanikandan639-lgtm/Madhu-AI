import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  checkAdminFirestoreConnectivity,
  getFirebaseProjectInfo,
  listAdminAccounts,
  provisionAdminAccount,
  revokeAdminRole,
  syncAdminClaimsForUid,
  verifyBearerIdentity,
  verifyBearerUser,
  type VerifiedFirebaseUser,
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
import { fetchOfficialRbiLatestNews } from './services/rbiNewsService.ts';
import {
  commitVisitorQuota,
  getAdminDashboardMetrics,
  getAdminVisitorDetail,
  getQuotaSettings,
  getVisitorUsageStatus,
  listAdminAuditLogs,
  listAdminVisitors,
  makeServerDerivedVisitorUid,
  recordAdminAuditLog,
  releaseVisitorQuota,
  reserveVisitorQuota,
  resetVisitorQuotaAsAdmin,
  setVisitorBlockedAsAdmin,
  updateQuotaSettings,
} from './services/visitorQuotaService.ts';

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

  const resolveVisitorIdentity = async (req: Request, ip: string) => {
    const bearer = await verifyBearerIdentity(req.headers.authorization).catch(() => null);
    if (bearer) {
      return {
        uid: bearer.uid,
        visitorType: bearer.isAnonymous ? ('anonymous' as const) : ('signed_in' as const),
        isAnonymous: bearer.isAnonymous,
        isAdmin: bearer.isAdmin,
        email: bearer.email,
        authenticated: !bearer.isAnonymous,
      };
    }
    return {
      uid: makeServerDerivedVisitorUid(ip),
      visitorType: 'ip_session' as const,
      isAnonymous: true,
      isAdmin: false,
      email: '',
      authenticated: false,
    };
  };

  const requireVerifiedAdmin = async (
    req: Request,
    res: Response
  ): Promise<VerifiedFirebaseUser | null> => {
    const user = await verifyBearerUser(req.headers.authorization);
    if (!user) {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
        error: 'Administrator sign-in required.',
        errorCode: 'UNAUTHORIZED',
      });
      return null;
    }
    if (!user.isAdmin) {
      res.status(403).json({
        success: false,
        message: 'Administrator permission required',
        error: 'Only authorized administrators may access this resource.',
        errorCode: 'FORBIDDEN',
      });
      return null;
    }
    return user;
  };

  app.get(
    '/api/usage',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const visitor = await resolveVisitorIdentity(req, ip);
      const status = await getVisitorUsageStatus({
        uid: visitor.uid,
        isAnonymous: visitor.isAnonymous,
        isAdmin: visitor.isAdmin,
      });
      res.json({
        success: true,
        message: 'Usage fetched successfully',
        data: {
          dailyUsed: status.dailyUsed,
          dailyLimit: status.dailyLimit,
          remainingDaily: status.remainingDaily,
          limitEnabled: status.limitEnabled,
          resetTimezone: status.resetTimezone,
          nextResetIso: status.nextResetIso,
          dayKey: status.dayKey,
          isGuest: visitor.isAnonymous,
          isAnonymous: visitor.isAnonymous,
          isAdmin: visitor.isAdmin,
          unlimited: status.unlimited,
          blocked: status.blocked,
          visitorIdPreview: visitor.isAdmin ? 'admin' : visitor.uid.slice(0, 12),
        },
      });
    })
  );

  app.get(
    '/api/rbi-news',
    asyncHandler(async (req, res) => {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const bundle = await fetchOfficialRbiLatestNews(forceRefresh);
      res.json({
        success: true,
        message: bundle.available
          ? 'Official RBI press releases and notifications loaded'
          : 'Official RBI feed currently unavailable',
        data: bundle,
      });
    })
  );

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
      const visitor = await resolveVisitorIdentity(req, ip);
      const authenticated = visitor.authenticated;
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;
      let reservedQuota = false;
      let reservedDayKey: string | undefined;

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

        // IP-based soft abuse protection (skipped for verified admins)
        if (!visitor.isAdmin && !isStreamFallback) {
          const ipGuard = checkAndConsumePublicQuota(ip);
          if (!ipGuard.allowed) {
            if (ipGuard.retryAfterSec) {
              res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
            }
            res.status(429).json({
              success: false,
              message: 'Rate limit exceeded',
              error: ipGuard.reason || 'Too many requests from this network. Please wait a moment.',
              retryable: true,
              errorCode: 'RATE_LIMIT_429',
              ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
            });
            return;
          }
        }

        const quota = await reserveVisitorQuota({
          uid: visitor.uid,
          visitorType: visitor.visitorType,
          isAdmin: visitor.isAdmin,
          ip,
          requestId,
          idempotencyKey: clientIdempotencyKey,
        });

        if (!quota.allowed) {
          if (quota.retryAfterSec) {
            res.setHeader('Retry-After', String(quota.retryAfterSec));
          }
          res.status(quota.statusCode).json({
            success: false,
            message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
            error: quota.reason || 'Daily usage limit reached.',
            retryable: false,
            errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }
        reservedQuota = !quota.alreadyCounted && !visitor.isAdmin;
        reservedDayKey = quota.dayKey;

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

        const committedUsage = await commitVisitorQuota({
          uid: visitor.uid,
          isAdmin: visitor.isAdmin,
          isAnonymous: visitor.isAnonymous,
          requestId,
          idempotencyKey: clientIdempotencyKey,
          dayKey: reservedDayKey,
          inputTokens: result.modelMeta?.tokenUsage?.inputTokens,
          outputTokens: result.modelMeta?.tokenUsage?.outputTokens,
          totalTokens: result.modelMeta?.tokenUsage?.totalTokens,
        });
        reservedQuota = false;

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
              ...committedUsage,
              isGuest: visitor.isAnonymous,
              blocked: false,
            },
          },
        });
      } catch (err) {
        if (reservedQuota || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: reservedDayKey,
          }).catch(() => undefined);
          reservedQuota = false;
        }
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
      const visitor = await resolveVisitorIdentity(req, ip);
      const authenticated = visitor.authenticated;
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;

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

      if (!visitor.isAdmin) {
        const ipGuard = checkAndConsumePublicQuota(ip);
        if (!ipGuard.allowed) {
          if (ipGuard.retryAfterSec) {
            res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
          }
          res.status(429).json({
            success: false,
            message: 'Rate limit exceeded',
            error: ipGuard.reason || 'Too many requests from this network. Please wait a moment.',
            retryable: true,
            errorCode: 'RATE_LIMIT_429',
            ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
          });
          return;
        }
      }

      const quota = await reserveVisitorQuota({
        uid: visitor.uid,
        visitorType: visitor.visitorType,
        isAdmin: visitor.isAdmin,
        ip,
        requestId,
        idempotencyKey: clientIdempotencyKey,
      });
      if (!quota.allowed) {
        if (quota.retryAfterSec) {
          res.setHeader('Retry-After', String(quota.retryAfterSec));
        }
        res.status(quota.statusCode).json({
          success: false,
          message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
          error: quota.reason || 'Daily usage limit reached.',
          retryable: false,
          errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
          ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
        });
        return;
      }
      let streamReservationActive = !quota.alreadyCounted && !visitor.isAdmin;
      const streamDayKey = quota.dayKey;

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

              const committedUsage = await commitVisitorQuota({
                uid: visitor.uid,
                isAdmin: visitor.isAdmin,
                isAnonymous: visitor.isAnonymous,
                requestId,
                idempotencyKey: clientIdempotencyKey,
                dayKey: streamDayKey,
                inputTokens: ev.result.modelMeta?.tokenUsage?.inputTokens,
                outputTokens: ev.result.modelMeta?.tokenUsage?.outputTokens,
                totalTokens: ev.result.modelMeta?.tokenUsage?.totalTokens,
              });
              streamReservationActive = false;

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
                  ...committedUsage,
                  isGuest: visitor.isAnonymous,
                  blocked: false,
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
          if (streamReservationActive) {
            await releaseVisitorQuota({
              uid: visitor.uid,
              isAdmin: visitor.isAdmin,
              requestId,
              dayKey: streamDayKey,
            }).catch(() => undefined);
            streamReservationActive = false;
          }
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
        if (streamReservationActive || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: streamDayKey,
          }).catch(() => undefined);
          streamReservationActive = false;
        }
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
      const requestId = createRequestId();
      const visitor = await resolveVisitorIdentity(req, ip);
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;
      let reservedQuota = false;
      let reservedDayKey: string | undefined;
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
        if (!visitor.isAdmin) {
          const ipGuard = checkAndConsumePublicQuota(ip);
          if (!ipGuard.allowed) {
            if (ipGuard.retryAfterSec) res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
            res.status(429).json({
              success: false,
              message: 'Usage limit reached',
              error: ipGuard.reason || 'Rate limit exceeded.',
              retryable: true,
              errorCode: 'RATE_LIMIT_429',
              ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
            });
            return;
          }
        }
        const quota = await reserveVisitorQuota({
          uid: visitor.uid,
          visitorType: visitor.visitorType,
          isAdmin: visitor.isAdmin,
          ip,
          requestId,
          idempotencyKey: clientIdempotencyKey,
        });
        if (!quota.allowed) {
          if (quota.retryAfterSec) res.setHeader('Retry-After', String(quota.retryAfterSec));
          res.status(quota.statusCode).json({
            success: false,
            message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
            error: quota.reason || 'Daily usage limit reached.',
            retryable: false,
            errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }
        reservedQuota = !quota.alreadyCounted && !visitor.isAdmin;
        reservedDayKey = quota.dayKey;

        const languageHint = typeof req.body?.languageHint === 'string' ? req.body.languageHint : 'auto';
        const out = await withGeminiConcurrencySlot(() =>
          transcribeAudioWithGemini({
            audioBuffer: req.file!.buffer,
            mimeType: req.file!.mimetype,
            languageHint,
          })
        );
        const committedUsage = await commitVisitorQuota({
          uid: visitor.uid,
          isAdmin: visitor.isAdmin,
          isAnonymous: visitor.isAnonymous,
          requestId,
          idempotencyKey: clientIdempotencyKey,
          dayKey: reservedDayKey,
        });
        reservedQuota = false;
        res.json({
          success: true,
          message: 'Audio transcribed successfully',
          data: {
            ...out,
            usage: { ...committedUsage, isGuest: visitor.isAnonymous, blocked: false },
          },
        });
      } catch (err) {
        if (reservedQuota || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: reservedDayKey,
          }).catch(() => undefined);
          reservedQuota = false;
        }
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
    '/api/admin/me',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      res.json({
        success: true,
        message: 'Administrator verified',
        data: {
          uid: admin.uid,
          email: admin.email,
          isAdmin: true,
        },
      });
    })
  );

  app.get(
    '/api/admin/accounts',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const result = await listAdminAccounts();
      res.json({
        success: true,
        message: 'Authorized administrator accounts loaded',
        data: result,
      });
    })
  );

  app.post(
    '/api/admin/accounts',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const body = (req.body || {}) as {
        email?: unknown;
        displayName?: unknown;
        password?: unknown;
      };
      const email = typeof body.email === 'string' ? body.email : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName : undefined;
      const password = typeof body.password === 'string' ? body.password : undefined;
      try {
        const result = await provisionAdminAccount({
          email,
          displayName,
          password,
          actorUid: admin.uid,
          actorEmail: admin.email,
        });
        await recordAdminAuditLog({
          action: result.createdNewUser ? 'create_admin_account' : 'grant_admin_role',
          actorUid: admin.uid,
          actorEmail: admin.email,
          targetUid: result.uid,
          details: `${result.createdNewUser ? 'Created' : 'Authorized'} admin account ${result.email}`,
        });
        res.status(result.createdNewUser ? 201 : 200).json({
          success: true,
          message: result.createdNewUser
            ? `Administrator account created and authorized for ${result.email}`
            : `Administrator role assigned to ${result.email}`,
          data: result,
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          message: 'Unable to authorize administrator account',
          error: err instanceof Error ? err.message : 'Provisioning failed.',
          errorCode: 'ADMIN_PROVISION_FAILED',
        });
      }
    })
  );

  app.post(
    '/api/admin/accounts/sync-claims',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      try {
        const result = await syncAdminClaimsForUid({
          uid: admin.uid,
          email: admin.email,
        });
        await recordAdminAuditLog({
          action: 'sync_admin_claims',
          actorUid: admin.uid,
          actorEmail: admin.email,
          targetUid: admin.uid,
          details: `Synced admin custom claims (${result.syncedClaims}) and marker doc (${result.syncedDoc})`,
        });
        res.json({
          success: true,
          message: 'Administrator claims synchronized',
          data: result,
        });
      } catch (err) {
        res.status(500).json({
          success: false,
          message: 'Unable to synchronize claims',
          error: err instanceof Error ? err.message : 'Sync failed.',
          errorCode: 'ADMIN_CLAIM_SYNC_FAILED',
        });
      }
    })
  );

  app.delete(
    '/api/admin/accounts/:uid',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const targetUid = String(req.params.uid || '').trim();
      try {
        const result = await revokeAdminRole({
          targetUid,
          actorUid: admin.uid,
        });
        await recordAdminAuditLog({
          action: 'revoke_admin_role',
          actorUid: admin.uid,
          actorEmail: admin.email,
          targetUid: result.revokedUid,
          details: `Revoked administrator role for ${result.email || result.revokedUid}`,
        });
        res.json({
          success: true,
          message: 'Administrator access revoked',
          data: result,
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          message: 'Unable to revoke administrator role',
          error: err instanceof Error ? err.message : 'Revoke failed.',
          errorCode: 'ADMIN_REVOKE_FAILED',
        });
      }
    })
  );

  app.get(
    '/api/admin/dashboard',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const metrics = await getAdminDashboardMetrics();
      res.json({
        success: true,
        message: 'Admin dashboard metrics loaded',
        data: metrics,
      });
    })
  );

  app.get(
    '/api/admin/visitors',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;
      const limit = Number(req.query.limit) || 80;
      const items = await listAdminVisitors({ query, limit });
      res.json({
        success: true,
        message: 'Visitor usage records fetched',
        data: { items },
      });
    })
  );

  app.get(
    '/api/admin/visitors/:uid',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const detail = await getAdminVisitorDetail(String(req.params.uid || ''));
      if (!detail.visitor) {
        res.status(404).json({
          success: false,
          message: 'Visitor not found',
          error: 'No visitor record exists for that identifier.',
          errorCode: 'NOT_FOUND',
        });
        return;
      }
      res.json({
        success: true,
        message: 'Visitor history loaded',
        data: detail,
      });
    })
  );

  app.post(
    '/api/admin/visitors/:uid/reset',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const targetUid = String(req.params.uid || '').trim();
      const result = await resetVisitorQuotaAsAdmin({
        targetUid,
        actorUid: admin.uid,
        actorEmail: admin.email,
      });
      res.json({
        success: true,
        message: `Daily quota reset for visitor ${targetUid.slice(0, 16)}`,
        data: result,
      });
    })
  );

  app.post(
    '/api/admin/visitors/:uid/block',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const targetUid = String(req.params.uid || '').trim();
      const body = (req.body || {}) as {
        blocked?: boolean;
        durationHours?: number;
        reason?: string;
      };
      if (typeof body.blocked !== 'boolean') {
        res.status(400).json({
          success: false,
          message: 'Invalid request',
          error: 'Field "blocked" (boolean) is required.',
          errorCode: 'INVALID_REQUEST',
        });
        return;
      }
      const result = await setVisitorBlockedAsAdmin({
        targetUid,
        blocked: body.blocked,
        durationHours: body.durationHours,
        reason: body.reason,
        actorUid: admin.uid,
        actorEmail: admin.email,
      });
      res.json({
        success: true,
        message: body.blocked ? 'Visitor temporarily blocked' : 'Visitor unblocked',
        data: result,
      });
    })
  );

  app.get(
    '/api/admin/settings',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const settings = await getQuotaSettings(true);
      res.json({
        success: true,
        message: 'Quota settings loaded',
        data: { settings },
      });
    })
  );

  app.patch(
    '/api/admin/settings',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      try {
        const body = (req.body || {}) as {
          limitEnabled?: boolean;
          defaultDailyLimit?: number;
          resetTimezone?: string;
        };
        const settings = await updateQuotaSettings({
          limitEnabled: body.limitEnabled,
          defaultDailyLimit: body.defaultDailyLimit,
          resetTimezone: body.resetTimezone,
          actorUid: admin.uid,
          actorEmail: admin.email,
        });
        res.json({
          success: true,
          message: 'Quota settings updated',
          data: { settings },
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          message: 'Invalid quota settings',
          error: err instanceof Error ? err.message : 'Unable to save quota settings.',
          errorCode: 'INVALID_REQUEST',
        });
      }
    })
  );

  app.get(
    '/api/admin/audit-logs',
    asyncHandler(async (req, res) => {
      const admin = await requireVerifiedAdmin(req, res);
      if (!admin) return;
      const limit = Number(req.query.limit) || 60;
      const items = await listAdminAuditLogs(limit);
      res.json({
        success: true,
        message: 'Admin audit logs loaded',
        data: { items },
      });
    })
  );

  app.get(
    '/api/admin/suggestions',
    asyncHandler(async (req, res) => {
      const user = await requireVerifiedAdmin(req, res);
      if (!user) return;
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
      const user = await requireVerifiedAdmin(req, res);
      if (!user) return;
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
      await recordAdminAuditLog({
        action: 'review_suggestion',
        actorUid: user.uid,
        actorEmail: user.email,
        targetUid: updated.uid,
        details: `Suggestion ${id} marked as ${updated.status}`,
      });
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
      const requestId = createRequestId();
      const visitor = await resolveVisitorIdentity(req, ip);
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;
      let reservedQuota = false;
      let reservedDayKey: string | undefined;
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

        if (!visitor.isAdmin) {
          const ipGuard = checkAndConsumePublicQuota(ip);
          if (!ipGuard.allowed) {
            if (ipGuard.retryAfterSec) res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
            res.status(429).json({
              success: false,
              message: 'Usage limit reached',
              error: ipGuard.reason || 'Rate limit exceeded.',
              retryable: true,
              errorCode: 'RATE_LIMIT_429',
              ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
            });
            return;
          }
        }

        const quota = await reserveVisitorQuota({
          uid: visitor.uid,
          visitorType: visitor.visitorType,
          isAdmin: visitor.isAdmin,
          ip,
          requestId,
          idempotencyKey: clientIdempotencyKey,
        });
        if (!quota.allowed) {
          if (quota.retryAfterSec) res.setHeader('Retry-After', String(quota.retryAfterSec));
          res.status(quota.statusCode).json({
            success: false,
            message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
            error: quota.reason || 'Daily usage limit reached.',
            retryable: false,
            errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }
        reservedQuota = !quota.alreadyCounted && !visitor.isAdmin;
        reservedDayKey = quota.dayKey;

        const { translated, modelMeta } = await withGeminiConcurrencySlot(() =>
          translateTextWithMadhu({
            text: text.slice(0, 20000),
            targetLanguage: targetLanguage.slice(0, 40),
            tone,
          })
        );

        const committedUsage = await commitVisitorQuota({
          uid: visitor.uid,
          isAdmin: visitor.isAdmin,
          isAnonymous: visitor.isAnonymous,
          requestId,
          idempotencyKey: clientIdempotencyKey,
          dayKey: reservedDayKey,
          inputTokens: modelMeta?.tokenUsage?.inputTokens,
          outputTokens: modelMeta?.tokenUsage?.outputTokens,
          totalTokens: modelMeta?.tokenUsage?.totalTokens,
        });
        reservedQuota = false;

        res.json({
          success: true,
          message: 'Translation completed successfully',
          data: {
            translated,
            modelMeta,
            usage: { ...committedUsage, isGuest: visitor.isAnonymous, blocked: false },
          },
        });
      } catch (err) {
        if (reservedQuota || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: reservedDayKey,
          }).catch(() => undefined);
          reservedQuota = false;
        }
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.post(
    '/api/analyze-file',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const requestId = createRequestId();
      const visitor = await resolveVisitorIdentity(req, ip);
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;
      let reservedQuota = false;
      let reservedDayKey: string | undefined;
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

        if (!visitor.isAdmin) {
          const ipGuard = checkAndConsumePublicQuota(ip);
          if (!ipGuard.allowed) {
            if (ipGuard.retryAfterSec) res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
            res.status(429).json({
              success: false,
              message: 'Usage limit reached',
              error: ipGuard.reason || 'Rate limit exceeded.',
              retryable: true,
              errorCode: 'RATE_LIMIT_429',
              ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
            });
            return;
          }
        }

        const quota = await reserveVisitorQuota({
          uid: visitor.uid,
          visitorType: visitor.visitorType,
          isAdmin: visitor.isAdmin,
          ip,
          requestId,
          idempotencyKey: clientIdempotencyKey,
        });
        if (!quota.allowed) {
          if (quota.retryAfterSec) res.setHeader('Retry-After', String(quota.retryAfterSec));
          res.status(quota.statusCode).json({
            success: false,
            message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
            error: quota.reason || 'Daily usage limit reached.',
            retryable: false,
            errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }
        reservedQuota = !quota.alreadyCounted && !visitor.isAdmin;
        reservedDayKey = quota.dayKey;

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

        const committedUsage = await commitVisitorQuota({
          uid: visitor.uid,
          isAdmin: visitor.isAdmin,
          isAnonymous: visitor.isAnonymous,
          requestId,
          idempotencyKey: clientIdempotencyKey,
          dayKey: reservedDayKey,
          inputTokens: result.modelMeta?.tokenUsage?.inputTokens,
          outputTokens: result.modelMeta?.tokenUsage?.outputTokens,
          totalTokens: result.modelMeta?.tokenUsage?.totalTokens,
        });
        reservedQuota = false;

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
            usage: { ...committedUsage, isGuest: visitor.isAnonymous, blocked: false },
          },
        });
      } catch (err) {
        if (reservedQuota || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: reservedDayKey,
          }).catch(() => undefined);
          reservedQuota = false;
        }
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

  app.post(
    '/api/image',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const requestId = createRequestId();
      const visitor = await resolveVisitorIdentity(req, ip);
      const clientIdempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()
          ? req.headers['x-idempotency-key'].trim().slice(0, 80)
          : undefined;
      let reservedQuota = false;
      let reservedDayKey: string | undefined;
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

        if (!visitor.isAdmin) {
          const ipGuard = checkAndConsumePublicQuota(ip);
          if (!ipGuard.allowed) {
            if (ipGuard.retryAfterSec) res.setHeader('Retry-After', String(ipGuard.retryAfterSec));
            res.status(429).json({
              success: false,
              message: 'Usage limit reached',
              error: ipGuard.reason || 'Rate limit exceeded.',
              retryable: true,
              errorCode: 'RATE_LIMIT_429',
              ...(ipGuard.retryAfterSec ? { retryAfterSec: ipGuard.retryAfterSec } : {}),
            });
            return;
          }
        }

        const quota = await reserveVisitorQuota({
          uid: visitor.uid,
          visitorType: visitor.visitorType,
          isAdmin: visitor.isAdmin,
          ip,
          requestId,
          idempotencyKey: clientIdempotencyKey,
        });
        if (!quota.allowed) {
          if (quota.retryAfterSec) res.setHeader('Retry-After', String(quota.retryAfterSec));
          res.status(quota.statusCode).json({
            success: false,
            message: quota.errorCode === 'VISITOR_BLOCKED' ? 'Access suspended' : 'Usage limit reached',
            error: quota.reason || 'Daily usage limit reached.',
            retryable: false,
            errorCode: quota.errorCode || 'PUBLIC_QUOTA_EXCEEDED',
            ...(quota.retryAfterSec ? { retryAfterSec: quota.retryAfterSec } : {}),
          });
          return;
        }
        reservedQuota = !quota.alreadyCounted && !visitor.isAdmin;
        reservedDayKey = quota.dayKey;

        const imgResult = await withGeminiConcurrencySlot(() =>
          generateImageWithMadhu({
            prompt: prompt.trim().slice(0, 2000),
            aspectRatio,
          })
        );
        if (!imgResult.available) {
          if (reservedQuota || visitor.isAdmin) {
            await releaseVisitorQuota({
              uid: visitor.uid,
              isAdmin: visitor.isAdmin,
              requestId,
              dayKey: reservedDayKey,
            }).catch(() => undefined);
            reservedQuota = false;
          }
          const usageNow = await getVisitorUsageStatus({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            isAnonymous: visitor.isAnonymous,
          });
          res.json({
            success: true,
            message: imgResult.message,
            data: { ...imgResult, usage: { ...usageNow, isGuest: visitor.isAnonymous } },
          });
          return;
        }

        const committedUsage = await commitVisitorQuota({
          uid: visitor.uid,
          isAdmin: visitor.isAdmin,
          isAnonymous: visitor.isAnonymous,
          requestId,
          idempotencyKey: clientIdempotencyKey,
          dayKey: reservedDayKey,
        });
        reservedQuota = false;

        res.json({
          success: true,
          message: imgResult.message,
          data: {
            ...imgResult,
            usage: { ...committedUsage, isGuest: visitor.isAnonymous, blocked: false },
          },
        });
      } catch (err) {
        if (reservedQuota || visitor.isAdmin) {
          await releaseVisitorQuota({
            uid: visitor.uid,
            isAdmin: visitor.isAdmin,
            requestId,
            dayKey: reservedDayKey,
          }).catch(() => undefined);
          reservedQuota = false;
        }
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
