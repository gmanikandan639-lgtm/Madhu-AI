import crypto from 'crypto';

interface Bucket {
  count: number;
  windowStart: number;
  dailyCount: number;
  dayKey: string;
  lastSeen: number;
}

const ipBuckets = new Map<string, Bucket>();
const recentRequests = new Map<string, number>();

const MAX_BUCKET_ENTRIES = 3000;

function parseEnvPositiveInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : fallback;
}

const DAILY_LIMIT = parseEnvPositiveInt('PUBLIC_DAILY_LIMIT', 120);
const BURST_PER_MINUTE = parseEnvPositiveInt('PUBLIC_BURST_PER_MINUTE', 20);

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function pruneBucketsIfNeeded(now: number): void {
  if (ipBuckets.size <= MAX_BUCKET_ENTRIES) return;
  const cutoff = now - 24 * 60 * 60 * 1000;
  for (const [k, b] of ipBuckets.entries()) {
    if (b.lastSeen < cutoff) {
      ipBuckets.delete(k);
    }
  }
}

export function checkDuplicateRequest(ip: string, signatureInput: string): boolean {
  const hash = crypto.createHash('sha256').update(`${ip}:${signatureInput}`).digest('hex');
  const now = Date.now();
  const prev = recentRequests.get(hash);
  if (recentRequests.size > 1000) {
    for (const [k, ts] of recentRequests.entries()) {
      if (now - ts > 5000) recentRequests.delete(k);
    }
  }
  if (prev && now - prev < 2500) {
    return true;
  }
  recentRequests.set(hash, now);
  return false;
}

export function checkAndConsumePublicQuota(ip: string): {
  allowed: boolean;
  reason?: string;
  retryAfterSec?: number;
  remainingDaily: number;
  dailyLimit: number;
  dailyUsed: number;
  isGuest: boolean;
  unlimited: boolean;
} {
  const now = Date.now();
  const day = todayKey();
  pruneBucketsIfNeeded(now);

  const key = ip || 'unknown';
  const entry = ipBuckets.get(key) ?? {
    count: 0,
    windowStart: now,
    dailyCount: 0,
    dayKey: day,
    lastSeen: now,
  };

  if (now - entry.windowStart >= 60_000) {
    entry.count = 0;
    entry.windowStart = now;
  }
  if (entry.dayKey !== day) {
    entry.dailyCount = 0;
    entry.dayKey = day;
  }
  entry.lastSeen = now;

  if (entry.count >= BURST_PER_MINUTE) {
    const retryAfterSec = Math.max(1, Math.ceil((60_000 - (now - entry.windowStart)) / 1000));
    ipBuckets.set(key, entry);
    return {
      allowed: false,
      reason: `Too many requests in a short time. Please wait ${retryAfterSec} seconds and try again.`,
      retryAfterSec,
      remainingDaily: Math.max(0, DAILY_LIMIT - entry.dailyCount),
      dailyLimit: DAILY_LIMIT,
      dailyUsed: entry.dailyCount,
      isGuest: false,
      unlimited: false,
    };
  }

  if (entry.dailyCount >= DAILY_LIMIT) {
    ipBuckets.set(key, entry);
    return {
      allowed: false,
      reason: `Daily fair-use limit (${DAILY_LIMIT} requests/day) reached for your connection. Please try again tomorrow.`,
      remainingDaily: 0,
      dailyLimit: DAILY_LIMIT,
      dailyUsed: entry.dailyCount,
      isGuest: false,
      unlimited: false,
    };
  }

  entry.count += 1;
  entry.dailyCount += 1;
  ipBuckets.set(key, entry);

  return {
    allowed: true,
    remainingDaily: Math.max(0, DAILY_LIMIT - entry.dailyCount),
    dailyLimit: DAILY_LIMIT,
    dailyUsed: entry.dailyCount,
    isGuest: false,
    unlimited: false,
  };
}

export function getPublicUsageSummary(ip: string) {
  const day = todayKey();
  const entry = ipBuckets.get(ip || 'unknown');
  const used = entry && entry.dayKey === day ? entry.dailyCount : 0;
  return {
    dailyUsed: used,
    dailyLimit: DAILY_LIMIT,
    remainingDaily: Math.max(0, DAILY_LIMIT - used),
    isGuest: false,
    unlimited: false,
  };
}
