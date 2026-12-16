import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { getFirebaseProjectInfo } from './firebaseAdmin.ts';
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
  getConfiguredGeminiModels,
  translateTextWithMadhu,
  type ChatTurn,
} from './gemini.ts';
import { fetchLiveCricketData, isCricketApiConfigured } from './services/cricketService.ts';

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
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

  app.get('/api/health', (_req, res) => {
    const firebaseInfo = getFirebaseProjectInfo();
    const models = getConfiguredGeminiModels();
    res.json({
      success: true,
      message: 'Service healthy',
      data: {
        ok: true,
        service: 'madhu-assistant',
        accessMode: 'public',
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        models,
        concurrency: getConcurrencyStats(),
        liveCapabilities: {
          googleSearchGrounding: Boolean(process.env.GEMINI_API_KEY),
          liveWeather: 'open-meteo',
          liveCurrency: 'exchange-rate-api+frankfurter',
          liveCricketApiConfigured: isCricketApiConfigured(),
        },
        firebaseProjectId: firebaseInfo.projectId,
        maxFileSizeMb: 10,
      },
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
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const requestedMode = typeof body.mode === 'string' ? body.mode : 'auto';
        const preferredLanguage = typeof body.preferredLanguage === 'string' ? body.preferredLanguage : 'Auto';
        const actionType =
          body.actionType === 'continue' || body.actionType === 'regenerate' ? body.actionType : 'normal';

        if (!prompt && (!req.files || (req.files as Express.Multer.File[]).length === 0)) {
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

        if (actionType === 'normal' && checkDuplicateRequest(ip, `${requestedMode}:${prompt.slice(0, 200)}`)) {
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
          requestedMode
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
        sendFormattedError(res, formatGeminiErrorMessage(err));
      }
    })
  );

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
