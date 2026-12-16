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
      retryAfterSec: 60,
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

export class ConcurrencyLimitError extends Error {
  readonly retryAfterSec: number;

  constructor(message: string, retryAfterSec = 3) {
    super(message);
    this.name = 'ConcurrencyLimitError';
    this.retryAfterSec = retryAfterSec;
  }
}

export function createConcurrencyLimiter(opts?: {
  maxConcurrent?: number;
  maxQueue?: number;
  queueTimeoutMs?: number;
}) {
  const maxConcurrent = opts?.maxConcurrent ?? parseEnvPositiveInt('GEMINI_MAX_CONCURRENCY', 5);
  const maxQueue = opts?.maxQueue ?? parseEnvPositiveInt('GEMINI_MAX_QUEUE', 15);
  const queueTimeoutMs = opts?.queueTimeoutMs ?? parseEnvPositiveInt('GEMINI_QUEUE_TIMEOUT_MS', 8000);

  let activeCount = 0;
  const waitQueue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  function acquire(): Promise<void> {
    if (activeCount < maxConcurrent) {
      activeCount += 1;
      return Promise.resolve();
    }

    if (waitQueue.length >= maxQueue) {
      return Promise.reject(
        new ConcurrencyLimitError(
          'Madhu AI is currently serving many simultaneous visitors. Please retry in a few seconds.',
          4
        )
      );
    }

    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(waiter.timer);
          activeCount += 1;
          resolve();
        },
        reject: (err: Error) => {
          clearTimeout(waiter.timer);
          reject(err);
        },
        timer: setTimeout(() => {
          const idx = waitQueue.indexOf(waiter);
          if (idx !== -1) waitQueue.splice(idx, 1);
          reject(
            new ConcurrencyLimitError(
              'The AI queue is temporarily busy due to high visitor traffic. Please retry in a few seconds.',
              4
            )
          );
        }, queueTimeoutMs),
      };
      waitQueue.push(waiter);
    });
  }

  function release(): void {
    activeCount = Math.max(0, activeCount - 1);
    const next = waitQueue.shift();
    if (next) {
      next.resolve();
    }
  }

  async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }

  function getStats() {
    return {
      active: activeCount,
      queued: waitQueue.length,
      maxConcurrent,
      maxQueue,
    };
  }

  return { run, getStats };
}

const defaultConcurrencyLimiter = createConcurrencyLimiter();

export async function withGeminiConcurrencySlot<T>(task: () => Promise<T>): Promise<T> {
  return defaultConcurrencyLimiter.run(task);
}

export function getConcurrencyStats() {
  return defaultConcurrencyLimiter.getStats();
}
