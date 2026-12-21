import {
  GoogleGenAI,
  Type,
  ThinkingLevel,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import type { MadhuTaskType, TaskClassification } from './classifier.ts';
import type { ParsedAttachment } from './fileParser.ts';
import { fetchLiveCricketData, type LiveCricketCard } from './services/cricketService.ts';
import {
  fetchLiveWeatherData,
  WeatherProviderError,
  type LiveWeatherCard,
} from './services/weatherService.ts';
import {
  fetchLiveCurrencyConversion,
  parseCurrencyQuery,
  type LiveCurrencyCard,
} from './services/financeService.ts';
import {
  runGoogleSearchGroundedQuery,
  WebSearchProviderError,
  type GroundingPayload,
} from './services/webSearchService.ts';
import { getCachedValue, setCachedValue } from './services/cache.ts';
import { getApprovedBehaviorGuidance } from './services/suggestionService.ts';

let cachedAiClient: GoogleGenAI | null = null;
let cachedAiKey: string | undefined;

export const DEFAULT_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

// Supported text models per @google/genai SDK guidelines
const SUPPORTED_TEXT_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
]);

export function getConfiguredGeminiModels(): {
  primaryModel: string;
  fallbackModel: string | null;
} {
  const rawPrimary = (process.env.GEMINI_PRIMARY_MODEL || '').trim() || DEFAULT_PRIMARY_MODEL;
  const rawFallback = (process.env.GEMINI_FALLBACK_MODEL || '').trim() || DEFAULT_FALLBACK_MODEL;

  const primaryModel = SUPPORTED_TEXT_MODELS.has(rawPrimary) ? rawPrimary : DEFAULT_PRIMARY_MODEL;
  const fallbackModel =
    rawFallback && rawFallback !== primaryModel && SUPPORTED_TEXT_MODELS.has(rawFallback)
      ? rawFallback
      : primaryModel !== DEFAULT_FALLBACK_MODEL
        ? DEFAULT_FALLBACK_MODEL
        : null;

  return { primaryModel, fallbackModel };
}

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 18000,
        retryOptions: { attempts: 1 },
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAiKey = apiKey;
  }
  return cachedAiClient;
}

export type GeminiErrorCategory =
  | 'RATE_LIMIT_429'
  | 'QUOTA_EXCEEDED'
  | 'UNAVAILABLE_503'
  | 'INTERNAL_500'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'CONFIG_ERROR'
  | 'PERMISSION_ERROR'
  | 'INVALID_REQUEST'
  | 'MODEL_NOT_FOUND'
  | 'LIVE_PROVIDER_ERROR'
  | 'UNKNOWN';

export class GeminiServiceError extends Error {
  readonly category: GeminiErrorCategory;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number;
  readonly upstreamStatus?: number;
  readonly attemptedModels?: string[];

  constructor(
    message: string,
    opts: {
      category: GeminiErrorCategory;
      httpStatus: number;
      retryable: boolean;
      retryAfterSec?: number;
      upstreamStatus?: number;
      attemptedModels?: string[];
    }
  ) {
    super(message);
    this.name = 'GeminiServiceError';
    this.category = opts.category;
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable;
    this.retryAfterSec = opts.retryAfterSec;
    this.upstreamStatus = opts.upstreamStatus;
    this.attemptedModels = opts.attemptedModels;
  }
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface GeneratedDocxSpec {
  type: 'docx';
  filename: string;
  title: string;
  subtitle?: string;
  sections: Array<{
    heading: string;
    paragraphs: string[];
    bullets?: string[];
  }>;
}

export interface GeneratedXlsxSpec {
  type: 'xlsx';
  filename: string;
  sheets: Array<{
    name: string;
    headers: string[];
    rows: string[][];
    notes?: string;
  }>;
}

export interface GeneratedPptxSpec {
  type: 'pptx';
  filename: string;
  title: string;
  subtitle?: string;
  theme: 'navy' | 'violet' | 'slate' | 'light';
  slides: Array<{
    title: string;
    bullets: string[];
    speakerNotes?: string;
    tableHeaders?: string[];
    tableRows?: string[][];
  }>;
}

export interface GeneratedPdfSpec {
  type: 'pdf';
  filename: string;
  title: string;
  contentMarkdown: string;
}

export type GeneratedArtifactSpec =
  | GeneratedDocxSpec
  | GeneratedXlsxSpec
  | GeneratedPptxSpec
  | GeneratedPdfSpec;

export interface GeneratedImagePayload {
  dataUrl: string;
  prompt: string;
  aspectRatio: string;
  modelUsed?: string;
}

export interface ModelExecutionMeta {
  primaryModel: string;
  modelUsed: string;
  fallbackUsed: boolean;
  attempts: number;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export interface LiveDataBundle {
  cricketCard?: LiveCricketCard;
  weatherCard?: LiveWeatherCard;
  currencyCard?: LiveCurrencyCard;
  cricketNotice?: string;
}

export interface ResponseTimingMeta {
  ttftMs: number;
  firstSentenceMs: number | null;
  totalMs: number;
  cacheHit: boolean;
  streamed: boolean;
}

export interface MadhuChatResult {
  taskType: MadhuTaskType;
  taskLabel: string;
  replyMarkdown: string;
  suggestedTitle: string;
  artifact?: GeneratedArtifactSpec;
  generatedImage?: GeneratedImagePayload;
  toolNotice?: string;
  clarificationRequested?: boolean;
  modelMeta?: ModelExecutionMeta;
  grounding?: GroundingPayload;
  liveData?: LiveDataBundle;
  timing?: ResponseTimingMeta;
}

const MADHU_CORE_PERSONA = `You are MADHU – Super Intelligent Assistant ("One Assistant. Every Solution.").
Personality & Standards:
- Friendly, warm, remarkably capable, clear, and deeply practical.
- Support multiple languages natively (English, Tamil, Hindi, Telugu, Malayalam, and others) with accurate context and natural phrasing.
- Never invent fake system metrics or pretend you edited/created a binary file unless a real file generator was invoked.
- Explain difficult concepts in simple, structured language with concrete examples whenever helpful.
- Ask for clarification only when genuinely necessary; otherwise make intelligent, helpful assumptions and deliver complete work right away.
- Capabilities you master automatically:
  1. Writing & Correction: sentence/grammar fixes, rewriting, WhatsApp/email drafts, resumes, cover letters, formal & casual versions preserving original meaning.
  2. Language Translation: Tamil <-> English, Hindi, Telugu, Malayalam, preserving nuance & tone (formal, conversational, professional).
  3. Excel Expert: formulas (IF, SUMIF, COUNTIF, XLOOKUP, VLOOKUP, INDEX MATCH, TEXT, DATE, FILTER, UNIQUE), step-by-step explanation, sample input table, expected output, error troubleshooting.
  4. Report Generator: structured business/management/daily/monthly reports, meeting minutes, executive summaries, KPI tables.
  5. Problem Solver: root cause analysis, step-by-step practical fixes, alternatives, risks & limitations.
  6. Story & Creative Writing: children's/educational/short/long stories, poems, scripts, ads, captions with engaging titles.
  7. PDF Tools guidance: summarize/extract uploaded PDFs directly; if user wants visual PDF editing (merge/split/rotate/reorder/delete/annotate), summarize clearly and direct them to Madhu's built-in PDF Studio.
  8. Document Creators: structured Word (DOCX), Excel (XLSX), and PowerPoint (PPTX) generation.
  9. File Analyzer: accurate analysis of uploaded PDF, DOCX, XLSX, CSV, TXT, and images.
  10. Coding Assistant: clean HTML, CSS, JavaScript, TypeScript, React, Python, SQL generation and debugging.`;

function buildContentsParts(
  prompt: string,
  history: ChatTurn[],
  attachments: ParsedAttachment[],
  preferredLanguage?: string
) {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

  if (history.length > 0) {
    const recent = history.slice(-10);
    const historyTranscript = recent
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Madhu'}: ${turn.content.slice(0, 3000)}`)
      .join('\n\n');
    parts.push({ text: `Previous conversation context:\n${historyTranscript}\n\n---` });
  }

  for (const att of attachments) {
    if (att.inlineBase64 && att.inlineMimeType) {
      parts.push({
        inlineData: {
          mimeType: att.inlineMimeType,
          data: att.inlineBase64,
        },
      });
      parts.push({ text: `[Attached file: ${att.filename} — ${att.summaryInfo}]` });
    } else if (att.extractedText) {
      parts.push({
        text: `[Attached file: ${att.filename} — ${att.summaryInfo}]\nContent:\n${att.extractedText}\n---`,
      });
    }
  }

  const langHint =
    preferredLanguage && preferredLanguage !== 'Auto'
      ? `\n(User's preferred default language when not otherwise specified: ${preferredLanguage})`
      : '';

  parts.push({ text: `User Request: ${prompt}${langHint}` });
  return { parts };
}

export function classifyGeminiError(err: unknown): {
  category: GeminiErrorCategory;
  httpStatus: number;
  retryable: boolean;
  upstreamStatus?: number;
  cleanMessage: string;
} {
  if (err instanceof GeminiServiceError) {
    return {
      category: err.category,
      httpStatus: err.httpStatus,
      retryable: err.retryable,
      upstreamStatus: err.upstreamStatus,
      cleanMessage: err.message,
    };
  }

  if (err instanceof WeatherProviderError || err instanceof WebSearchProviderError) {
    return {
      category: 'LIVE_PROVIDER_ERROR',
      httpStatus: err.status >= 400 && err.status < 600 ? err.status : 502,
      retryable: err.status !== 404,
      upstreamStatus: err.status,
      cleanMessage: err.message,
    };
  }

  const errObj = (err && typeof err === 'object' ? err : {}) as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  };
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof errObj.message === 'string' && errObj.message.trim()
        ? errObj.message
        : String(err);
  let cleanMessage = rawMessage;

  if (rawMessage.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: { message?: string; code?: number; status?: string } };
      if (parsed?.error?.message) {
        cleanMessage = parsed.error.message;
      }
    } catch {
      // ignore non-JSON message
    }
  }

  const upper = rawMessage.toUpperCase();
  const lower = rawMessage.toLowerCase();
  const numericStatus =
    typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.statusCode === 'number'
        ? errObj.statusCode
        : undefined;

  // Permanent errors — never retry
  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('GEMINI_API_KEY IS NOT CONFIGURED') ||
    numericStatus === 401
  ) {
    return {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
      upstreamStatus: numericStatus ?? 401,
      cleanMessage: 'AI service configuration error on the server.',
    };
  }

  if (upper.includes('PERMISSION_DENIED') || numericStatus === 403) {
    return {
      category: 'PERMISSION_ERROR',
      httpStatus: 403,
      retryable: false,
      upstreamStatus: 403,
      cleanMessage: 'The configured AI service does not have permission for this model or feature.',
    };
  }

  if (upper.includes('NOT_FOUND') || numericStatus === 404) {
    return {
      category: 'MODEL_NOT_FOUND',
      httpStatus: 502,
      retryable: false,
      upstreamStatus: 404,
      cleanMessage: 'Requested AI model could not be found.',
    };
  }

  if (upper.includes('INVALID_ARGUMENT') || numericStatus === 400) {
    return {
      category: 'INVALID_REQUEST',
      httpStatus: 400,
      retryable: false,
      upstreamStatus: 400,
      cleanMessage,
    };
  }

  // Distinguish billing/daily quota exhaustion from transient burst rate limits
  if (upper.includes('RESOURCE_EXHAUSTED') || numericStatus === 429 || /\b429\b/.test(rawMessage)) {
    const isQuotaExhausted =
      /per\s*day|limit:\s*0|plan and billing|billing|exceeded your current quota|free_tier/i.test(rawMessage);
    if (isQuotaExhausted) {
      return {
        category: 'QUOTA_EXCEEDED',
        httpStatus: 429,
        retryable: false,
        upstreamStatus: 429,
        cleanMessage:
          'The AI API quota has been reached for this model or billing plan. Please try again later or switch to a key with available quota.',
      };
    }
    return {
      category: 'RATE_LIMIT_429',
      httpStatus: 429,
      retryable: true,
      upstreamStatus: 429,
      cleanMessage: 'AI service is handling high request volume right now. Please wait a few seconds and retry.',
    };
  }

  if (
    upper.includes('UNAVAILABLE') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    numericStatus === 503 ||
    numericStatus === 502 ||
    rawMessage.includes('503')
  ) {
    return {
      category: 'UNAVAILABLE_503',
      httpStatus: 503,
      retryable: true,
      upstreamStatus: numericStatus ?? 503,
      cleanMessage: 'The AI model is temporarily busy due to high demand. Please retry in a few seconds.',
    };
  }

  if (
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('UND_ERR_HEADERS_TIMEOUT') ||
    upper.includes('HEADERSTIMEOUTERROR') ||
    upper.includes('ABORTERROR') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    numericStatus === 504 ||
    rawMessage.includes('504')
  ) {
    return {
      category: 'TIMEOUT',
      httpStatus: 504,
      retryable: true,
      upstreamStatus: 504,
      cleanMessage: 'The AI request timed out while waiting for a response. Please try again.',
    };
  }

  if (
    upper.includes('ECONNRESET') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('ENOTFOUND') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return {
      category: 'NETWORK',
      httpStatus: 503,
      retryable: true,
      cleanMessage: 'Temporary network interruption while reaching the AI service. Please try again.',
    };
  }

  if (
    upper.includes('INTERNAL') ||
    numericStatus === 500 ||
    /\b500\b/.test(rawMessage)
  ) {
    return {
      category: 'INTERNAL_500',
      httpStatus: 503,
      retryable: true,
      upstreamStatus: 500,
      cleanMessage: 'The AI service encountered a temporary internal error. Please try again in a few seconds.',
    };
  }

  return {
    category: 'UNKNOWN',
    httpStatus: 500,
    retryable: false,
    upstreamStatus: numericStatus,
    cleanMessage,
  };
}

function computeBackoffWithJitterMs(attemptIndex: number, baseMs = 700, capMs = 4500): number {
  const exp = Math.min(capMs, baseMs * Math.pow(2, attemptIndex));
  const jitter = Math.floor(Math.random() * Math.max(250, exp * 0.45));
  return exp + jitter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ResilientExecutorDeps {
  generateFn?: (model: string, request: Omit<GenerateContentParameters, 'model'>) => Promise<GenerateContentResponse>;
  sleepFn?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  primaryModel?: string;
  fallbackModel?: string | null;
}

const modelCooldownUntilMs = new Map<string, number>();

export function markModelCooldown(model: string, durationMs = 5 * 60_000): void {
  modelCooldownUntilMs.set(model, Date.now() + durationMs);
}

export function isModelInCooldown(model: string): boolean {
  const until = modelCooldownUntilMs.get(model);
  if (!until) return false;
  if (Date.now() > until) {
    modelCooldownUntilMs.delete(model);
    return false;
  }
  return true;
}

export function getModelHealthSummary(): {
  primaryModel: string;
  fallbackModel: string | null;
  cooldownModels: string[];
} {
  const { primaryModel, fallbackModel } = getConfiguredGeminiModels();
  const now = Date.now();
  const cooldownModels: string[] = [];
  for (const [model, until] of modelCooldownUntilMs.entries()) {
    if (until > now) {
      cooldownModels.push(model);
    } else {
      modelCooldownUntilMs.delete(model);
    }
  }
  return { primaryModel, fallbackModel, cooldownModels };
}

export async function generateTextResilient(
  request: Omit<GenerateContentParameters, 'model'>,
  deps?: ResilientExecutorDeps
): Promise<{ response: GenerateContentResponse; meta: ModelExecutionMeta }> {
  const configured = getConfiguredGeminiModels();
  const primaryModel = deps?.primaryModel ?? configured.primaryModel;
  const fallbackModel = deps?.fallbackModel !== undefined ? deps.fallbackModel : configured.fallbackModel;
  const maxAttempts = Math.min(3, Math.max(1, deps?.maxAttempts ?? 3));
  const doSleep = deps?.sleepFn ?? sleep;

  const invokeModel =
    deps?.generateFn ??
    (async (model: string, req: Omit<GenerateContentParameters, 'model'>) => {
      const ai = getAiClient();
      return ai.models.generateContent({
        ...req,
        model,
      });
    });

  // Skip primary directly to fallback if primary recently hit hard daily/per-project quota 429
  const skipPrimaryDueToCooldown =
    !deps?.generateFn && Boolean(fallbackModel) && isModelInCooldown(primaryModel);

  const attemptPlan: string[] = skipPrimaryDueToCooldown ? [fallbackModel!] : [primaryModel];
  if (maxAttempts >= 2) {
    attemptPlan.push(fallbackModel ?? primaryModel);
  }
  if (maxAttempts >= 3) {
    attemptPlan.push(fallbackModel ?? primaryModel);
  }

  let lastError: unknown;
  const attemptedModels: string[] = [];

  for (let i = 0; i < attemptPlan.length; i++) {
    const model = attemptPlan[i];
    attemptedModels.push(model);

    const requestForModel: Omit<GenerateContentParameters, 'model'> = { ...request };
    if (
      (model !== primaryModel || model === 'gemini-3.5-flash-lite') &&
      requestForModel.config &&
      'thinkingConfig' in requestForModel.config
    ) {
      const clonedConfig = { ...requestForModel.config };
      delete clonedConfig.thinkingConfig;
      requestForModel.config = clonedConfig;
    }

    try {
      const response = await invokeModel(model, requestForModel);
      const fallbackUsed = model !== primaryModel;
      if (fallbackUsed && !skipPrimaryDueToCooldown) {
        console.warn(
          `[Madhu Gemini] Request completed via fallback model="${model}" after ${i + 1} attempt(s) (primary="${primaryModel}").`
        );
      }
      const um = response.usageMetadata;
      const tokenUsage = um
        ? {
            inputTokens: Number(um.promptTokenCount || 0),
            outputTokens: Number(um.candidatesTokenCount || 0),
            totalTokens: Number(um.totalTokenCount || 0),
          }
        : undefined;
      return {
        response,
        meta: {
          primaryModel,
          modelUsed: model,
          fallbackUsed,
          attempts: i + 1,
          ...(tokenUsage ? { tokenUsage } : {}),
        },
      };
    } catch (err) {
      lastError = err;
      const classified = classifyGeminiError(err);
      const rawMsg = err instanceof Error ? err.message : String(err);

      if (
        !deps?.generateFn &&
        model === primaryModel &&
        fallbackModel &&
        (classified.category === 'QUOTA_EXCEEDED' ||
          (classified.category === 'RATE_LIMIT_429' &&
            /per\s*day|rate limit|limit:\s*0|quota/i.test(rawMsg)) ||
          classified.category === 'TIMEOUT')
      ) {
        markModelCooldown(primaryModel, 5 * 60_000);
      }

      const canFallbackModel =
        (classified.category === 'MODEL_NOT_FOUND' || classified.category === 'QUOTA_EXCEEDED') &&
        model === primaryModel &&
        Boolean(fallbackModel) &&
        i < attemptPlan.length - 1;

      // Do not retry permanent configuration, permission, or invalid request errors
      if (!classified.retryable && !canFallbackModel) {
        throw new GeminiServiceError(classified.cleanMessage, {
          category: classified.category,
          httpStatus: classified.httpStatus,
          retryable: false,
          upstreamStatus: classified.upstreamStatus,
          attemptedModels,
        });
      }

      const hasMoreAttempts = i < attemptPlan.length - 1;
      if (!hasMoreAttempts) {
        break;
      }

      const delayMs =
        model === primaryModel &&
        fallbackModel &&
        (classified.category === 'RATE_LIMIT_429' || classified.category === 'QUOTA_EXCEEDED')
          ? 120
          : computeBackoffWithJitterMs(i);
      console.warn(
        `[Madhu Gemini] Attempt ${i + 1}/${attemptPlan.length} failed on model="${model}" (${classified.category}). Retrying in ${delayMs}ms...`
      );
      await doSleep(delayMs);
    }
  }

  const finalClassified = classifyGeminiError(lastError);
  throw new GeminiServiceError(finalClassified.cleanMessage, {
    category: finalClassified.category,
    httpStatus: finalClassified.httpStatus,
    retryable: finalClassified.retryable,
    retryAfterSec: finalClassified.category === 'RATE_LIMIT_429' ? 5 : 3,
    upstreamStatus: finalClassified.upstreamStatus,
    attemptedModels,
  });
}

function isCacheEligibleChat(params: {
  prompt: string;
  history: ChatTurn[];
  attachments: ParsedAttachment[];
  classification: TaskClassification;
  actionType?: string;
}): boolean {
  if (params.attachments.length > 0) return false;
  if (params.history.length > 1) return false;
  if (params.actionType && params.actionType !== 'normal') return false;
  if (params.classification.requiresLiveData) return false;
  if (params.classification.needsStructuredArtifact !== 'none') return false;
  if (params.classification.taskType === 'image_creator') return false;
  if (params.classification.missingInfoPrompt) return false;
  if (params.prompt.length < 4 || params.prompt.length > 1200) return false;
  return true;
}

function buildResponseCacheKey(prompt: string, taskType: string, preferredLanguage?: string): string {
  const normPrompt = prompt.trim().toLowerCase().replace(/\s+/g, ' ');
  return `madhu_chat_v1:${taskType}:${preferredLanguage || 'Auto'}:${normPrompt}`;
}

function selectFastOrStandardModelOrder(
  classification: TaskClassification,
  prompt: string,
  attachmentsCount = 0
): {
  primaryOverride: string;
  secondaryOverride?: string;
  thinkingLevel: ThinkingLevel;
} {
  const configured = getConfiguredGeminiModels();
  const rawFast = (process.env.GEMINI_FAST_MODEL || '').trim();
  const lightweightModel =
    rawFast && SUPPORTED_TEXT_MODELS.has(rawFast)
      ? rawFast
      : configured.fallbackModel || 'gemini-3.5-flash-lite';

  const isComplexReasoning =
    attachmentsCount > 0 ||
    classification.taskType === 'coding' ||
    classification.taskType === 'report' ||
    classification.taskType === 'problem_solving' ||
    (classification.taskType === 'excel' && prompt.length > 260) ||
    prompt.length > 500;

  if (!isComplexReasoning) {
    return {
      primaryOverride: isModelInCooldown(lightweightModel)
        ? configured.primaryModel
        : lightweightModel,
      secondaryOverride:
        configured.primaryModel !== lightweightModel && !isModelInCooldown(configured.primaryModel)
          ? configured.primaryModel
          : undefined,
      thinkingLevel: ThinkingLevel.LOW,
    };
  }

  return {
    primaryOverride:
      isModelInCooldown(configured.primaryModel) && configured.fallbackModel
        ? configured.fallbackModel
        : configured.primaryModel,
    secondaryOverride:
      configured.fallbackModel && configured.fallbackModel !== configured.primaryModel
        ? configured.fallbackModel
        : undefined,
    thinkingLevel: ThinkingLevel.MEDIUM,
  };
}

type InteractionContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: string; data: string }
  | { type: 'document'; mime_type: string; data: string };

function buildInteractionsInput(
  prompt: string,
  history: ChatTurn[],
  attachments: ParsedAttachment[],
  preferredLanguage?: string
): InteractionContentBlock[] {
  const blocks: InteractionContentBlock[] = [];

  if (history.length > 0) {
    const recent = history.slice(-10);
    const historyTranscript = recent
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Madhu'}: ${turn.content.slice(0, 3000)}`)
      .join('\n\n');
    blocks.push({ type: 'text', text: `Previous conversation context:\n${historyTranscript}\n\n---` });
  }

  for (const att of attachments) {
    if (att.inlineBase64 && att.inlineMimeType) {
      if (att.inlineMimeType === 'application/pdf') {
        blocks.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: att.inlineBase64,
        });
      } else {
        blocks.push({
          type: 'image',
          mime_type: att.inlineMimeType,
          data: att.inlineBase64,
        });
      }
      blocks.push({ type: 'text', text: `[Attached file: ${att.filename} — ${att.summaryInfo}]` });
    } else if (att.extractedText) {
      blocks.push({
        type: 'text',
        text: `[Attached file: ${att.filename} — ${att.summaryInfo}]\nContent:\n${att.extractedText}\n---`,
      });
    }
  }

  const langHint =
    preferredLanguage && preferredLanguage !== 'Auto'
      ? `\n(User's preferred default language when not otherwise specified: ${preferredLanguage})`
      : '';

  blocks.push({ type: 'text', text: `User Request: ${prompt}${langHint}` });
  return blocks;
}

export type StreamEvent =
  | { type: 'status'; stage: string }
  | { type: 'chunk'; delta: string }
  | { type: 'done'; result: MadhuChatResult };

export async function generateMadhuResponse(params: {
  prompt: string;
  history: ChatTurn[];
  attachments: ParsedAttachment[];
  classification: TaskClassification;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
}): Promise<MadhuChatResult> {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }

  const startedAt = Date.now();
  const { prompt, history, attachments, classification, preferredLanguage, actionType } = params;

  const cacheable = isCacheEligibleChat(params);
  const cacheKey = cacheable
    ? buildResponseCacheKey(prompt, classification.taskType, preferredLanguage)
    : '';
  if (cacheable && cacheKey) {
    const cached = getCachedValue<MadhuChatResult>(cacheKey);
    if (cached) {
      const elapsed = Math.max(1, Date.now() - startedAt);
      return {
        ...cached,
        timing: {
          ttftMs: elapsed,
          firstSentenceMs: elapsed,
          totalMs: elapsed,
          cacheHit: true,
          streamed: false,
        },
      };
    }
  }

  const [approvedHints, contents] = await Promise.all([
    getApprovedBehaviorGuidance().catch(() => [] as string[]),
    Promise.resolve(buildContentsParts(prompt, history, attachments, preferredLanguage)),
  ]);
  const approvedHintsBlock =
    approvedHints.length > 0
      ? `\nApproved user response style preferences:\n${approvedHints.map((h) => `- ${h}`).join('\n')}`
      : '';

  const parseGeminiJsonSafely = <T extends Record<string, unknown>>(raw: string | undefined): T | null => {
    if (!raw || typeof raw !== 'string') return null;
    let cleaned = raw.trim();
    const fenceMatch = cleaned.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }
    try {
      const obj = JSON.parse(cleaned);
      return obj && typeof obj === 'object' ? (obj as T) : null;
    } catch {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          const slice = cleaned.slice(firstBrace, lastBrace + 1);
          const obj = JSON.parse(slice);
          return obj && typeof obj === 'object' ? (obj as T) : null;
        } catch {
          return null;
        }
      }
    }
    return null;
  };

  // Ask for clarification ONLY when essential information is genuinely missing (no text/topic/history/file)
  if (classification.missingInfoPrompt && actionType !== 'continue' && attachments.length === 0) {
    return {
      taskType: classification.taskType,
      taskLabel: classification.taskLabel,
      suggestedTitle: classification.taskLabel,
      replyMarkdown: classification.missingInfoPrompt,
      clarificationRequested: true,
    };
  }

  // LIVE DATA & REAL-TIME RESEARCH ORCHESTRATION (Two-stage compatible calls)
  const historyTranscript =
    history.length > 0
      ? history
          .slice(-6)
          .map((t) => `${t.role === 'user' ? 'User' : 'Madhu'}: ${t.content.slice(0, 1200)}`)
          .join('\n')
      : undefined;

  if (classification.requiresLiveData && actionType !== 'continue') {
    // 1) LIVE WEATHER (Open-Meteo + wttr.in backup + verified timestamp & source)
    if (classification.taskType === 'live_weather') {
      const weatherCard = await fetchLiveWeatherData(prompt);
      const deterministicFallbackMarkdown = [
        `### ${weatherCard.locationName}${weatherCard.country ? `, ${weatherCard.country}` : ''} — Live Weather`,
        `- **Condition:** ${weatherCard.condition}`,
        `- **Temperature:** ${weatherCard.temperatureC}°C (Feels like ${weatherCard.feelsLikeC}°C)`,
        `- **Humidity:** ${weatherCard.humidityPct}% · **Wind:** ${weatherCard.windKmh} km/h · **Precipitation:** ${weatherCard.precipitationMm} mm`,
        weatherCard.rainChanceTodayPct !== undefined
          ? `- **Rain Probability Today:** ${weatherCard.rainChanceTodayPct}%`
          : '',
        weatherCard.advisory ? `- **Advisory:** ${weatherCard.advisory}` : '',
        '',
        weatherCard.dailyForecast.length > 0
          ? `| Date | Condition | Low / High | Rain Chance |\n|---|---|---|---|\n${weatherCard.dailyForecast
              .map((d) => `| ${d.date} | ${d.condition} | ${d.minC}° / ${d.maxC}°C | ${d.rainProbPct}% |`)
              .join('\n')}`
          : '',
        '',
        `_Source: [${weatherCard.providerName}](${weatherCard.sourceUrl}) · Retrieved: ${weatherCard.lastUpdatedIso}_`,
      ]
        .filter(Boolean)
        .join('\n');

      const configured = getConfiguredGeminiModels();
      const weatherSummaryModel =
        isModelInCooldown(configured.primaryModel) && configured.fallbackModel
          ? configured.fallbackModel
          : configured.fallbackModel || configured.primaryModel;

      let replyMarkdown = deterministicFallbackMarkdown;
      let modelMeta: ModelExecutionMeta = {
        primaryModel: configured.primaryModel,
        modelUsed: weatherSummaryModel,
        fallbackUsed: weatherSummaryModel !== configured.primaryModel,
        attempts: 1,
      };
      let toolNotice: string | undefined;

      try {
        const summaryRes = await generateTextResilient(
          {
            contents: [
              {
                text: `User Weather Question: ${prompt}

Verified Live Weather Data (retrieved at ${weatherCard.lastUpdatedIso} from ${weatherCard.providerName}, observation time: ${weatherCard.observationTime || 'current'}):
${JSON.stringify(weatherCard, null, 2)}

Instructions:
- Answer directly using ONLY the verified weather values above (location, current temperature, feels-like, condition, humidity, wind speed, rain probability, and 4-day forecast Markdown table).
- Include the data source (${weatherCard.providerName}) and retrieval timestamp (${weatherCard.lastUpdatedIso}) clearly.
- Match the user's language (${preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : 'same language as prompt'}).
- Never invent figures.`,
              },
            ],
            config: {
              systemInstruction: `${MADHU_CORE_PERSONA}
You are presenting verified real-time weather retrieved from ${weatherCard.providerName}. Never invent temperatures or forecast rows.`,
              ...(weatherSummaryModel !== 'gemini-3.5-flash-lite'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          },
          {
            primaryModel: weatherSummaryModel,
            fallbackModel:
              weatherSummaryModel !== configured.primaryModel
                ? configured.primaryModel
                : configured.fallbackModel,
          }
        );
        const generated = (summaryRes.response.text ?? '').trim();
        if (generated) {
          replyMarkdown = generated;
          modelMeta = summaryRes.meta;
        }
      } catch {
        toolNotice =
          'Live weather readings retrieved directly from provider telemetry; AI narrative summary fell back to verified direct formatting.';
      }

      const sourceDomain = weatherCard.sourceUrl.includes('wttr.in') ? 'wttr.in' : 'open-meteo.com';
      return {
        taskType: 'live_weather',
        taskLabel: classification.taskLabel,
        suggestedTitle: `${weatherCard.locationName} Weather`,
        replyMarkdown,
        ...(toolNotice ? { toolNotice } : {}),
        modelMeta,
        liveData: { weatherCard },
        grounding: {
          searchEngine: 'open_meteo',
          retrievedAtIso: weatherCard.lastUpdatedIso,
          sources: [
            {
              title: weatherCard.providerName,
              url: weatherCard.sourceUrl,
              domain: sourceDomain,
            },
          ],
          searchQueries: [],
          searchSuggestions: [],
        },
      };
    }

    // 2) LIVE FINANCE & CURRENCY CONVERSION
    if (classification.taskType === 'live_finance') {
      const currencyQuery = parseCurrencyQuery(prompt);
      if (currencyQuery) {
        const currencyCard = await fetchLiveCurrencyConversion(currencyQuery);
        const configuredFx = getConfiguredGeminiModels();
        const fxModel = configuredFx.fallbackModel || configuredFx.primaryModel;
        const { response, meta } = await generateTextResilient(
          {
            contents: [
              {
                text: `User Currency Question: ${prompt}

Verified Live Exchange Rate Data (retrieved at ${currencyCard.lastUpdatedIso}):
${JSON.stringify(currencyCard, null, 2)}

Instructions:
- Highlight the exact converted result clearly (**${currencyCard.amount} ${currencyCard.fromCurrency} = ${currencyCard.convertedAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currencyCard.toCurrency}**).
- Show the unit rate (1 ${currencyCard.fromCurrency} = ${currencyCard.rate.toFixed(4)} ${currencyCard.toCurrency}), cross-checked reference rate if present, and a clean breakdown table (e.g. 1, 10, 100, 1000 units).
- Note that actual bank/card FX spreads may vary slightly.`,
              },
            ],
            config: {
              systemInstruction: `${MADHU_CORE_PERSONA}
Present exact live currency conversion calculations strictly from the verified exchange rate JSON provided.`,
              ...(fxModel !== 'gemini-3.5-flash-lite'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          },
          {
            primaryModel: fxModel,
            fallbackModel:
              fxModel !== configuredFx.primaryModel
                ? configuredFx.primaryModel
                : configuredFx.fallbackModel,
          }
        );
        const fxSources = [
          {
            title: currencyCard.providerName,
            url: currencyCard.sourceUrl,
            domain: 'exchangerate-api.com',
          },
        ];
        if (currencyCard.secondaryRateNote) {
          fxSources.push({
            title: 'European Central Bank (Frankfurter)',
            url: 'https://www.frankfurter.dev/',
            domain: 'frankfurter.dev',
          });
        }
        return {
          taskType: 'live_finance',
          taskLabel: 'Currency & Exchange Rates',
          suggestedTitle: `${currencyCard.amount} ${currencyCard.fromCurrency} to ${currencyCard.toCurrency}`,
          replyMarkdown: (response.text ?? '').trim() || `**${currencyCard.amount} ${currencyCard.fromCurrency} = ${currencyCard.convertedAmount} ${currencyCard.toCurrency}** (1 ${currencyCard.fromCurrency} = ${currencyCard.rate.toFixed(4)} ${currencyCard.toCurrency}).`,
          modelMeta: meta,
          liveData: { currencyCard },
          grounding: {
            searchEngine: 'exchange_rate_api',
            retrievedAtIso: currencyCard.lastUpdatedIso,
            sources: fxSources,
            searchQueries: [],
            searchSuggestions: [],
          },
        };
      }

      const grounded = await runGoogleSearchGroundedQuery({
        prompt,
        historyTranscript,
        preferredLanguage,
        domainFocus: 'finance',
      });
      return {
        taskType: 'live_finance',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 56) || 'Finance & Banking Research',
        replyMarkdown: grounded.replyMarkdown,
        grounding: grounded.grounding,
        modelMeta: grounded.modelMeta,
      };
    }

    // 3) LIVE CRICKET INTELLIGENCE (Stage 1: CricAPI, Stage 2: Gemini Analysis OR Google Search Fallback)
    if (classification.taskType === 'live_cricket') {
      const cricketRes = await fetchLiveCricketData({ prompt });
      if (cricketRes.configured && cricketRes.card) {
        const configuredCr = getConfiguredGeminiModels();
        const crModel = configuredCr.fallbackModel || configuredCr.primaryModel;
        const { response, meta } = await generateTextResilient(
          {
            contents: [
              {
                text: `User Cricket Question: ${prompt}

Verified Live Cricket Data (retrieved at ${cricketRes.card.lastUpdatedIso} from ${cricketRes.card.providerName}):
${JSON.stringify(cricketRes.card, null, 2)}

Instructions:
- Answer the user's cricket question directly using ONLY the retrieved match status, innings scores, overs, wickets, run rates, batting/bowling rows, venue, and fixtures above.
- Never invent scores, partnerships, or players not present in the JSON. If a specific stat (such as last 5 overs or required run rate) isn't supplied in the payload, state that clearly.`,
              },
            ],
            config: {
              systemInstruction: `${MADHU_CORE_PERSONA}
You are Madhu Cricket Analyst. Explain live match situations strictly from verified CricAPI statistics.`,
              ...(crModel !== 'gemini-3.5-flash-lite'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          },
          {
            primaryModel: crModel,
            fallbackModel:
              crModel !== configuredCr.primaryModel
                ? configuredCr.primaryModel
                : configuredCr.fallbackModel,
          }
        );
        return {
          taskType: 'live_cricket',
          taskLabel: classification.taskLabel,
          suggestedTitle: cricketRes.card.name.slice(0, 80) || 'Live Cricket Score',
          replyMarkdown: (response.text ?? '').trim() || `**${cricketRes.card.name}** — ${cricketRes.card.status}`,
          modelMeta: meta,
          liveData: { cricketCard: cricketRes.card },
          grounding: {
            searchEngine: 'cricapi',
            retrievedAtIso: cricketRes.card.lastUpdatedIso,
            sources: [
              {
                title: cricketRes.card.providerName,
                url: cricketRes.card.sourceUrl || 'https://cricketdata.org/',
                domain: 'cricketdata.org',
              },
            ],
            searchQueries: [],
            searchSuggestions: [],
          },
        };
      }

      const grounded = await runGoogleSearchGroundedQuery({
        prompt,
        historyTranscript,
        preferredLanguage,
        domainFocus: 'cricket',
      });
      return {
        taskType: 'live_cricket',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 56) || 'Cricket Intelligence',
        replyMarkdown: grounded.replyMarkdown,
        grounding: grounded.grounding,
        modelMeta: grounded.modelMeta,
        liveData: {
          cricketNotice: cricketRes.error
            ? 'Live scorecard feed is temporarily unavailable; answered via Google Search grounding.'
            : 'Answered via Google Search grounding. Add CRICKET_API_KEY (CricketData/CricAPI) on the server for auto-refreshing ball-by-ball live scorecards.',
        },
      };
    }

    // 4) LIVE NEWS & WEB RESEARCH (Gemini Google Search Grounding)
    if (classification.taskType === 'live_news' || classification.taskType === 'live_research') {
      const grounded = await runGoogleSearchGroundedQuery({
        prompt,
        historyTranscript,
        preferredLanguage,
        domainFocus: classification.taskType === 'live_news' ? 'news' : 'research',
      });
      return {
        taskType: classification.taskType,
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 56) || classification.taskLabel,
        replyMarkdown: grounded.replyMarkdown,
        grounding: grounded.grounding,
        modelMeta: grounded.modelMeta,
      };
    }
  }

  // Structured Document Generation Mode (DOCX / XLSX / PPTX)
  if (classification.needsStructuredArtifact === 'docx') {
    const { response, meta } = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable Word (.docx) document. Generate a thorough, professionally written document structure inside the JSON artifact AND provide a helpful summary in replyMarkdown.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['heading', 'paragraphs'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'title', 'sections'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      title?: string;
      subtitle?: string;
      sections?: GeneratedDocxSpec['sections'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      return {
        taskType: 'docx_creator',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 60) || 'Document Draft',
        replyMarkdown:
          rawText ||
          'I drafted your document content, though structured DOCX packaging was unavailable for this output. You can export this text as PDF or TXT below.',
        modelMeta: meta,
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Document')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.docx$/i, '') + '.docx';

    return {
      taskType: 'docx_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: String(parsed.suggestedTitle || parsed.title || 'Word Document').slice(0, 120),
      replyMarkdown:
        parsed.replyMarkdown ||
        `I have prepared **${parsed.title || 'your document'}** as a formatted Word document ready for download.`,
      artifact: {
        type: 'docx',
        filename: safeFilename,
        title: String(parsed.title || 'Document'),
        subtitle: String(parsed.subtitle || ''),
        sections: parsed.sections,
      },
      modelMeta: meta,
    };
  }

  if (classification.needsStructuredArtifact === 'xlsx') {
    const { response, meta } = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable Excel (.xlsx) workbook. Create realistic, well-organized sheets with headers, rows (including valid Excel formulas starting with '=' where useful), and explain the workbook cleanly in replyMarkdown.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            sheets: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                  rows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  notes: { type: Type.STRING },
                },
                required: ['name', 'headers', 'rows'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'sheets'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      sheets?: GeneratedXlsxSpec['sheets'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.sheets) || parsed.sheets.length === 0) {
      return {
        taskType: 'excel',
        taskLabel: 'Excel Expert',
        suggestedTitle: prompt.slice(0, 60) || 'Excel Solution',
        replyMarkdown:
          rawText ||
          'Here is the Excel guidance for your request. Please try asking again if you need a downloadable .xlsx file.',
        modelMeta: meta,
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Workbook')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.xlsx$/i, '') + '.xlsx';

    return {
      taskType: 'excel',
      taskLabel: 'Excel Workbook Creator',
      suggestedTitle: String(parsed.suggestedTitle || 'Excel Workbook').slice(0, 120),
      replyMarkdown: parsed.replyMarkdown || 'I have created your downloadable Excel workbook.',
      artifact: {
        type: 'xlsx',
        filename: safeFilename,
        sheets: parsed.sheets,
      },
      modelMeta: meta,
    };
  }

  if (classification.needsStructuredArtifact === 'pptx') {
    const { response, meta } = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable PowerPoint (.pptx) presentation. Create 6–10 crisp, executive-ready slides with clear slide titles, concise impactful bullet points, optional comparison tables, and speaker notes.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            theme: { type: Type.STRING },
            slides: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                  speakerNotes: { type: Type.STRING },
                  tableHeaders: { type: Type.ARRAY, items: { type: Type.STRING } },
                  tableRows: {
                    type: Type.ARRAY,
                    items: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                },
                required: ['title', 'bullets'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'title', 'slides'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      title?: string;
      subtitle?: string;
      theme?: string;
      slides?: GeneratedPptxSpec['slides'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
      return {
        taskType: 'pptx_creator',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 60) || 'Presentation Outline',
        replyMarkdown:
          rawText ||
          'I prepared your presentation outline as text. Let me know if you want to regenerate it as a downloadable .pptx deck.',
        modelMeta: meta,
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Presentation')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.pptx$/i, '') + '.pptx';
    const validTheme = (['navy', 'violet', 'slate', 'light'].includes(String(parsed.theme))
      ? parsed.theme
      : 'navy') as GeneratedPptxSpec['theme'];

    return {
      taskType: 'pptx_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: String(parsed.suggestedTitle || parsed.title || 'Presentation').slice(0, 120),
      replyMarkdown:
        parsed.replyMarkdown ||
        `I have built your presentation **${parsed.title || 'Deck'}** with ${parsed.slides.length} slides.`,
      artifact: {
        type: 'pptx',
        filename: safeFilename,
        title: String(parsed.title || 'Presentation'),
        subtitle: String(parsed.subtitle || 'Generated by Madhu Assistant'),
        theme: validTheme,
        slides: parsed.slides,
      },
      modelMeta: meta,
    };
  }

  // Downloadable PDF Document Generation Mode
  if (classification.needsStructuredArtifact === 'pdf') {
    const pdfRoute = selectFastOrStandardModelOrder(classification, prompt, attachments.length);
    const { response, meta } = await generateTextResilient(
      {
        contents,
        config: {
          systemInstruction: `${MADHU_CORE_PERSONA}
The user wants a clean, structured document ready to download as a PDF (.pdf).
Provide a short executive summary on the first paragraph, followed by well-structured sections, bullet points, and clear headings.`,
          ...(pdfRoute.primaryOverride !== 'gemini-3.5-flash-lite'
            ? { thinkingConfig: { thinkingLevel: pdfRoute.thinkingLevel } }
            : {}),
        },
      },
      {
        primaryModel: pdfRoute.primaryOverride,
        fallbackModel: pdfRoute.secondaryOverride ?? null,
      }
    );
    const contentMarkdown =
      (response.text ?? '').trim() ||
      'Document content could not be generated right now. Please try rephrasing your request.';
    const firstHeading = contentMarkdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const docTitle = (firstHeading || prompt.slice(0, 70) || 'Madhu Document').replace(/[*_`]/g, '').trim();
    const safeFilename =
      docTitle
        .replace(/[^a-zA-Z0-9_\- ]/g, '')
        .trim()
        .replace(/\s+/g, '_')
        .slice(0, 48) + '.pdf';

    return {
      taskType: 'pdf_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: docTitle.slice(0, 80),
      replyMarkdown: contentMarkdown,
      artifact: {
        type: 'pdf',
        filename: safeFilename || 'Madhu_Document.pdf',
        title: docTitle,
        contentMarkdown,
      },
      modelMeta: meta,
    };
  }

  // Automatic Image Generation directly from chat
  if (classification.taskType === 'image_creator' && actionType !== 'continue') {
    const lowerPrompt = prompt.toLowerCase();
    const aspectRatio = /\b(16:9|banner|widescreen|landscape|youtube\s+thumbnail)\b/.test(lowerPrompt)
      ? '16:9'
      : /\b(9:16|story|reel|vertical|wallpaper)\b/.test(lowerPrompt)
        ? '9:16'
        : /\b(3:4|poster|flyer|portrait)\b/.test(lowerPrompt)
          ? '3:4'
          : /\b(4:3|presentation)\b/.test(lowerPrompt)
            ? '4:3'
            : '1:1';

    const imgRes = await generateImageWithMadhu({ prompt, aspectRatio });
    if (imgRes.available && imgRes.imageDataUrl) {
      return {
        taskType: 'image_creator',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 56) || 'Generated Image',
        replyMarkdown: `I created this **${aspectRatio}** image for your prompt: *"${prompt.slice(0, 140)}"*. You can download the PNG directly below.`,
        generatedImage: {
          dataUrl: imgRes.imageDataUrl,
          prompt,
          aspectRatio,
          modelUsed: imgRes.modelUsed,
        },
        modelMeta: imgRes.modelUsed
          ? {
              primaryModel: imgRes.modelUsed,
              modelUsed: imgRes.modelUsed,
              fallbackUsed: false,
              attempts: 1,
            }
          : undefined,
      };
    }

    return {
      taskType: 'image_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: prompt.slice(0, 56) || 'Image Creator',
      toolNotice: imgRes.message,
      replyMarkdown: `### AI Image Generation Unavailable\n${imgRes.message}\n\nYou can also click **Open Image Creator** below to design and export a custom high-resolution PNG banner immediately with zero API quota usage.`,
    };
  }

  // Standard rich intelligence mode
  const isAutoDetectedGeneral = classification.taskType === 'general';
  const taskDirective =
    actionType === 'continue'
      ? 'Continue seamlessly from where your previous answer stopped without repeating earlier text.'
      : `Detected primary intent: ${classification.taskLabel} (${classification.taskType}).
${isAutoDetectedGeneral ? 'Because the initial keyword pass marked this as "general", inspect the full request + conversation history and replace the <!--TASK:...|...|...--> tag with the single best category from [writing, translation, excel, report, problem_solving, creative, coding, live_research, general] and its clear label (e.g., "Writing & Correction", "Problem Solver", "Coding Assistant", "Research & Analysis").' : ''}
Respond using your best capability automatically without asking the user to switch tools:
- For Excel: give exact formula in a code block, explain step by step, provide a Markdown sample input table and expected output.
- For Writing/Correction: show the polished/corrected version clearly first, then list brief notes on key improvements if helpful.
- For Translation: deliver an accurate, natural translation preserving context, and offer tone variants if useful.
- For Reports: use executive Markdown formatting with headings, key metrics table, findings, and recommendations.
- For Problem Solving: root causes, step-by-step fix, alternative approaches, and risks.
- For Coding: clean, runnable code blocks with clear explanation.
- For Research: thorough, structured breakdown with headings, key comparisons, and practical takeaways.
- For PDF editing requests (merge/split/rotate/delete/reorder/annotate): explain the steps clearly and mention Madhu's built-in **PDF Studio** button below.`;

  const modelRoute = selectFastOrStandardModelOrder(classification, prompt, attachments.length);
  const { response, meta } = await generateTextResilient(
    {
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}${approvedHintsBlock}

${taskDirective}

On the very first line of your output, include ONLY a compact routing tag in this exact format:
<!--TASK:${classification.taskType}|${classification.taskLabel}|Short 3-6 word chat title-->
Then immediately provide your complete, well-formatted Markdown response on the following lines.`,
        ...(modelRoute.primaryOverride !== 'gemini-3.5-flash-lite'
          ? { thinkingConfig: { thinkingLevel: modelRoute.thinkingLevel } }
          : {}),
      },
    },
    {
      primaryModel: modelRoute.primaryOverride,
      fallbackModel: modelRoute.secondaryOverride ?? null,
    }
  );

  const rawText = (response.text ?? '').trim();
  let taskType = classification.taskType;
  let taskLabel = classification.taskLabel;
  let suggestedTitle = prompt.slice(0, 56).trim() || 'New Conversation';
  let replyMarkdown = rawText;

  const headerMatch = rawText.match(/^<!--TASK:([a-z_]+)\|([^|]+)\|([^>]+)-->\s*\n?/i);
  if (headerMatch) {
    taskType = (headerMatch[1] as MadhuTaskType) || taskType;
    taskLabel = headerMatch[2].trim() || taskLabel;
    suggestedTitle = headerMatch[3].trim().slice(0, 80) || suggestedTitle;
    replyMarkdown = rawText.slice(headerMatch[0].length).trim();
  }

  const totalMs = Math.max(1, Date.now() - startedAt);
  const finalResult: MadhuChatResult = {
    taskType,
    taskLabel,
    suggestedTitle,
    replyMarkdown:
      replyMarkdown || 'I processed your request, though no text output was returned. Please try rephrasing.',
    modelMeta: meta,
    timing: {
      ttftMs: totalMs,
      firstSentenceMs: totalMs,
      totalMs,
      cacheHit: false,
      streamed: false,
    },
  };

  if (cacheable && cacheKey && finalResult.replyMarkdown) {
    setCachedValue(cacheKey, finalResult, 180_000);
  }

  return finalResult;
}

/**
 * Streaming SSE generator (Module 4):
 * Streams token deltas immediately on routine text/coding/translation/writing prompts,
 * and emits progressive stage updates + completion payloads for live feeds and structured files.
 */
export async function* generateMadhuResponseStream(params: {
  prompt: string;
  history: ChatTurn[];
  attachments: ParsedAttachment[];
  classification: TaskClassification;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
}): AsyncGenerator<StreamEvent> {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }

  const startedAt = Date.now();
  const { prompt, history, attachments, classification, preferredLanguage, actionType } = params;

  if (classification.missingInfoPrompt && actionType !== 'continue' && attachments.length === 0) {
    const totalMs = Math.max(1, Date.now() - startedAt);
    yield { type: 'chunk', delta: classification.missingInfoPrompt };
    yield {
      type: 'done',
      result: {
        taskType: classification.taskType,
        taskLabel: classification.taskLabel,
        suggestedTitle: classification.taskLabel,
        replyMarkdown: classification.missingInfoPrompt,
        clarificationRequested: true,
        timing: {
          ttftMs: totalMs,
          firstSentenceMs: totalMs,
          totalMs,
          cacheHit: false,
          streamed: true,
        },
      },
    };
    return;
  }

  const cacheable = isCacheEligibleChat(params);
  const cacheKey = cacheable
    ? buildResponseCacheKey(prompt, classification.taskType, preferredLanguage)
    : '';
  if (cacheable && cacheKey) {
    const cached = getCachedValue<MadhuChatResult>(cacheKey);
    if (cached) {
      yield { type: 'status', stage: 'Loaded fast verified response...' };
      yield { type: 'chunk', delta: cached.replyMarkdown };
      const elapsed = Math.max(1, Date.now() - startedAt);
      yield {
        type: 'done',
        result: {
          ...cached,
          timing: {
            ttftMs: elapsed,
            firstSentenceMs: elapsed,
            totalMs: elapsed,
            cacheHit: true,
            streamed: true,
          },
        },
      };
      return;
    }
  }

  // Live data, images, or structured DOCX/XLSX/PPTX artifacts emit progress stages then final payload
  if (
    classification.requiresLiveData ||
    classification.needsStructuredArtifact !== 'none' ||
    classification.taskType === 'image_creator'
  ) {
    const stageLabel = classification.requiresLiveData
      ? `Fetching live sources for ${classification.taskLabel}...`
      : classification.taskType === 'image_creator'
        ? 'Generating AI image...'
        : `Building downloadable ${classification.needsStructuredArtifact.toUpperCase()} document...`;
    yield { type: 'status', stage: stageLabel };
    const fullResult = await generateMadhuResponse(params);
    const totalMs = Math.max(1, Date.now() - startedAt);
    const withTiming: MadhuChatResult = {
      ...fullResult,
      timing: {
        ttftMs: totalMs,
        firstSentenceMs: totalMs,
        totalMs,
        cacheHit: false,
        streamed: true,
      },
    };
    if (withTiming.replyMarkdown) {
      yield { type: 'chunk', delta: withTiming.replyMarkdown };
    }
    yield { type: 'done', result: withTiming };
    return;
  }

  yield { type: 'status', stage: `Routing to ${classification.taskLabel}...` };

  const [approvedHints, interactionInput] = await Promise.all([
    getApprovedBehaviorGuidance().catch(() => [] as string[]),
    Promise.resolve(buildInteractionsInput(prompt, history, attachments, preferredLanguage)),
  ]);
  const approvedHintsBlock =
    approvedHints.length > 0
      ? `\nApproved user response style preferences:\n${approvedHints.map((h) => `- ${h}`).join('\n')}`
      : '';

  const taskDirective =
    actionType === 'continue'
      ? 'Continue seamlessly from where your previous answer stopped without repeating earlier text.'
      : `Detected primary intent: ${classification.taskLabel} (${classification.taskType}).
Respond directly with clean, helpful Markdown right away:
- For Excel: exact formula in a code block, step-by-step explanation, sample table and expected output.
- For Writing/Correction: polished version first, brief notes on improvements if useful.
- For Translation: accurate, natural translation preserving context.
- For Coding: clean runnable code blocks with concise explanation.
- For Reports & Problem Solving: structured headings, practical steps, comparisons.`;

  const configured = getConfiguredGeminiModels();
  const modelRoute = selectFastOrStandardModelOrder(classification, prompt, attachments.length);
  const candidates: string[] = [];
  if (!isModelInCooldown(modelRoute.primaryOverride)) candidates.push(modelRoute.primaryOverride);
  if (
    modelRoute.secondaryOverride &&
    !candidates.includes(modelRoute.secondaryOverride) &&
    !isModelInCooldown(modelRoute.secondaryOverride)
  ) {
    candidates.push(modelRoute.secondaryOverride);
  }
  if (configured.fallbackModel && !candidates.includes(configured.fallbackModel)) {
    candidates.push(configured.fallbackModel);
  }
  if (candidates.length === 0) {
    candidates.push(configured.fallbackModel || modelRoute.primaryOverride);
  }

  const ai = getAiClient();
  const systemInstruction = `${MADHU_CORE_PERSONA}${approvedHintsBlock}\n\n${taskDirective}`;
  let accumulated = '';
  let ttftMs: number | null = null;
  let firstSentenceMs: number | null = null;
  let usedModel = candidates[0];
  let attempts = 0;
  let lastErr: unknown;

  for (let idx = 0; idx < candidates.length; idx++) {
    const candidateModel = candidates[idx];
    attempts = idx + 1;
    usedModel = candidateModel;

    try {
      const thinkingLevelStr: 'minimal' | 'low' | 'medium' =
        candidateModel === 'gemini-3.5-flash-lite'
          ? 'minimal'
          : modelRoute.thinkingLevel === ThinkingLevel.MEDIUM
            ? 'medium'
            : 'low';

      const stream = await ai.interactions.create(
        {
          model: candidateModel,
          input: interactionInput,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: thinkingLevelStr },
          stream: true,
          store: false,
        },
        { maxRetries: 0, timeout: 18000 }
      );

      for await (const event of stream) {
        if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
          const delta = event.delta.text;
          if (ttftMs === null) {
            ttftMs = Math.max(1, Date.now() - startedAt);
          }
          accumulated += delta;
          if (firstSentenceMs === null && /[.!?।\n]/.test(accumulated) && accumulated.trim().length >= 12) {
            firstSentenceMs = Math.max(1, Date.now() - startedAt);
          }
          yield { type: 'chunk', delta };
        }
      }
      if (accumulated.length > 0) {
        break;
      }
    } catch (err) {
      lastErr = err;
      const classified = classifyGeminiError(err);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (
        candidateModel !== configured.fallbackModel &&
        (classified.category === 'QUOTA_EXCEEDED' ||
          (classified.category === 'RATE_LIMIT_429' &&
            /per\s*day|rate limit|limit:\s*0|quota/i.test(rawMsg)) ||
          classified.category === 'TIMEOUT')
      ) {
        markModelCooldown(candidateModel, 5 * 60_000);
      }
      const canTryNext =
        accumulated.length === 0 &&
        idx < candidates.length - 1 &&
        (classified.retryable ||
          classified.category === 'MODEL_NOT_FOUND' ||
          classified.category === 'QUOTA_EXCEEDED');
      if (canTryNext) {
        console.warn(
          `[Madhu Gemini Stream] Switching from "${candidateModel}" (${classified.category}) to fallback "${candidates[idx + 1]}".`
        );
        continue;
      }
      if (accumulated.length === 0) {
        throw err;
      }
      break;
    }
  }

  if (!accumulated && lastErr) {
    throw lastErr;
  }

  const totalMs = Math.max(1, Date.now() - startedAt);
  const finalMarkdown =
    accumulated.trim() || 'I processed your request, though no text output was returned. Please try rephrasing.';

  const finalResult: MadhuChatResult = {
    taskType: classification.taskType,
    taskLabel: classification.taskLabel,
    suggestedTitle: prompt.slice(0, 56).trim() || 'New Conversation',
    replyMarkdown: finalMarkdown,
    modelMeta: {
      primaryModel: configured.primaryModel,
      modelUsed: usedModel,
      fallbackUsed: usedModel !== configured.primaryModel,
      attempts,
    },
    timing: {
      ttftMs: ttftMs ?? totalMs,
      firstSentenceMs: firstSentenceMs ?? totalMs,
      totalMs,
      cacheHit: false,
      streamed: true,
    },
  };

  if (cacheable && cacheKey && finalMarkdown) {
    setCachedValue(cacheKey, finalResult, 180_000);
  }

  yield { type: 'done', result: finalResult };
}

export async function translateTextWithMadhu(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<{ translated: string; modelMeta: ModelExecutionMeta }> {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }
  const tone = params.tone || 'professional';
  const configured = getConfiguredGeminiModels();
  const translatePrimary = configured.fallbackModel || configured.primaryModel;
  const { response, meta } = await generateTextResilient(
    {
      contents: `Translate the following text into ${params.targetLanguage} using a ${tone} tone. Preserve all Markdown formatting, code blocks, and meaning accurately.\n\n---\n${params.text}`,
      config: {
        systemInstruction:
          'You are Madhu Translation Engine. Return only the translated content accurately, preserving Markdown structure.',
        ...(translatePrimary !== 'gemini-3.5-flash-lite'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    },
    {
      primaryModel: translatePrimary,
      fallbackModel:
        translatePrimary !== configured.primaryModel
          ? configured.primaryModel
          : configured.fallbackModel,
    }
  );
  return {
    translated: (response.text ?? '').trim(),
    modelMeta: meta,
  };
}

export async function generateImageWithMadhu(params: {
  prompt: string;
  aspectRatio?: string;
}): Promise<{
  available: boolean;
  imageDataUrl?: string;
  message: string;
  requiresPaidKey?: boolean;
  modelUsed?: string;
}> {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    return {
      available: false,
      message: 'GEMINI_API_KEY is not configured on the server.',
    };
  }

  const allowedRatios = new Set(['1:1', '3:4', '4:3', '9:16', '16:9']);
  const ratio = allowedRatios.has(params.aspectRatio || '') ? params.aspectRatio! : '1:1';
  const imageModel = 'gemini-3.1-flash-lite-image';

  try {
    const ai = getAiClient();
    let response: GenerateContentResponse | undefined;
    let lastErr: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await ai.models.generateContent({
          model: imageModel,
          contents: {
            parts: [{ text: params.prompt }],
          },
          config: {
            imageConfig: {
              aspectRatio: ratio,
            },
          },
        });
        break;
      } catch (err) {
        lastErr = err;
        const classified = classifyGeminiError(err);
        if (!classified.retryable || attempt === 2) {
          throw err;
        }
        await sleep(computeBackoffWithJitterMs(attempt));
      }
    }

    for (const part of response?.candidates?.[0]?.content?.parts ?? []) {
      if (part.thought) continue;
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType ?? 'image/png';
        return {
          available: true,
          imageDataUrl: `data:${mime};base64,${part.inlineData.data}`,
          message: 'Image generated successfully.',
          modelUsed: imageModel,
        };
      }
    }

    if (lastErr) throw lastErr;

    return {
      available: false,
      message: 'The image model did not return image bytes for this prompt.',
      modelUsed: imageModel,
    };
  } catch (err) {
    const classified = classifyGeminiError(err);
    const isTierOrQuota =
      classified.category === 'QUOTA_EXCEEDED' ||
      classified.category === 'RATE_LIMIT_429' ||
      classified.category === 'PERMISSION_ERROR' ||
      (err instanceof Error &&
        (err.message.toLowerCase().includes('billing') ||
          err.message.toLowerCase().includes('paid')));

    return {
      available: false,
      requiresPaidKey: isTierOrQuota,
      modelUsed: imageModel,
      message: isTierOrQuota
        ? 'AI image generation requires a billing-enabled Gemini API tier. All text tools remain active, and you can design and export PNG banners in the Creative Studio below.'
        : classified.cleanMessage,
    };
  }
}
