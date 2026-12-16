import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { requireAdminAuth, type RequestWithAdminAuth } from './authMiddleware.ts';
import { adminStore } from './adminStore.ts';
import {
  deleteAdminChatFirestore,
  deleteAdminDocumentFirestore,
  getAdminPassphraseHashFromFirestore,
  getAdminSdkDiagnostics,
  getSettingsFromFirestoreAdmin,
  listAdminChatMessagesFirestore,
  listAdminChatsFirestore,
  listAdminDocumentsFirestore,
  saveAdminChatMessageFirestore,
  saveAdminDocumentFirestore,
  saveAdminPasscodeHashToFirestore,
  saveSettingsToFirestoreAdmin,
  updateAdminMessageFeedbackFirestore,
  upsertAdminChatFirestore,
  type WorkspaceChatRecord,
  type WorkspaceFileRecord,
  type WorkspaceMessageRecord,
} from './firebaseAdmin.ts';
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

function asyncHandler(
  fn: (req: RequestWithAdminAuth, res: Response, next: NextFunction) => Promise<void> | void
) {
  return (req: RequestWithAdminAuth, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isSafeId(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_\-]{1,128}$/.test(val);
}

export function createApiApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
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

  const adminLoginFailures = new Map<string, { count: number; resetAt: number }>();

  app.get(
    '/api/health',
    asyncHandler(async (_req, res) => {
      const firebaseDiag = getAdminSdkDiagnostics();
      const remoteHash = await getAdminPassphraseHashFromFirestore();
      const authStatus = adminStore.getAuthStatus(remoteHash);
      const remoteSettings = await getSettingsFromFirestoreAdmin();
      const settings = adminStore.hydrateSettings(remoteSettings);

      res.json({
        success: true,
        message: 'Service healthy',
        data: {
          ok: true,
          service: 'madhu-assistant',
          accessMode: 'admin-only',
          geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
          firebaseProjectId: firebaseDiag.projectId,
          firebaseDatabaseId: firebaseDiag.databaseId,
          adminSdkConfigured: firebaseDiag.adminSdkConfigured,
          adminAuthStatus: authStatus,
          maintenanceMode: settings.maintenanceMode,
          ...(firebaseDiag.initError ? { adminSdkError: firebaseDiag.initError } : {}),
          ...(firebaseDiag.databaseWarning ? { databaseWarning: firebaseDiag.databaseWarning } : {}),
        },
      });
    })
  );

  app.post(
    '/api/admin/login',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const now = Date.now();
      const attempt = adminLoginFailures.get(ip);
      if (attempt && now < attempt.resetAt && attempt.count >= 5) {
        res.status(429).json({
          success: false,
          message: 'Too many login attempts',
          error: 'Too many failed administrator sign-in attempts. Please wait 15 minutes and try again.',
        });
        return;
      }

      const { passcode } = (req.body || {}) as { passcode?: string };
      if (!passcode || typeof passcode !== 'string') {
        res.status(400).json({
          success: false,
          message: 'Access key required',
          error: 'Please enter the administrator access key.',
        });
        return;
      }

      const remoteHash = adminStore.isEnvKeyConfigured()
        ? null
        : await getAdminPassphraseHashFromFirestore();
      const check = adminStore.verifyAdminPasscode(passcode, remoteHash);
      if (!check.ok) {
        const nextCount = attempt && now < attempt.resetAt ? attempt.count + 1 : 1;
        adminLoginFailures.set(ip, { count: nextCount, resetAt: now + 15 * 60 * 1000 });
        res.status(check.status || 403).json({
          success: false,
          message: 'Access denied',
          error: check.error || 'Invalid administrator access key.',
        });
        return;
      }

      adminLoginFailures.delete(ip);
      const remoteSettings = await getSettingsFromFirestoreAdmin();
      const settings = adminStore.hydrateSettings(remoteSettings);
      const { token, expiresAt } = adminStore.issueAdminToken();
      const usage = getUsageSummary(ip, 'admin');
      const firebaseDiag = getAdminSdkDiagnostics();

      res.json({
        success: true,
        message: 'Administrator access verified',
        data: {
          token,
          expiresAt,
          role: 'admin',
          settings,
          usage,
          adminSdkConfigured: firebaseDiag.adminSdkConfigured,
        },
      });
    })
  );

  app.post(
    '/api/admin/setup-passcode',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const { passcode } = (req.body || {}) as { passcode?: string };
      if (!passcode || typeof passcode !== 'string') {
        res.status(400).json({
          success: false,
          message: 'Passcode required',
          error: 'Please choose an administrator passcode (minimum 8 characters).',
        });
        return;
      }

      const remoteHash = await getAdminPassphraseHashFromFirestore();
      const claim = adminStore.claimInitialPasscode(passcode, remoteHash);
      if (!claim.ok || !claim.hash) {
        res.status(claim.status || 403).json({
          success: false,
          message: 'Setup rejected',
          error: claim.error || 'Unable to configure administrator passcode.',
        });
        return;
      }

      const persisted = await saveAdminPasscodeHashToFirestore(claim.hash);
      if (persisted && !persisted.ok) {
        adminStore.rollbackPasscodeClaim();
        res.status(403).json({
          success: false,
          message: 'Setup rejected',
          error: persisted.error || 'Initial administrator passcode is already locked.',
        });
        return;
      }

      const remoteSettings = await getSettingsFromFirestoreAdmin();
      const settings = adminStore.hydrateSettings(remoteSettings);
      const { token, expiresAt } = adminStore.issueAdminToken();
      const usage = getUsageSummary(ip, 'admin');
      const firebaseDiag = getAdminSdkDiagnostics();

      res.json({
        success: true,
        message: 'Initial administrator passcode saved',
        data: {
          token,
          expiresAt,
          role: 'admin',
          settings,
          usage,
          adminSdkConfigured: firebaseDiag.adminSdkConfigured,
        },
      });
    })
  );

  app.get(
    '/api/admin/session',
    requireAdminAuth,
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
      const ip = getClientIp(req);
      const remoteSettings = await getSettingsFromFirestoreAdmin();
      const settings = adminStore.hydrateSettings(remoteSettings);
      const firebaseDiag = getAdminSdkDiagnostics();
      res.json({
        success: true,
        message: 'Administrator session active',
        data: {
          role: 'admin',
          settings,
          usage: getUsageSummary(ip, 'admin'),
          adminSdkConfigured: firebaseDiag.adminSdkConfigured,
        },
      });
    })
  );

  app.get('/api/usage', requireAdminAuth, (req: RequestWithAdminAuth, res) => {
    const ip = getClientIp(req);
    const summary = getUsageSummary(ip, 'admin');
    res.json({
      success: true,
      message: 'Usage fetched successfully',
      data: summary,
    });
  });

  app.post(
    '/api/chat',
    requireAdminAuth,
    upload.array('files', 3),
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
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

        if (actionType === 'normal' && checkDuplicateRequest('admin', `${requestedMode}:${prompt.slice(0, 200)}`)) {
          res.status(429).json({
            success: false,
            message: 'Duplicate request blocked',
            error: 'Duplicate request detected. Please wait a moment.',
          });
          return;
        }

        const quota = checkAndConsumeQuota({
          ip,
          uid: 'admin',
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
              isGuest: false,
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
    })
  );

  app.post(
    '/api/translate',
    requireAdminAuth,
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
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

        const quota = checkAndConsumeQuota({ ip, uid: 'admin' });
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
    })
  );

  app.post(
    '/api/analyze-file',
    requireAdminAuth,
    upload.single('file'),
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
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

        const quota = checkAndConsumeQuota({ ip, uid: 'admin' });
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
    })
  );

  app.post(
    '/api/image',
    requireAdminAuth,
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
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

        const quota = checkAndConsumeQuota({ ip, uid: 'admin' });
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
    })
  );

  // Admin Workspace Persistence Routes (backed by Firestore Admin SDK when configured)
  app.get(
    '/api/workspace/chats',
    requireAdminAuth,
    asyncHandler(async (_req, res) => {
      const chats = await listAdminChatsFirestore();
      res.json({
        success: true,
        message: 'Chats fetched',
        data: { chats: chats || [], remoteSynced: chats !== null },
      });
    })
  );

  app.post(
    '/api/workspace/chats',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const chat = (req.body || {}) as Partial<WorkspaceChatRecord>;
      if (!isSafeId(chat.id)) {
        res.status(400).json({ success: false, message: 'Invalid chat ID', error: 'Invalid chat ID.' });
        return;
      }
      const normalized: WorkspaceChatRecord = {
        id: chat.id,
        title: typeof chat.title === 'string' && chat.title.trim() ? chat.title.trim().slice(0, 160) : 'New Chat',
        category: typeof chat.category === 'string' ? chat.category.slice(0, 40) : 'general',
        isSaved: Boolean(chat.isSaved),
        messageCount: Number(chat.messageCount || 0),
        createdAtMs: Number(chat.createdAtMs || Date.now()),
        updatedAtMs: Number(chat.updatedAtMs || Date.now()),
      };
      const synced = await upsertAdminChatFirestore(normalized);
      res.json({ success: true, message: 'Chat saved', data: { chat: normalized, remoteSynced: synced } });
    })
  );

  app.delete(
    '/api/workspace/chats/:chatId',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { chatId } = req.params;
      if (!isSafeId(chatId)) {
        res.status(400).json({ success: false, message: 'Invalid chat ID', error: 'Invalid chat ID.' });
        return;
      }
      const synced = await deleteAdminChatFirestore(chatId);
      res.json({ success: true, message: 'Chat deleted', data: { deleted: true, remoteSynced: synced } });
    })
  );

  app.get(
    '/api/workspace/chats/:chatId/messages',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { chatId } = req.params;
      if (!isSafeId(chatId)) {
        res.status(400).json({ success: false, message: 'Invalid chat ID', error: 'Invalid chat ID.' });
        return;
      }
      const messages = await listAdminChatMessagesFirestore(chatId);
      res.json({
        success: true,
        message: 'Messages fetched',
        data: { messages: messages || [], remoteSynced: messages !== null },
      });
    })
  );

  app.post(
    '/api/workspace/chats/:chatId/messages',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { chatId } = req.params;
      const msg = (req.body || {}) as Partial<WorkspaceMessageRecord>;
      if (!isSafeId(chatId) || !isSafeId(msg.id)) {
        res.status(400).json({ success: false, message: 'Invalid message ID', error: 'Invalid chat or message ID.' });
        return;
      }
      const normalized: WorkspaceMessageRecord = {
        id: msg.id,
        chatId,
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: typeof msg.content === 'string' ? msg.content.slice(0, 60000) : '',
        taskType: typeof msg.taskType === 'string' ? msg.taskType.slice(0, 40) : 'general',
        taskLabel: typeof msg.taskLabel === 'string' ? msg.taskLabel.slice(0, 80) : 'General Intelligence',
        feedback: msg.feedback === 'up' || msg.feedback === 'down' ? msg.feedback : 'none',
        artifactType: msg.artifactType || 'none',
        artifactName: typeof msg.artifactName === 'string' ? msg.artifactName.slice(0, 160) : undefined,
        artifactData: typeof msg.artifactData === 'string' ? msg.artifactData : undefined,
        createdAtMs: Number(msg.createdAtMs || Date.now()),
      };
      const synced = await saveAdminChatMessageFirestore(normalized);
      res.json({ success: true, message: 'Message saved', data: { message: normalized, remoteSynced: synced } });
    })
  );

  app.post(
    '/api/workspace/chats/:chatId/messages/:messageId/feedback',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { chatId, messageId } = req.params;
      const { rating } = (req.body || {}) as { rating?: string };
      if (!isSafeId(chatId) || !isSafeId(messageId) || (rating !== 'up' && rating !== 'down')) {
        res.status(400).json({ success: false, message: 'Invalid feedback payload', error: 'Invalid feedback rating.' });
        return;
      }
      const synced = await updateAdminMessageFeedbackFirestore(chatId, messageId, rating);
      res.json({ success: true, message: 'Feedback saved', data: { updated: true, remoteSynced: synced } });
    })
  );

  app.get(
    '/api/workspace/documents',
    requireAdminAuth,
    asyncHandler(async (_req, res) => {
      const files = await listAdminDocumentsFirestore();
      res.json({
        success: true,
        message: 'Documents fetched',
        data: { files: files || [], remoteSynced: files !== null },
      });
    })
  );

  app.post(
    '/api/workspace/documents',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const file = (req.body || {}) as Partial<WorkspaceFileRecord>;
      if (!isSafeId(file.id) || typeof file.name !== 'string' || !file.name.trim()) {
        res.status(400).json({ success: false, message: 'Invalid document', error: 'Invalid document record.' });
        return;
      }
      const normalized: WorkspaceFileRecord = {
        id: file.id,
        name: file.name.trim().slice(0, 160),
        fileType: file.fileType || 'txt',
        source: file.source || 'generated',
        summary: typeof file.summary === 'string' ? file.summary.slice(0, 2000) : '',
        sizeBytes: Number(file.sizeBytes || 0),
        payloadJson: typeof file.payloadJson === 'string' ? file.payloadJson : undefined,
        createdAtMs: Number(file.createdAtMs || Date.now()),
      };
      const synced = await saveAdminDocumentFirestore(normalized);
      res.json({ success: true, message: 'Document saved', data: { file: normalized, remoteSynced: synced } });
    })
  );

  app.delete(
    '/api/workspace/documents/:fileId',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { fileId } = req.params;
      if (!isSafeId(fileId)) {
        res.status(400).json({ success: false, message: 'Invalid document ID', error: 'Invalid document ID.' });
        return;
      }
      const synced = await deleteAdminDocumentFirestore(fileId);
      res.json({ success: true, message: 'Document deleted', data: { deleted: true, remoteSynced: synced } });
    })
  );

  app.get(
    '/api/admin/metrics',
    requireAdminAuth,
    asyncHandler(async (_req, res) => {
      const firebaseDiag = getAdminSdkDiagnostics();
      const remoteSettings = await getSettingsFromFirestoreAdmin();
      const settings = adminStore.hydrateSettings(remoteSettings);
      res.json({
        success: true,
        message: 'Admin metrics fetched successfully',
        data: {
          ...getAdminMetrics(),
          settings,
          adminSdkConfigured: firebaseDiag.adminSdkConfigured,
          firebaseProjectId: firebaseDiag.projectId,
          firebaseDatabaseId: firebaseDiag.databaseId,
        },
      });
    })
  );

  app.post(
    '/api/admin/config',
    requireAdminAuth,
    asyncHandler(async (req: RequestWithAdminAuth, res) => {
      const {
        userDailyLimit,
        guestHourlyLimit,
        burstPerMinute,
        maxFileSizeMb,
        allowImageGen,
        maintenanceMode,
      } = (req.body || {}) as {
        userDailyLimit?: number;
        guestHourlyLimit?: number;
        burstPerMinute?: number;
        maxFileSizeMb?: number;
        allowImageGen?: boolean;
        maintenanceMode?: boolean;
      };
      updateServerRateConfig({
        userDailyLimit,
        guestHourlyLimit,
        burstPerMinute,
      });
      const updatedSettings = adminStore.updateSettings({
        dailyFreeLimit: userDailyLimit,
        maxFileSizeMb,
        allowImageGen,
        maintenanceMode,
      });
      await saveSettingsToFirestoreAdmin(updatedSettings);
      res.json({
        success: true,
        message: 'Configuration updated successfully',
        data: { ok: true, metrics: getAdminMetrics(), settings: updatedSettings },
      });
    })
  );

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
