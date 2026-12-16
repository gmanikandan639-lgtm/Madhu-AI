import type { GeneratedArtifactSpec } from './documentGenerator';

export interface UsageInfo {
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  isGuest: boolean;
  unlimited?: boolean;
}

export interface ServerSettingsResponse {
  dailyFreeLimit: number;
  maxFileSizeMb: number;
  allowImageGen: boolean;
  maintenanceMode: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  accessMode: 'admin-only';
  geminiConfigured: boolean;
  firebaseProjectId: string;
  firebaseDatabaseId: string;
  adminSdkConfigured: boolean;
  adminAuthStatus: {
    envKeyConfigured: boolean;
    setupRequired: boolean;
    locked: boolean;
  };
  maintenanceMode: boolean;
}

export interface AdminLoginResponse {
  token: string;
  expiresAt: string;
  role: 'admin';
  settings: ServerSettingsResponse;
  usage: UsageInfo;
  adminSdkConfigured: boolean;
}

export interface AdminSessionResponse {
  role: 'admin';
  settings: ServerSettingsResponse;
  usage: UsageInfo;
  adminSdkConfigured: boolean;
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

// Held strictly in JS/React memory (never written to localStorage or sessionStorage)
let inMemoryAdminToken: string | null = null;
let unauthorizedCallback: (() => void) | null = null;

export function setAdminSessionToken(token: string | null): void {
  inMemoryAdminToken = token;
}

export function getAdminSessionToken(): string | null {
  return inMemoryAdminToken;
}

export function setOnUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedCallback = handler;
}

function buildApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

function adminAuthHeaders(): Record<string, string> {
  if (!inMemoryAdminToken) {
    throw new Error('Administrator authentication required. Please sign in to continue.');
  }
  return { Authorization: `Bearer ${inMemoryAdminToken}` };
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

  if (res.status === 401 && inMemoryAdminToken) {
    inMemoryAdminToken = null;
    unauthorizedCallback?.();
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

export async function adminLoginApi(passcode: string): Promise<AdminLoginResponse> {
  const res = await safeFetchJson<AdminLoginResponse>('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  setAdminSessionToken(res.token);
  return res;
}

export async function adminSetupPasscodeApi(passcode: string): Promise<AdminLoginResponse> {
  const res = await safeFetchJson<AdminLoginResponse>('/api/admin/setup-passcode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  setAdminSessionToken(res.token);
  return res;
}

export async function fetchAdminSessionApi(): Promise<AdminSessionResponse> {
  return safeFetchJson<AdminSessionResponse>('/api/admin/session', {
    headers: adminAuthHeaders(),
  });
}

export async function fetchServerUsage(): Promise<UsageInfo> {
  return safeFetchJson<UsageInfo>('/api/usage', {
    headers: adminAuthHeaders(),
  });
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
  const headers = adminAuthHeaders();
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
  return safeFetchJson<{ translated: string; usage: UsageInfo }>('/api/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...adminAuthHeaders(),
    },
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
    headers: adminAuthHeaders(),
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
    headers: {
      'Content-Type': 'application/json',
      ...adminAuthHeaders(),
    },
    body: JSON.stringify({ prompt, aspectRatio }),
  });
}

export async function fetchAdminMetricsApi() {
  return safeFetchJson<{
    totalServerRequests: number;
    totalFilesProcessed: number;
    totalErrors: number;
    activeUsersToday: number;
    activeIpsToday: number;
    settings: ServerSettingsResponse;
    adminSdkConfigured: boolean;
    firebaseProjectId: string;
    firebaseDatabaseId: string;
    rateConfig: {
      guestHourlyLimit: number;
      userDailyLimit: number;
      burstPerMinute: number;
    };
  }>('/api/admin/metrics', {
    headers: adminAuthHeaders(),
  });
}

export async function updateAdminRateConfigApi(config: {
  userDailyLimit: number;
  guestHourlyLimit: number;
  burstPerMinute: number;
  maxFileSizeMb: number;
  allowImageGen: boolean;
  maintenanceMode: boolean;
}) {
  return safeFetchJson<{ ok: boolean; settings: ServerSettingsResponse }>('/api/admin/config', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...adminAuthHeaders(),
    },
    body: JSON.stringify(config),
  });
}
