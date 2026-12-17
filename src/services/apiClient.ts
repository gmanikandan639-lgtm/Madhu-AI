import type { GeneratedArtifactSpec } from './documentGenerator';

export interface UsageInfo {
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  isGuest?: boolean;
  unlimited?: boolean;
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
  accessMode: 'public';
  geminiConfigured: boolean;
  models?: {
    primaryModel: string;
    fallbackModel: string | null;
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
    liveCurrency: string;
    liveCricketApiConfigured: boolean;
  };
  firebaseProjectId: string;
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
  return safeFetchJson<UsageInfo>('/api/usage');
}

export async function sendChatRequest(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  files?: File[];
  mode?: string;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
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

  return safeFetchJson<ChatApiResponse>('/api/chat', {
    method: 'POST',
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

  let res: Response;
  try {
    res = await fetch(buildApiUrl('/api/chat/stream'), {
      method: 'POST',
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
    let errMsg = 'Unable to stream response. Please try again.';
    let retryable = res.status >= 500 || res.status === 429;
    let errorCode = `HTTP_${res.status}`;
    try {
      const parsed = JSON.parse(fallbackText) as {
        error?: string;
        message?: string;
        retryable?: boolean;
        errorCode?: string;
      };
      if (parsed.error || parsed.message) errMsg = parsed.error || parsed.message || errMsg;
      if (typeof parsed.retryable === 'boolean') retryable = parsed.retryable;
      if (parsed.errorCode) errorCode = parsed.errorCode;
    } catch {
      // ignore non-json
    }
    throw new ApiRequestError(errMsg, { status: res.status, retryable, errorCode });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: ChatApiResponse | null = null;

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataParts.push(line.slice(5).trim());
      }
    }
    if (dataParts.length === 0) return;
    const rawJson = dataParts.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === 'status' && typeof parsed.stage === 'string') {
      params.onStatus?.(parsed.stage);
    } else if (eventName === 'chunk' && typeof parsed.delta === 'string') {
      params.onChunk?.(parsed.delta);
    } else if (eventName === 'done') {
      finalResult = parsed as unknown as ChatApiResponse;
    } else if (eventName === 'error') {
      throw new ApiRequestError(
        typeof parsed.message === 'string' ? parsed.message : 'Streaming interrupted.',
        {
          status: 503,
          retryable: Boolean(parsed.retryable ?? true),
          errorCode: typeof parsed.errorCode === 'string' ? parsed.errorCode : 'STREAM_ERROR',
          retryAfterSec: typeof parsed.retryAfterSec === 'number' ? parsed.retryAfterSec : undefined,
        }
      );
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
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

  if (!finalResult) {
    throw new ApiRequestError('Stream ended before completion. Please retry.', {
      status: 503,
      retryable: true,
      errorCode: 'INCOMPLETE_STREAM',
    });
  }
  return finalResult;
}

export async function translateResponseApi(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<{ translated: string; modelMeta?: ModelExecutionMeta; usage: UsageInfo }> {
  return safeFetchJson<{ translated: string; modelMeta?: ModelExecutionMeta; usage: UsageInfo }>(
    '/api/translate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    }
  );
}

export async function analyzeFileApi(file: File, prompt?: string) {
  const fd = new FormData();
  fd.append('file', file);
  if (prompt) fd.append('prompt', prompt);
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
    body: fd,
  });
}

export async function generateImageApi(prompt: string, aspectRatio: string) {
  return safeFetchJson<{
    available: boolean;
    imageDataUrl?: string;
    message: string;
    requiresPaidKey?: boolean;
    modelUsed?: string;
    usage?: UsageInfo;
  }>('/api/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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
