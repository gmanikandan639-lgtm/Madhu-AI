import type { GeneratedArtifactSpec } from './documentGenerator';

export interface UsageInfo {
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  isGuest?: boolean;
  unlimited?: boolean;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  accessMode: 'public';
  geminiConfigured: boolean;
  firebaseProjectId: string;
  maxFileSizeMb: number;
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
}): Promise<{ translated: string; usage: UsageInfo }> {
  return safeFetchJson<{ translated: string; usage: UsageInfo }>('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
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
    usage?: UsageInfo;
  }>('/api/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, aspectRatio }),
  });
}
