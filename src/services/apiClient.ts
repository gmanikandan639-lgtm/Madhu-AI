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

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getFreshIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function fetchServerUsage(dailyLimit?: number): Promise<UsageInfo> {
  const headers = await authHeaders();
  const qs = dailyLimit ? `?dailyLimit=${dailyLimit}` : '';
  const res = await fetch(`/api/usage${qs}`, { headers });
  if (!res.ok) throw new Error('Unable to fetch usage stats');
  return res.json();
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

  const res = await fetch('/api/chat', {
    method: 'POST',
    headers,
    body: formData,
    signal: params.signal,
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Request failed. Please try again.');
  }
  return data;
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
  const res = await fetch('/api/translate', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Translation failed.');
  return data;
}

export async function analyzeFileApi(file: File, prompt?: string) {
  const headers = await authHeaders();
  const fd = new FormData();
  fd.append('file', file);
  if (prompt) fd.append('prompt', prompt);
  const res = await fetch('/api/analyze-file', {
    method: 'POST',
    headers,
    body: fd,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'File analysis failed.');
  return data;
}

export async function generateImageApi(prompt: string, aspectRatio: string) {
  const headers = {
    'Content-Type': 'application/json',
    ...(await authHeaders()),
  };
  const res = await fetch('/api/image', {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompt, aspectRatio }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Image generation failed.');
  return data as {
    available: boolean;
    imageDataUrl?: string;
    message: string;
    requiresPaidKey?: boolean;
    usage?: UsageInfo;
  };
}

export async function fetchAdminMetricsApi() {
  const headers = await authHeaders();
  const res = await fetch('/api/admin/metrics', { headers });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to load admin metrics.');
  return data;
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
  const res = await fetch('/api/admin/config', {
    method: 'POST',
    headers,
    body: JSON.stringify(config),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to update server limits.');
  return data;
}
