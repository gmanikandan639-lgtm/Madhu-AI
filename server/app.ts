import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { verifyFirebaseBearer, requireAdmin, type RequestWithAuth } from './authMiddleware.ts';
import { classifyPrompt } from './classifier.ts';
import {
  checkAndConsumeQuota,
  checkDuplicateRequest,
  getAdminMetrics,
  getUsageSummary,
  recordFileProcessed,
  recordServerError,
  updateServerRateConfig,
} from './rateLimiter.ts';
import { parseUploadedBuffer, type ParsedAttachment } from './fileParser.ts';
import {
  generateImageWithMadhu,
  generateMadhuResponse,
  translateTextWithMadhu,
  type ChatTurn,
} from './gemini.ts';

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

function formatGeminiErrorMessage(err: unknown): { status: number; message: string; error: string } {
  const rawMessage = err instanceof Error ? err.message : 'Unable to process your request.';
  let cleanMessage = rawMessage;

  if (rawMessage.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        cleanMessage = parsed.error.message;
      }
    } catch {
      // Keep original string if not valid JSON
    }
  }

  if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('GEMINI_API_KEY is not configured')) {
    return {
      status: 500,
      message: 'AI service configuration error',
      error: 'Gemini API key is missing or invalid on the server. Please configure GEMINI_API_KEY in environment secrets.',
    };
  }
  if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
    return {
      status: 429,
      message: 'AI rate limit reached',
      error: 'The AI provider rate limit was temporarily reached. Please wait a few seconds and try again.',
    };
  }
  if (
    rawMessage.includes('503') ||
    rawMessage.includes('UNAVAILABLE') ||
    rawMessage.toLowerCase().includes('high demand')
  ) {
    return {
      status: 503,
      message: 'AI service temporarily busy',
      error: 'The AI model is experiencing temporary high demand. Please try again in a few seconds.',
    };
  }
  if (
    rawMessage.includes('HeadersTimeoutError') ||
    rawMessage.includes('UND_ERR_HEADERS_TIMEOUT') ||
    rawMessage.includes('ETIMEDOUT') ||
    rawMessage.toLowerCase().includes('timed out')
  ) {
    return {
      status: 504,
      message: 'AI request timed out',
      error: 'The AI provider took too long to respond. Please try again.',
    };
  }
  if (rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')) {
    return {
      status: 403,
      message: 'AI permission denied',
      error: 'The configured API key does not have permission for this model or request.',
    };
  }
  if (rawMessage.includes('Unsupported file') || rawMessage.includes('exceeds') || rawMessage.includes('Invalid PDF')) {
    return {
      status: 400,
      message: 'Invalid file upload',
      error: cleanMessage,
    };
  }
  return {
    status: 500,
    message: 'Unable to process your request',
    error: cleanMessage,
  };
}

export function createApiApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 10 * 1024 * 1024, // 10 MB per file
      files: 3,
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      success: true,
      message: 'Service healthy',
      data: {
        ok: true,
        service: 'madhu-assistant',
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      },
    });
  });

  app.get('/api/usage', verifyFirebaseBearer, (req: RequestWithAuth, res) => {
    const ip = getClientIp(req);
    const customLimit = Number(req.query.dailyLimit);
    const summary = getUsageSummary(
      ip,
      req.authUser?.uid,
      Number.isFinite(customLimit) && customLimit > 0 ? customLimit : undefined
    );
    res.json({
      success: true,
      message: 'Usage fetched successfully',
      data: summary,
    });
  });

  app.post(
    '/api/chat',
    verifyFirebaseBearer,
    upload.array('files', 3),
    async (req: RequestWithAuth, res) => {
      const ip = getClientIp(req);
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const requestedMode = typeof body.mode === 'string' ? body.mode : 'auto';
        const preferredLanguage = typeof body.preferredLanguage === 'string' ? body.preferredLanguage : 'Auto';
        const actionType =
          body.actionType === 'continue' || body.actionType === 'regenerate' ? body.actionType : 'normal';
        const customDailyLimit = Number(body.dailyLimit);

        if (!prompt && (!req.files || (req.files as Express.Multer.File[]).length === 0)) {
          res.status(400).json({
            success: false,
            message: 'Missing prompt or attachment',
            error: 'Please enter a message or attach a file.',
          });
          return;
        }
        if (prompt.length > 24000) {
          res.status(400).json({
            success: false,
            message: 'Prompt too long',
            error: 'Prompt exceeds maximum allowed length (24,000 characters).',
          });
          return;
        }

        const identity = req.authUser?.uid || ip;
        if (actionType === 'normal' && checkDuplicateRequest(identity, `${requestedMode}:${prompt.slice(0, 200)}`)) {
          res.status(429).json({
            success: false,
            message: 'Duplicate request blocked',
            error: 'Duplicate request detected. Please wait a moment.',
          });
          return;
        }

        const quota = checkAndConsumeQuota({
          ip,
          uid: req.authUser?.uid,
          customDailyLimit: Number.isFinite(customDailyLimit) && customDailyLimit > 0 ? customDailyLimit : undefined,
        });
        if (!quota.allowed) {
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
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
          recordFileProcessed();
        }

        const classification = classifyPrompt(
          prompt || 'Analyze the attached file thoroughly.',
          parsedAttachments.length > 0,
          parsedAttachments[0]?.extension,
          requestedMode
        );

        const result = await generateMadhuResponse({
          prompt: prompt || 'Please analyze the attached file and summarize key insights.',
          history,
          attachments: parsedAttachments,
          classification,
          preferredLanguage,
          actionType,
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
              isGuest: !req.authUser?.uid,
              unlimited: quota.unlimited,
            },
          },
        });
      } catch (err) {
        recordServerError();
        const formatted = formatGeminiErrorMessage(err);
        res.status(formatted.status).json({
          success: false,
          message: formatted.message,
          error: formatted.error,
        });
      }
    }
  );

  app.post('/api/translate', verifyFirebaseBearer, async (req: RequestWithAuth, res) => {
    const ip = getClientIp(req);
    try {
      const { text, targetLanguage, tone } = (req.body || {}) as {
        text?: string;
        targetLanguage?: string;
        tone?: 'formal' | 'conversational' | 'professional';
      };

      if (!text || typeof text !== 'string' || !targetLanguage || typeof targetLanguage !== 'string') {
        res.status(400).json({
          success: false,
          message: 'Invalid translation request',
          error: 'Both text and targetLanguage are required.',
        });
        return;
      }

      const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
      if (!quota.allowed) {
        res.status(429).json({
          success: false,
          message: 'Usage limit reached',
          error: quota.reason || 'Rate limit exceeded.',
        });
        return;
      }

      const translated = await translateTextWithMadhu({
        text: text.slice(0, 20000),
        targetLanguage: targetLanguage.slice(0, 40),
        tone,
      });

      res.json({
        success: true,
        message: 'Translation completed successfully',
        data: { translated, usage: quota },
      });
    } catch (err) {
      recordServerError();
      const formatted = formatGeminiErrorMessage(err);
      res.status(formatted.status).json({
        success: false,
        message: formatted.message,
        error: formatted.error,
      });
    }
  });

  app.post(
    '/api/analyze-file',
    verifyFirebaseBearer,
    upload.single('file'),
    async (req: RequestWithAuth, res) => {
      const ip = getClientIp(req);
      try {
        if (!req.file) {
          res.status(400).json({
            success: false,
            message: 'Missing file',
            error: 'No file uploaded.',
          });
          return;
        }

        const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
        if (!quota.allowed) {
          res.status(429).json({
            success: false,
            message: 'Usage limit reached',
            error: quota.reason || 'Rate limit exceeded.',
          });
          return;
        }

        const parsed = await parseUploadedBuffer(
          req.file.buffer,
          req.file.originalname,
          req.file.mimetype
        );
        recordFileProcessed();

        const prompt =
          typeof req.body?.prompt === 'string' && req.body.prompt.trim().length > 0
            ? req.body.prompt.trim()
            : 'Analyze this file completely. Provide a clear executive summary, key metrics or tables if applicable, and actionable takeaways.';

        const classification = classifyPrompt(prompt, true, parsed.extension, 'file_analyzer');
        const result = await generateMadhuResponse({
          prompt,
          history: [],
          attachments: [parsed],
          classification,
        });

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
            usage: quota,
          },
        });
      } catch (err) {
        recordServerError();
        const formatted = formatGeminiErrorMessage(err);
        res.status(formatted.status).json({
          success: false,
          message: formatted.message,
          error: formatted.error,
        });
      }
    }
  );

  app.post('/api/image', verifyFirebaseBearer, async (req: RequestWithAuth, res) => {
    const ip = getClientIp(req);
    try {
      const { prompt, aspectRatio } = (req.body || {}) as { prompt?: string; aspectRatio?: string };
      if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
        res.status(400).json({
          success: false,
          message: 'Invalid image prompt',
          error: 'Please describe the image you want to create.',
        });
        return;
      }

      const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
      if (!quota.allowed) {
        res.status(429).json({
          success: false,
          message: 'Usage limit reached',
          error: quota.reason || 'Rate limit exceeded.',
        });
        return;
      }

      const imgResult = await generateImageWithMadhu({
        prompt: prompt.trim().slice(0, 2000),
        aspectRatio,
      });
      res.json({
        success: true,
        message: imgResult.message,
        data: { ...imgResult, usage: quota },
      });
    } catch (err) {
      recordServerError();
      const formatted = formatGeminiErrorMessage(err);
      res.status(formatted.status).json({
        success: false,
        message: formatted.message,
        error: formatted.error,
      });
    }
  });

  app.get('/api/admin/metrics', verifyFirebaseBearer, requireAdmin, (_req, res) => {
    res.json({
      success: true,
      message: 'Admin metrics fetched successfully',
      data: getAdminMetrics(),
    });
  });

  app.post('/api/admin/config', verifyFirebaseBearer, requireAdmin, (req, res) => {
    const { userDailyLimit, guestHourlyLimit, burstPerMinute } = (req.body || {}) as {
      userDailyLimit?: number;
      guestHourlyLimit?: number;
      burstPerMinute?: number;
    };
    updateServerRateConfig({
      userDailyLimit,
      guestHourlyLimit,
      burstPerMinute,
    });
    res.json({
      success: true,
      message: 'Configuration updated successfully',
      data: { ok: true, metrics: getAdminMetrics() },
    });
  });

  // Catch-all for unknown /api routes or invalid HTTP methods (never return HTML!)
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      success: false,
      message: 'API endpoint not found',
      error: `No API handler matches ${req.method} ${req.originalUrl}`,
    });
  });

  // Express JSON error middleware (handles MulterError, JSON SyntaxError, etc.)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    recordServerError();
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
      });
      return;
    }

    if (err instanceof SyntaxError) {
      res.status(400).json({
        success: false,
        message: 'Invalid JSON request body',
        error: 'Malformed JSON payload sent to API.',
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'Unexpected server error';
    res.status(500).json({
      success: false,
      message: 'Unable to process your request',
      error: message,
    });
  });

  return app;
}
