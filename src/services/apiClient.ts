import { getFreshIdToken } from './firebase';
import type { GeneratedArtifactSpec } from './documentGenerator';

export interface UsageInfo {
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  isGuest: boolean;
  unlimited?: boolean;
}

export interface ChatApiResponse {
  taskType: string;
  taskLabel: string;
  replyMarkdown: string;
  suggestedTitle: string;
  artifact?: GeneratedArtifactSpec;
  attachments?: Array<{
    filename: string;
    extension: string;
    sizeBytes: number;
    summaryInfo: string;
  }>;
  usage: UsageInfo;
}

interface ApiEnvelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
  error?: string;
}

const API_BASE = ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || '').replace(
  /\/$/,
  ''
);

function buildApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getFreshIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Reusable safe API response handler.
 * Never calls response.json() blindly—inspects HTTP status, Content-Type,
 * empty bodies, HTML responses, and plain-text errors safely.
 */
export async function safeFetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(buildApiUrl(path), init);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    throw new Error('Network error: unable to reach Madhu server. Check your internet connection.');
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    throw new Error(`Unable to read server response (HTTP ${res.status}).`);
  }

  const trimmed = rawText.trim();

  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`Server returned an empty error response (HTTP ${res.status}).`);
    }
    throw new Error('Server returned an empty response where JSON was expected.');
  }

  const looksLikeJson =
    contentType.includes('application/json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (!looksLikeJson) {
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('<!doctype') || lower.startsWith('<html') || lower.includes('<body')) {
      throw new Error(
        `API endpoint returned an HTML page instead of JSON (HTTP ${res.status}). Verify that ${path} is routed to the backend server.`
      );
    }
    const cleanSnippet = trimmed.replace(/\s+/g, ' ').slice(0, 180);
    throw new Error(
      `API endpoint returned an unexpected text response (HTTP ${res.status}): ${cleanSnippet}`
    );
  }

  let parsed: ApiEnvelope<T> & Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as ApiEnvelope<T> & Record<string, unknown>;
  } catch {
    throw new Error(`Received invalid JSON from server (HTTP ${res.status}).`);
  }

  if (!res.ok || parsed.success === false) {
    const errMsg =
      (typeof parsed.error === 'string' && parsed.error) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      `Request failed with status HTTP ${res.status}.`;
    throw new Error(errMsg);
  }

  if (parsed.success === true && 'data' in parsed && parsed.data !== undefined) {
    return parsed.data;
  }

  return parsed as unknown as T;
}

export async function fetchServerUsage(dailyLimit?: number): Promise<UsageInfo> {
  const headers = await authHeaders();
  const qs = dailyLimit ? `?dailyLimit=${dailyLimit}` : '';
  return safeFetchJson<UsageInfo>(`/api/usage${qs}`, { headers });
}

export async function sendChatRequest(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  files?: File[];
  mode?: string;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
  dailyLimit?: number;
  signal?: AbortSignal;
}): Promise<ChatApiResponse> {
  const headers = await authHeaders();
  const formData = new FormData();
  formData.append('prompt', params.prompt);
  formData.append('history', JSON.stringify(params.history));
  formData.append('mode', params.mode || 'auto');
  formData.append('preferredLanguage', params.preferredLanguage || 'Auto');
  formData.append('actionType', params.actionType || 'normal');
  if (params.dailyLimit) formData.append('dailyLimit', String(params.dailyLimit));

  for (const f of params.files || []) {
    formData.append('files', f);
  }

  return safeFetchJson<ChatApiResponse>('/api/chat', {
    method: 'POST',
    headers,
    body: formData,
    signal: params.signal,
  });
}

export async function translateResponseApi(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<{ translated: string; usage: UsageInfo }> {
  const headers = {
    'Content-Type': 'application/json',
    ...(await authHeaders()),
  };
  return safeFetchJson<{ translated: string; usage: UsageInfo }>('/api/translate', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
}

export async function analyzeFileApi(file: File, prompt?: string) {
  const headers = await authHeaders();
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
    usage: UsageInfo;
  }>('/api/analyze-file', {
    method: 'POST',
    headers,
    body: fd,
  });
}

export async function generateImageApi(prompt: string, aspectRatio: string) {
  const headers = {
    'Content-Type': 'application/json',
    ...(await authHeaders()),
  };
  return safeFetchJson<{
    available: boolean;
    imageDataUrl?: string;
    message: string;
    requiresPaidKey?: boolean;
    usage?: UsageInfo;
  }>('/api/image', {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompt, aspectRatio }),
  });
}

export async function fetchAdminMetricsApi() {
  const headers = await authHeaders();
  return safeFetchJson<{
    totalServerRequests: number;
    totalFilesProcessed: number;
    totalErrors: number;
    activeUsersToday: number;
    activeIpsToday: number;
    rateConfig: {
      guestHourlyLimit: number;
      userDailyLimit: number;
      burstPerMinute: number;
    };
  }>('/api/admin/metrics', { headers });
}

export async function updateAdminRateConfigApi(config: {
  userDailyLimit: number;
  guestHourlyLimit: number;
  burstPerMinute: number;
}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(await authHeaders()),
  };
  return safeFetchJson<{ ok: boolean }>('/api/admin/config', {
    method: 'POST',
    headers,
    body: JSON.stringify(config),
  });
}
