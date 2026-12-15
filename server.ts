import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import { verifyFirebaseBearer, requireAdmin, type RequestWithAuth } from './server/authMiddleware.ts';
import { classifyPrompt } from './server/classifier.ts';
import {
  checkAndConsumeQuota,
  checkDuplicateRequest,
  getAdminMetrics,
  getUsageSummary,
  recordFileProcessed,
  recordServerError,
  updateServerRateConfig,
} from './server/rateLimiter.ts';
import { parseUploadedBuffer, type ParsedAttachment } from './server/fileParser.ts';
import {
  generateImageWithMadhu,
  generateMadhuResponse,
  translateTextWithMadhu,
  type ChatTurn,
} from './server/gemini.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB per file
    files: 3,
  },
});

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'madhu-assistant',
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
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
  res.json(summary);
});

app.post(
  '/api/chat',
  verifyFirebaseBearer,
  upload.array('files', 3),
  async (req: RequestWithAuth, res) => {
    const ip = getClientIp(req);
    try {
      const body = req.body as Record<string, unknown>;
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      const requestedMode = typeof body.mode === 'string' ? body.mode : 'auto';
      const preferredLanguage = typeof body.preferredLanguage === 'string' ? body.preferredLanguage : 'Auto';
      const actionType =
        body.actionType === 'continue' || body.actionType === 'regenerate' ? body.actionType : 'normal';
      const customDailyLimit = Number(body.dailyLimit);

      if (!prompt && (!req.files || (req.files as Express.Multer.File[]).length === 0)) {
        res.status(400).json({ error: 'Please enter a message or attach a file.' });
        return;
      }
      if (prompt.length > 24000) {
        res.status(400).json({ error: 'Prompt exceeds maximum allowed length (24,000 characters).' });
        return;
      }

      const identity = req.authUser?.uid || ip;
      if (actionType === 'normal' && checkDuplicateRequest(identity, `${requestedMode}:${prompt.slice(0, 200)}`)) {
        res.status(429).json({ error: 'Duplicate request detected. Please wait a moment.' });
        return;
      }

      const quota = checkAndConsumeQuota({
        ip,
        uid: req.authUser?.uid,
        customDailyLimit: Number.isFinite(customDailyLimit) && customDailyLimit > 0 ? customDailyLimit : undefined,
      });
      if (!quota.allowed) {
        res.status(429).json({ error: quota.reason, usage: quota });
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
                  t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string'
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
      });
    } catch (err) {
      recordServerError();
      const message = err instanceof Error ? err.message : 'Unable to process request.';
      const status =
        message.includes('RESOURCE_EXHAUSTED') || message.includes('429')
          ? 429
          : message.includes('Unsupported file') || message.includes('exceeds')
            ? 400
            : 500;
      res.status(status).json({ error: message });
    }
  }
);

app.post('/api/translate', verifyFirebaseBearer, async (req: RequestWithAuth, res) => {
  const ip = getClientIp(req);
  try {
    const { text, targetLanguage, tone } = req.body as {
      text?: string;
      targetLanguage?: string;
      tone?: 'formal' | 'conversational' | 'professional';
    };

    if (!text || typeof text !== 'string' || !targetLanguage || typeof targetLanguage !== 'string') {
      res.status(400).json({ error: 'Both text and targetLanguage are required.' });
      return;
    }

    const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
    if (!quota.allowed) {
      res.status(429).json({ error: quota.reason });
      return;
    }

    const translated = await translateTextWithMadhu({
      text: text.slice(0, 20000),
      targetLanguage: targetLanguage.slice(0, 40),
      tone,
    });

    res.json({ translated, usage: quota });
  } catch (err) {
    recordServerError();
    res.status(500).json({ error: err instanceof Error ? err.message : 'Translation failed.' });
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
        res.status(400).json({ error: 'No file uploaded.' });
        return;
      }

      const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
      if (!quota.allowed) {
        res.status(429).json({ error: quota.reason });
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
        file: {
          filename: parsed.filename,
          extension: parsed.extension,
          sizeBytes: parsed.sizeBytes,
          summaryInfo: parsed.summaryInfo,
          extractedPreview: parsed.extractedText?.slice(0, 2000) ?? '',
        },
        analysis: result.replyMarkdown,
        usage: quota,
      });
    } catch (err) {
      recordServerError();
      const message = err instanceof Error ? err.message : 'File analysis failed.';
      res.status(message.includes('Unsupported') || message.includes('exceeds') ? 400 : 500).json({
        error: message,
      });
    }
  }
);

app.post('/api/image', verifyFirebaseBearer, async (req: RequestWithAuth, res) => {
  const ip = getClientIp(req);
  try {
    const { prompt, aspectRatio } = req.body as { prompt?: string; aspectRatio?: string };
    if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
      res.status(400).json({ error: 'Please describe the image you want to create.' });
      return;
    }

    const quota = checkAndConsumeQuota({ ip, uid: req.authUser?.uid });
    if (!quota.allowed) {
      res.status(429).json({ error: quota.reason });
      return;
    }

    const imgResult = await generateImageWithMadhu({
      prompt: prompt.trim().slice(0, 2000),
      aspectRatio,
    });
    res.json({ ...imgResult, usage: quota });
  } catch (err) {
    recordServerError();
    res.status(500).json({ error: err instanceof Error ? err.message : 'Image generation failed.' });
  }
});

app.get('/api/admin/metrics', verifyFirebaseBearer, requireAdmin, (_req, res) => {
  res.json(getAdminMetrics());
});

app.post('/api/admin/config', verifyFirebaseBearer, requireAdmin, (req, res) => {
  const { userDailyLimit, guestHourlyLimit, burstPerMinute } = req.body as {
    userDailyLimit?: number;
    guestHourlyLimit?: number;
    burstPerMinute?: number;
  };
  updateServerRateConfig({
    userDailyLimit,
    guestHourlyLimit,
    burstPerMinute,
  });
  res.json({ ok: true, metrics: getAdminMetrics() });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Madhu server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
