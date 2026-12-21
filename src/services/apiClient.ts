import type { GeneratedArtifactSpec } from './documentGenerator';
import { getOptionalFirebaseIdToken } from './firebase';

export interface UsageInfo {
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  limitEnabled?: boolean;
  resetTimezone?: string;
  nextResetIso?: string;
  dayKey?: string;
  isAnonymous?: boolean;
  isAdmin?: boolean;
  isGuest?: boolean;
  unlimited?: boolean;
  blocked?: boolean;
  blockedUntilMs?: number | null;
  visitorIdPreview?: string | null;
}

export interface ModelExecutionMeta {
  primaryModel: string;
  modelUsed: string;
  fallbackUsed: boolean;
  attempts: number;
}

export interface GroundedSourceLink {
  title: string;
  url: string;
  domain: string;
}

export interface SearchSuggestionItem {
  label: string;
  url: string;
}

export interface GroundingPayload {
  searchEngine: 'google_search' | 'live_web_feeds' | 'open_meteo' | 'exchange_rate_api' | 'cricapi';
  retrievedAtIso: string;
  sources: GroundedSourceLink[];
  searchQueries: string[];
  searchSuggestions: SearchSuggestionItem[];
}

export interface CricketBatterRow {
  name: string;
  dismissal: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: string;
}

export interface CricketBowlerRow {
  name: string;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: string;
}

export interface CricketInningsScore {
  inning: string;
  runs: number;
  wickets: number;
  overs: number | string;
  runRate?: string;
  batters?: CricketBatterRow[];
  bowlers?: CricketBowlerRow[];
}

export interface LiveCricketCard {
  providerConfigured: boolean;
  providerName: string;
  matchId?: string;
  name: string;
  matchType?: string;
  status: string;
  venue?: string;
  dateTimeGMT?: string;
  matchStarted?: boolean;
  matchEnded?: boolean;
  isLive: boolean;
  teams?: string[];
  innings: CricketInningsScore[];
  upcomingFixtures?: Array<{
    name: string;
    matchType?: string;
    dateTimeGMT?: string;
    venue?: string;
    status: string;
  }>;
  lastUpdatedIso: string;
  sourceUrl?: string;
  note?: string;
}

export interface LiveWeatherCard {
  locationName: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  temperatureC: number;
  feelsLikeC: number;
  humidityPct: number;
  windKmh: number;
  precipitationMm: number;
  rainChanceTodayPct?: number;
  condition: string;
  advisory?: string;
  dailyForecast: Array<{
    date: string;
    condition: string;
    minC: number;
    maxC: number;
    rainProbPct: number;
  }>;
  providerName: string;
  sourceUrl: string;
  observationTime?: string;
  lastUpdatedIso: string;
}

export interface LiveCurrencyCard {
  amount: number;
  fromCurrency: string;
  toCurrency: string;
  rate: number;
  convertedAmount: number;
  rateDate: string;
  providerName: string;
  secondaryRateNote?: string;
  sourceUrl: string;
  lastUpdatedIso: string;
}

export interface LiveDataBundle {
  cricketCard?: LiveCricketCard;
  weatherCard?: LiveWeatherCard;
  currencyCard?: LiveCurrencyCard;
  cricketNotice?: string;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  runtime?: 'vercel' | 'node';
  accessMode: 'public';
  geminiConfigured: boolean;
  models?: {
    primaryModel: string;
    fallbackModel: string | null;
  };
  modelHealth?: {
    cooldownModels: string[];
    groundingInCooldown: boolean;
  };
  concurrency?: {
    active: number;
    queued: number;
    maxConcurrent: number;
    maxQueue: number;
  };
  liveCapabilities?: {
    googleSearchGrounding: boolean;
    liveWeather: string;
    liveWebSearch?: string;
    liveCurrency: string;
    liveCricketApiConfigured: boolean;
  };
  firebaseProjectId: string;
  firebaseAdminConfigured?: boolean;
  firebaseAdminStatus?: string;
  tokenVerificationReady?: boolean;
  maxFileSizeMb: number;
}

export interface GeneratedImagePayload {
  dataUrl: string;
  prompt: string;
  aspectRatio: string;
  modelUsed?: string;
}

export interface ResponseTimingMeta {
  ttftMs: number;
  firstSentenceMs: number | null;
  totalMs: number;
  cacheHit: boolean;
  streamed: boolean;
}

export interface ChatApiResponse {
  taskType: string;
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
  attachments?: Array<{
    filename: string;
    extension: string;
    sizeBytes: number;
    summaryInfo: string;
  }>;
  usage: UsageInfo;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly errorCode: string;
  readonly retryAfterSec?: number;

  constructor(
    message: string,
    opts: {
      status: number;
      retryable: boolean;
      errorCode?: string;
      retryAfterSec?: number;
    }
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = opts.status;
    this.retryable = opts.retryable;
    this.errorCode = opts.errorCode || 'REQUEST_FAILED';
    this.retryAfterSec = opts.retryAfterSec;
  }
}

export function getErrorCategoryLabel(errorCode?: string): string {
  switch (errorCode) {
    case 'QUOTA_EXCEEDED':
      return 'Quota Exceeded';
    case 'RATE_LIMIT_429':
      return 'Rate Limit';
    case 'PUBLIC_QUOTA_EXCEEDED':
      return 'Usage Limit';
    case 'DUPLICATE_REQUEST':
      return 'Duplicate Request';
    case 'TIMEOUT':
      return 'Timeout';
    case 'UNAVAILABLE_503':
    case 'INTERNAL_500':
    case 'CONCURRENCY_BUSY':
      return 'Service Busy';
    case 'INCOMPLETE_STREAM':
    case 'STREAM_ERROR':
      return 'Stream Interrupted';
    case 'NETWORK_ERROR':
    case 'NETWORK':
      return 'Network Error';
    case 'CONFIG_ERROR':
      return 'Configuration Error';
    case 'PERMISSION_ERROR':
      return 'Permission Denied';
    case 'MODEL_NOT_FOUND':
      return 'Model Unavailable';
    case 'LIVE_PROVIDER_ERROR':
      return 'Live Data Error';
    case 'INVALID_FILE':
    case 'INVALID_REQUEST':
    case 'MISSING_INPUT':
    case 'PROMPT_TOO_LONG':
      return 'Invalid Request';
    default:
      return errorCode && errorCode.startsWith('HTTP_') ? `Request Error (${errorCode.slice(5)})` : 'Service Notice';
  }
}

interface ApiEnvelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
  error?: string;
  retryable?: boolean;
  errorCode?: string;
  retryAfterSec?: number;
}

const API_BASE = (
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || ''
).replace(/\/$/, '');

function buildApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

export async function safeFetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(buildApiUrl(path), init);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiRequestError(
      'Unable to connect to the server. Please check your connection and try again.',
      {
        status: 0,
        retryable: true,
        errorCode: 'NETWORK_ERROR',
      }
    );
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    throw new ApiRequestError('Unable to read the server response. Please try again.', {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429,
      errorCode: 'READ_FAILED',
    });
  }

  const trimmed = rawText.trim();

  if (!trimmed) {
    throw new ApiRequestError('The server returned an empty response. Please try again.', {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429 || res.status === 0,
      errorCode: 'EMPTY_RESPONSE',
    });
  }

  const looksLikeJson =
    contentType.includes('application/json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (!looksLikeJson) {
    throw new ApiRequestError(
      'The service is temporarily unavailable. Please wait a moment and try again.',
      {
        status: res.status,
        retryable: res.status >= 500 || res.status === 429,
        errorCode: 'UNEXPECTED_RESPONSE',
      }
    );
  }

  let parsed: ApiEnvelope<T> & Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as ApiEnvelope<T> & Record<string, unknown>;
  } catch {
    throw new ApiRequestError('Received an unreadable response from the server. Please try again.', {
      status: res.status,
      retryable: res.status >= 500,
      errorCode: 'INVALID_JSON',
    });
  }

  if (!res.ok || parsed.success === false) {
    const errMsg =
      (typeof parsed.error === 'string' && parsed.error) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      'Unable to complete your request right now. Please try again.';
    const retryAfterHeader = Number(res.headers.get('retry-after'));
    const retryAfterSec =
      typeof parsed.retryAfterSec === 'number'
        ? parsed.retryAfterSec
        : Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? retryAfterHeader
          : undefined;
    const isRetryable =
      typeof parsed.retryable === 'boolean'
        ? parsed.retryable
        : res.status === 429 || res.status === 503 || res.status === 504 || res.status === 500;

    throw new ApiRequestError(errMsg, {
      status: res.status,
      retryable: isRetryable,
      errorCode: typeof parsed.errorCode === 'string' ? parsed.errorCode : `HTTP_${res.status}`,
      retryAfterSec,
    });
  }

  if (parsed.success === true && 'data' in parsed && parsed.data !== undefined) {
    return parsed.data;
  }

  return parsed as unknown as T;
}

export async function fetchHealthApi(): Promise<HealthResponse> {
  return safeFetchJson<HealthResponse>('/api/health');
}

export async function fetchServerUsage(): Promise<UsageInfo> {
  const idToken = await getOptionalFirebaseIdToken();
  return safeFetchJson<UsageInfo>('/api/usage', {
    headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
  });
}

export async function sendChatRequest(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  files?: File[];
  mode?: string;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
  isStreamFallback?: boolean;
  idempotencyKey?: string;
  signal?: AbortSignal;
}): Promise<ChatApiResponse> {
  const formData = new FormData();
  formData.append('prompt', params.prompt);
  formData.append('history', JSON.stringify(params.history));
  formData.append('mode', params.mode || 'auto');
  formData.append('preferredLanguage', params.preferredLanguage || 'Auto');
  formData.append('actionType', params.actionType || 'normal');

  for (const f of params.files || []) {
    formData.append('files', f);
  }

  const headers: Record<string, string> = {};
  if (params.isStreamFallback) {
    headers['x-stream-fallback'] = '1';
  }
  if (params.idempotencyKey) {
    headers['x-idempotency-key'] = params.idempotencyKey;
  }
  const idToken = await getOptionalFirebaseIdToken();
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  return safeFetchJson<ChatApiResponse>('/api/chat', {
    method: 'POST',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: formData,
    signal: params.signal,
  });
}

export async function sendChatStreamRequest(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  files?: File[];
  mode?: string;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
  idempotencyKey?: string;
  signal?: AbortSignal;
  onStatus?: (stage: string) => void;
  onChunk?: (delta: string) => void;
}): Promise<ChatApiResponse> {
  const formData = new FormData();
  formData.append('prompt', params.prompt);
  formData.append('history', JSON.stringify(params.history));
  formData.append('mode', params.mode || 'auto');
  formData.append('preferredLanguage', params.preferredLanguage || 'Auto');
  formData.append('actionType', params.actionType || 'normal');
  for (const f of params.files || []) {
    formData.append('files', f);
  }

  const streamHeaders: Record<string, string> = {};
  if (params.idempotencyKey) {
    streamHeaders['x-idempotency-key'] = params.idempotencyKey;
  }
  const idToken = await getOptionalFirebaseIdToken();
  if (idToken) {
    streamHeaders.Authorization = `Bearer ${idToken}`;
  }

  let res: Response;
  try {
    res = await fetch(buildApiUrl('/api/chat/stream'), {
      method: 'POST',
      headers: Object.keys(streamHeaders).length > 0 ? streamHeaders : undefined,
      body: formData,
      signal: params.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    throw new ApiRequestError(
      'Unable to connect to the server. Please check your connection and try again.',
      { status: 0, retryable: true, errorCode: 'NETWORK_ERROR' }
    );
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || !ctype.includes('text/event-stream') || !res.body) {
    const fallbackText = await res.text().catch(() => '');
    let errMsg =
      res.status >= 500
        ? 'The streaming service was temporarily interrupted. Retrying automatically...'
        : 'Unable to complete the request.';
    let retryable = res.status >= 500 || res.status === 429 || res.status === 404;
    let errorCode = `HTTP_${res.status}`;
    let retryAfterSec: number | undefined;
    try {
      const parsed = JSON.parse(fallbackText) as {
        error?: string;
        message?: string;
        retryable?: boolean;
        errorCode?: string;
        retryAfterSec?: number;
      };
      if (parsed.error || parsed.message) errMsg = parsed.error || parsed.message || errMsg;
      if (typeof parsed.retryable === 'boolean') retryable = parsed.retryable;
      if (parsed.errorCode) errorCode = parsed.errorCode;
      if (typeof parsed.retryAfterSec === 'number') retryAfterSec = parsed.retryAfterSec;
    } catch {
      // Non-JSON proxy or gateway page (e.g., 502/504 HTML)
    }
    throw new ApiRequestError(errMsg, {
      status: res.status,
      retryable,
      errorCode,
      retryAfterSec,
    });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: ChatApiResponse | null = null;
  let chunkCount = 0;

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataParts.push(line.slice(5).trimStart());
      }
    }
    if (dataParts.length === 0) return;
    const rawJson = dataParts.join('\n').trim();
    if (!rawJson) return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === 'status' && typeof parsed.stage === 'string') {
      params.onStatus?.(parsed.stage);
    } else if (eventName === 'chunk' && typeof parsed.delta === 'string') {
      chunkCount += 1;
      params.onChunk?.(parsed.delta);
    } else if (eventName === 'done') {
      finalResult = parsed as unknown as ChatApiResponse;
    } else if (eventName === 'error') {
      const httpStatus = typeof parsed.httpStatus === 'number' ? parsed.httpStatus : 503;
      throw new ApiRequestError(
        typeof parsed.message === 'string'
          ? parsed.message
          : 'The AI stream was interrupted before completion.',
        {
          status: httpStatus,
          retryable: Boolean(parsed.retryable ?? true),
          errorCode: typeof parsed.errorCode === 'string' ? parsed.errorCode : 'STREAM_ERROR',
          retryAfterSec: typeof parsed.retryAfterSec === 'number' ? parsed.retryAfterSec : undefined,
        }
      );
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        const trailing = decoder.decode();
        if (trailing) {
          buffer += trailing.replace(/\r\n/g, '\n');
        }
        break;
      }
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let sepIdx = buffer.indexOf('\n\n');
      while (sepIdx !== -1) {
        const block = buffer.slice(0, sepIdx).trim();
        buffer = buffer.slice(sepIdx + 2);
        if (block) dispatchBlock(block);
        sepIdx = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) {
      dispatchBlock(buffer.trim());
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore reader cleanup error
    }
  }

  if (!finalResult) {
    throw new ApiRequestError(
      chunkCount > 0
        ? 'The streamed response ended early due to a network or server interruption. Click Retry to complete it.'
        : 'Stream ended before any response arrived. Attempting fallback...',
      {
        status: 503,
        retryable: true,
        errorCode: 'INCOMPLETE_STREAM',
      }
    );
  }
  return finalResult;
}

export async function translateResponseApi(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<{ translated: string; modelMeta?: ModelExecutionMeta; usage: UsageInfo }> {
  const idToken = await getOptionalFirebaseIdToken();
  return safeFetchJson<{ translated: string; modelMeta?: ModelExecutionMeta; usage: UsageInfo }>(
    '/api/translate',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(params),
    }
  );
}

export async function analyzeFileApi(file: File, prompt?: string) {
  const fd = new FormData();
  fd.append('file', file);
  if (prompt) fd.append('prompt', prompt);
  const idToken = await getOptionalFirebaseIdToken();
  return safeFetchJson<{
    file: {
      filename: string;
      extension: string;
      sizeBytes: number;
      summaryInfo: string;
      extractedPreview: string;
    };
    analysis: string;
    modelMeta?: ModelExecutionMeta;
    usage: UsageInfo;
  }>('/api/analyze-file', {
    method: 'POST',
    headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
    body: fd,
  });
}

export async function generateImageApi(prompt: string, aspectRatio: string) {
  const idToken = await getOptionalFirebaseIdToken();
  return safeFetchJson<{
    available: boolean;
    imageDataUrl?: string;
    message: string;
    requiresPaidKey?: boolean;
    modelUsed?: string;
    usage?: UsageInfo;
  }>('/api/image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify({ prompt, aspectRatio }),
  });
}

export async function fetchLiveCricketRefreshApi(params: {
  q?: string;
  matchId?: string;
  refresh?: boolean;
}): Promise<{
  configured: boolean;
  card?: LiveCricketCard;
  error?: string;
}> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.matchId) qs.set('matchId', params.matchId);
  if (params.refresh) qs.set('refresh', '1');
  const query = qs.toString();
  return safeFetchJson<{
    configured: boolean;
    card?: LiveCricketCard;
    error?: string;
  }>(`/api/live/cricket${query ? `?${query}` : ''}`);
}

export interface DailyDiscoveryItem {
  id: string;
  dateKey: string;
  category: string;
  title: string;
  summary: string;
  verificationStatus: 'verified_fact' | 'developing_report' | 'expert_opinion' | 'uncertain';
  sourceName: string;
  sourceUrl: string;
  publishedAt: string;
  retrievedAtIso: string;
}

export interface DailyDiscoveriesBundle {
  dateKey: string;
  digest: {
    id: string;
    dateKey: string;
    headline: string;
    digestMarkdown: string;
    itemCount: number;
    generatedAtIso: string;
  } | null;
  items: DailyDiscoveryItem[];
  lastRunIso: string | null;
  nextScheduledIso: string | null;
  persistedIn: 'firestore' | 'server_store';
}

export async function fetchDailyDiscoveriesApi(): Promise<DailyDiscoveriesBundle> {
  return safeFetchJson<DailyDiscoveriesBundle>('/api/discoveries');
}

export async function triggerDailyResearchApi(bearerToken: string): Promise<DailyDiscoveriesBundle> {
  return safeFetchJson<DailyDiscoveriesBundle>('/api/cron/daily-research', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
    },
  });
}

export interface SuggestionItem {
  id: string;
  uid: string;
  userEmail?: string;
  suggestion: string;
  category: string;
  summary: string;
  status: 'pending' | 'approved' | 'rejected' | 'implemented';
  adminNote?: string;
  approvedRoutingHint?: string;
  reviewedBy?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export async function submitSuggestionApi(
  suggestion: string,
  bearerToken?: string | null
): Promise<{ record: SuggestionItem; persistedIn: 'firestore' | 'server_store' }> {
  return safeFetchJson<{ record: SuggestionItem; persistedIn: 'firestore' | 'server_store' }>(
    '/api/suggestions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
      },
      body: JSON.stringify({ suggestion }),
    }
  );
}

export async function fetchMySuggestionsApi(
  bearerToken?: string | null
): Promise<{ items: SuggestionItem[]; authenticated: boolean }> {
  return safeFetchJson<{ items: SuggestionItem[]; authenticated: boolean }>(
    '/api/suggestions/mine',
    {
      headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined,
    }
  );
}

export async function fetchAdminSuggestionsApi(
  bearerToken: string,
  status?: string
): Promise<{ items: SuggestionItem[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return safeFetchJson<{ items: SuggestionItem[] }>(`/api/admin/suggestions${qs}`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function reviewAdminSuggestionApi(
  id: string,
  payload: {
    status: 'pending' | 'approved' | 'rejected' | 'implemented';
    adminNote?: string;
    approvedRoutingHint?: string;
  },
  bearerToken: string
): Promise<{ item: SuggestionItem }> {
  return safeFetchJson<{ item: SuggestionItem }>(
    `/api/admin/suggestions/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(payload),
    }
  );
}

export interface PerformanceMetricsSummary {
  sampleCount: number;
  successCount: number;
  errorCount: number;
  timeoutCount: number;
  errorRatePct: number;
  cacheHitCount: number;
  avgTtftMs: number | null;
  avgFirstSentenceMs: number | null;
  avgTotalMs: number | null;
  modelBreakdown: Record<string, number>;
}

export async function fetchPerformanceMetricsApi(): Promise<PerformanceMetricsSummary> {
  return safeFetchJson<PerformanceMetricsSummary>('/api/metrics');
}

export interface RbiNewsItem {
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
  category: 'Press Release' | 'Notification';
  sourceName: string;
}

export interface RbiNewsBundle {
  available: boolean;
  sourceUrl: string;
  sourceName: string;
  retrievedAtIso: string;
  items: RbiNewsItem[];
  message?: string;
}

export async function fetchRbiLatestNewsApi(refresh = false): Promise<RbiNewsBundle> {
  const qs = refresh ? '?refresh=1' : '';
  return safeFetchJson<RbiNewsBundle>(`/api/rbi-news${qs}`);
}

export interface QuotaSettings {
  limitEnabled: boolean;
  defaultDailyLimit: number;
  resetTimezone: string;
  updatedBy: string;
  updatedAtIso: string;
}

export interface DailyStatsSummary {
  dayKey: string;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  adminRequests: number;
  activeVisitors: number;
  visitorsAtLimit: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminDashboardMetrics {
  dayKey: string;
  resetTimezone: string;
  nextResetIso: string;
  settings: QuotaSettings;
  persistedIn: 'firestore' | 'memory';
  totalPublicVisitors: number;
  totalRequestsToday: number;
  successfulRequestsToday: number;
  failedRequestsToday: number;
  adminRequestsToday: number;
  activeVisitorsToday: number;
  visitorsAtLimitToday: number;
  averageRequestsPerVisitor: number;
  geminiTokensToday: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    billingEstimateNote: string;
  };
  dailyTrend: DailyStatsSummary[];
  monthlySummary: Array<{
    monthKey: string;
    totalRequests: number;
    successfulRequests: number;
    failedRequests: number;
    adminRequests: number;
    totalTokens: number;
  }>;
}

export interface VisitorUsageSummaryItem {
  uid: string;
  visitorType: 'anonymous' | 'signed_in' | 'ip_session';
  dayKey: string;
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  failedToday: number;
  totalLifetimeRequests: number;
  totalTokens: number;
  blocked: boolean;
  blockedUntilMs: number | null;
  blockReason: string | null;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  ipHashPrefix: string;
}

export interface VisitorDailyHistoryRow {
  dayKey: string;
  successfulCount: number;
  failedCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminAuditLogEntry {
  id: string;
  action: string;
  actorUid: string;
  actorEmail: string;
  targetUid?: string;
  details: string;
  createdAtMs: number;
  createdAtIso: string;
}

export async function verifyAdminMeApi(bearerToken: string): Promise<{
  uid: string;
  email: string;
  isAdmin: boolean;
}> {
  return safeFetchJson<{ uid: string; email: string; isAdmin: boolean }>('/api/admin/me', {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function fetchAdminDashboardApi(bearerToken: string): Promise<AdminDashboardMetrics> {
  return safeFetchJson<AdminDashboardMetrics>('/api/admin/dashboard', {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function fetchAdminVisitorsApi(
  bearerToken: string,
  q?: string
): Promise<{ items: VisitorUsageSummaryItem[] }> {
  const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  return safeFetchJson<{ items: VisitorUsageSummaryItem[] }>(`/api/admin/visitors${qs}`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function fetchAdminVisitorDetailApi(
  bearerToken: string,
  uid: string
): Promise<{ visitor: VisitorUsageSummaryItem; history: VisitorDailyHistoryRow[] }> {
  return safeFetchJson<{ visitor: VisitorUsageSummaryItem; history: VisitorDailyHistoryRow[] }>(
    `/api/admin/visitors/${encodeURIComponent(uid)}`,
    { headers: { Authorization: `Bearer ${bearerToken}` } }
  );
}

export async function resetAdminVisitorQuotaApi(
  bearerToken: string,
  uid: string
): Promise<{ resetDayKey: string }> {
  return safeFetchJson<{ resetDayKey: string }>(
    `/api/admin/visitors/${encodeURIComponent(uid)}/reset`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearerToken}` },
    }
  );
}

export async function blockAdminVisitorApi(
  bearerToken: string,
  uid: string,
  payload: { blocked: boolean; durationHours?: number; reason?: string }
): Promise<{ blocked: boolean; blockedUntilMs: number | null }> {
  return safeFetchJson<{ blocked: boolean; blockedUntilMs: number | null }>(
    `/api/admin/visitors/${encodeURIComponent(uid)}/block`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchAdminSettingsApi(bearerToken: string): Promise<{ settings: QuotaSettings }> {
  return safeFetchJson<{ settings: QuotaSettings }>('/api/admin/settings', {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function updateAdminSettingsApi(
  bearerToken: string,
  payload: { limitEnabled?: boolean; defaultDailyLimit?: number; resetTimezone?: string }
): Promise<{ settings: QuotaSettings }> {
  return safeFetchJson<{ settings: QuotaSettings }>('/api/admin/settings', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminAuditLogsApi(bearerToken: string): Promise<{ items: AdminAuditLogEntry[] }> {
  return safeFetchJson<{ items: AdminAuditLogEntry[] }>('/api/admin/audit-logs', {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export interface AdminAccountRecord {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  disabled: boolean;
  hasAdminClaim: boolean;
  hasAdminDoc: boolean;
  role: string;
  providers: string[];
  createdAtIso: string | null;
  lastSignInIso: string | null;
  addedByEmail: string | null;
}

export async function fetchAdminAccountsApi(bearerToken: string): Promise<{
  items: AdminAccountRecord[];
  adminSdkReady: boolean;
  firestoreReady: boolean;
}> {
  return safeFetchJson<{
    items: AdminAccountRecord[];
    adminSdkReady: boolean;
    firestoreReady: boolean;
  }>('/api/admin/accounts', {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function provisionAdminAccountApi(
  bearerToken: string,
  payload: { email: string; displayName?: string; password?: string }
): Promise<{
  uid: string;
  email: string;
  displayName: string;
  createdNewUser: boolean;
  hasAdminClaim: boolean;
  hasAdminDoc: boolean;
}> {
  return safeFetchJson('/api/admin/accounts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function syncCurrentAdminClaimsApi(bearerToken: string): Promise<{
  syncedClaims: boolean;
  syncedDoc: boolean;
  email: string;
}> {
  return safeFetchJson('/api/admin/accounts/sync-claims', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

export async function revokeAdminAccountApi(
  bearerToken: string,
  uid: string
): Promise<{ revokedUid: string; email: string }> {
  return safeFetchJson(`/api/admin/accounts/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
}

