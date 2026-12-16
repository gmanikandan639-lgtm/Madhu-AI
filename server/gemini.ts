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
import { fetchLiveWeatherData, type LiveWeatherCard } from './services/weatherService.ts';
import {
  fetchLiveCurrencyConversion,
  parseCurrencyQuery,
  type LiveCurrencyCard,
} from './services/financeService.ts';
import {
  runGoogleSearchGroundedQuery,
  type GroundingPayload,
} from './services/webSearchService.ts';

let cachedAiClient: GoogleGenAI | null = null;
let cachedAiKey: string | undefined;

export const DEFAULT_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

// Supported text models per @google/genai SDK guidelines
const SUPPORTED_TEXT_MODELS = new Set([
  'gemini-4-hydrogen',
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
        timeout: 20000,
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
  | 'UNAVAILABLE_503'
  | 'INTERNAL_500'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'CONFIG_ERROR'
  | 'PERMISSION_ERROR'
  | 'INVALID_REQUEST'
  | 'MODEL_NOT_FOUND'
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

export type GeneratedArtifactSpec = GeneratedDocxSpec | GeneratedXlsxSpec | GeneratedPptxSpec;

export interface ModelExecutionMeta {
  primaryModel: string;
  modelUsed: string;
  fallbackUsed: boolean;
  attempts: number;
}

export interface LiveDataBundle {
  cricketCard?: LiveCricketCard;
  weatherCard?: LiveWeatherCard;
  currencyCard?: LiveCurrencyCard;
  cricketNotice?: string;
}

export interface MadhuChatResult {
  taskType: MadhuTaskType;
  taskLabel: string;
  replyMarkdown: string;
  suggestedTitle: string;
  artifact?: GeneratedArtifactSpec;
  modelMeta?: ModelExecutionMeta;
  grounding?: GroundingPayload;
  liveData?: LiveDataBundle;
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

  const errObj = (err && typeof err === 'object' ? err : {}) as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  };
  const rawMessage = err instanceof Error ? err.message : String(err);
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

  // Retryable errors — 429, 503, 500, 504/timeout, network
  if (upper.includes('RESOURCE_EXHAUSTED') || numericStatus === 429 || rawMessage.includes('429')) {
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
    if (model !== primaryModel && requestForModel.config && 'thinkingConfig' in requestForModel.config) {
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
      return {
        response,
        meta: {
          primaryModel,
          modelUsed: model,
          fallbackUsed,
          attempts: i + 1,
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
        classified.category === 'RATE_LIMIT_429' &&
        (rawMsg.includes('PerDay') || rawMsg.includes('limit: 0'))
      ) {
        markModelCooldown(primaryModel, 5 * 60_000);
      }

      const canFallbackFromNotFound =
        classified.category === 'MODEL_NOT_FOUND' &&
        model === primaryModel &&
        Boolean(fallbackModel) &&
        i < attemptPlan.length - 1;

      // Do not retry permanent configuration, permission, or invalid request errors
      if (!classified.retryable && !canFallbackFromNotFound) {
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
        model === primaryModel && fallbackModel && classified.category === 'RATE_LIMIT_429'
          ? 150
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

export async function generateMadhuResponse(params: {
  prompt: string;
  history: ChatTurn[];
  attachments: ParsedAttachment[];
  classification: TaskClassification;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
}): Promise<MadhuChatResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }

  const { prompt, history, attachments, classification, preferredLanguage, actionType } = params;
  const contents = buildContentsParts(prompt, history, attachments, preferredLanguage);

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

  // LIVE DATA & REAL-TIME RESEARCH ORCHESTRATION (Two-stage compatible calls)
  const historyTranscript =
    history.length > 0
      ? history
          .slice(-6)
          .map((t) => `${t.role === 'user' ? 'User' : 'Madhu'}: ${t.content.slice(0, 1200)}`)
          .join('\n')
      : undefined;

  if (classification.requiresLiveData && actionType !== 'continue') {
    // 1) LIVE WEATHER (Open-Meteo + Gemini summary)
    if (classification.taskType === 'live_weather') {
      try {
        const weatherCard = await fetchLiveWeatherData(prompt);
        const { response, meta } = await generateTextResilient({
          contents: [
            {
              text: `User Weather Question: ${prompt}

Verified Live Weather Data (retrieved at ${weatherCard.lastUpdatedIso} from ${weatherCard.providerName}):
${JSON.stringify(weatherCard, null, 2)}

Instructions:
- Summarize current temperature, feels-like, condition, humidity, wind, precipitation, rain probability, and any advisory cleanly using headings and a compact 4-day forecast Markdown table.
- Match the user's language (${preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : 'same language as prompt'}).
- Rely strictly on the retrieved figures above.`,
            },
          ],
          config: {
            systemInstruction: `${MADHU_CORE_PERSONA}
You are presenting verified real-time weather retrieved from Open-Meteo. Never invent temperatures or forecast rows.`,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        return {
          taskType: 'live_weather',
          taskLabel: classification.taskLabel,
          suggestedTitle: `${weatherCard.locationName} Weather`,
          replyMarkdown: (response.text ?? '').trim() || `Current weather in **${weatherCard.locationName}**: **${weatherCard.temperatureC}°C**, ${weatherCard.condition}, Humidity ${weatherCard.humidityPct}%.`,
          modelMeta: meta,
          liveData: { weatherCard },
          grounding: {
            searchEngine: 'open_meteo',
            retrievedAtIso: weatherCard.lastUpdatedIso,
            sources: [
              {
                title: weatherCard.providerName,
                url: weatherCard.sourceUrl,
                domain: 'open-meteo.com',
              },
            ],
            searchQueries: [],
            searchSuggestions: [],
          },
        };
      } catch {
        // Fallback to Google Search grounding if Open-Meteo geocoding could not resolve location
        const grounded = await runGoogleSearchGroundedQuery({
          prompt,
          historyTranscript,
          preferredLanguage,
          domainFocus: 'research',
        });
        return {
          taskType: 'live_weather',
          taskLabel: classification.taskLabel,
          suggestedTitle: prompt.slice(0, 56) || 'Weather Forecast',
          replyMarkdown: grounded.replyMarkdown,
          grounding: grounded.grounding,
          modelMeta: grounded.modelMeta,
        };
      }
    }

    // 2) LIVE FINANCE & CURRENCY CONVERSION
    if (classification.taskType === 'live_finance') {
      const currencyQuery = parseCurrencyQuery(prompt);
      if (currencyQuery) {
        const currencyCard = await fetchLiveCurrencyConversion(currencyQuery);
        const { response, meta } = await generateTextResilient({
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
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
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
        const { response, meta } = await generateTextResilient({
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
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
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

  // Standard rich intelligence mode
  const taskDirective =
    actionType === 'continue'
      ? 'Continue seamlessly from where your previous answer stopped without repeating earlier text.'
      : `Detected primary intent: ${classification.taskLabel} (${classification.taskType}). Respond using your best capability for this task:
- For Excel: give exact formula in a code block, explain step by step, provide a Markdown sample input table and expected output.
- For Writing/Correction: show the polished/corrected version clearly first, then list brief notes on key improvements if helpful.
- For Translation: deliver an accurate, natural translation preserving context, and offer tone variants if useful.
- For Reports: use executive Markdown formatting with headings, key metrics table, findings, and recommendations.
- For Problem Solving: root causes, step-by-step fix, alternative approaches, and risks.
- For Coding: clean, runnable code blocks with clear explanation.
- For PDF editing requests (merge/split/rotate/delete/reorder/annotate): explain how to use Madhu's built-in **PDF Studio** tab in the sidebar to edit and download the real modified PDF.`;

  const { response, meta } = await generateTextResilient({
    contents,
    config: {
      systemInstruction: `${MADHU_CORE_PERSONA}

${taskDirective}

On the very first line of your output, include ONLY a compact routing tag in this exact format:
<!--TASK:${classification.taskType}|${classification.taskLabel}|Short 3-6 word chat title-->
Then immediately provide your complete, well-formatted Markdown response on the following lines.`,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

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

  return {
    taskType,
    taskLabel,
    suggestedTitle,
    replyMarkdown:
      replyMarkdown || 'I processed your request, though no text output was returned. Please try rephrasing.',
    modelMeta: meta,
  };
}

export async function translateTextWithMadhu(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<{ translated: string; modelMeta: ModelExecutionMeta }> {
  if (!process.env.GEMINI_API_KEY) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }
  const tone = params.tone || 'professional';
  const { response, meta } = await generateTextResilient({
    contents: `Translate the following text into ${params.targetLanguage} using a ${tone} tone. Preserve all Markdown formatting, code blocks, and meaning accurately.\n\n---\n${params.text}`,
    config: {
      systemInstruction:
        'You are Madhu Translation Engine. Return only the translated content accurately, preserving Markdown structure.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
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
  if (!process.env.GEMINI_API_KEY) {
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
