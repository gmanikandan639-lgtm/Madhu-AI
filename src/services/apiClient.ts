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

export interface ChatApiResponse {
  taskType: string;
  taskLabel: string;
  replyMarkdown: string;
  suggestedTitle: string;
  artifact?: GeneratedArtifactSpec;
  modelMeta?: ModelExecutionMeta;
  grounding?: GroundingPayload;
  liveData?: LiveDataBundle;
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
