import crypto from 'crypto';

interface Bucket {
  count: number;
  windowStart: number;
  dailyCount: number;
  dayKey: string;
}

const ipBuckets = new Map<string, Bucket>();
const userBuckets = new Map<string, Bucket>();
const recentRequests = new Map<string, number>();

export interface RateConfig {
  guestHourlyLimit: number;
  userDailyLimit: number;
  burstPerMinute: number;
}

const DEFAULT_RATE_CONFIG: RateConfig = {
  guestHourlyLimit: 8,
  userDailyLimit: 40,
  burstPerMinute: 12,
};

let activeConfig: RateConfig = { ...DEFAULT_RATE_CONFIG };
let totalServerRequests = 0;
let totalErrors = 0;
let totalFilesProcessed = 0;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function updateServerRateConfig(partial: Partial<RateConfig>): void {
  activeConfig = {
    guestHourlyLimit: Math.max(1, Math.min(100, partial.guestHourlyLimit ?? activeConfig.guestHourlyLimit)),
    userDailyLimit: Math.max(1, Math.min(1000, partial.userDailyLimit ?? activeConfig.userDailyLimit)),
    burstPerMinute: Math.max(2, Math.min(60, partial.burstPerMinute ?? activeConfig.burstPerMinute)),
  };
}

export function recordFileProcessed(): void {
  totalFilesProcessed += 1;
}

export function recordServerError(): void {
  totalErrors += 1;
}

export function checkDuplicateRequest(identity: string, signatureInput: string): boolean {
  const hash = crypto.createHash('sha256').update(`${identity}:${signatureInput}`).digest('hex');
  const now = Date.now();
  const prev = recentRequests.get(hash);
  // Clean stale entries occasionally
  if (recentRequests.size > 500) {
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

export function checkAndConsumeQuota(params: {
  ip: string;
  uid?: string;
  customDailyLimit?: number;
}): {
  allowed: boolean;
  reason?: string;
  remainingDaily: number;
  dailyLimit: number;
  dailyUsed: number;
} {
  const now = Date.now();
  const day = todayKey();

  // Per-IP burst & guest check
  const ipEntry = ipBuckets.get(params.ip) ?? {
    count: 0,
    windowStart: now,
    dailyCount: 0,
    dayKey: day,
  };

  if (now - ipEntry.windowStart > 60_000) {
    ipEntry.count = 0;
    ipEntry.windowStart = now;
  }
  if (ipEntry.dayKey !== day) {
    ipEntry.dailyCount = 0;
    ipEntry.dayKey = day;
  }

  if (ipEntry.count >= activeConfig.burstPerMinute) {
    return {
      allowed: false,
      reason: 'Too many requests in a short window. Please wait a few seconds before sending again.',
      remainingDaily: 0,
      dailyLimit: params.uid ? (params.customDailyLimit ?? activeConfig.userDailyLimit) : activeConfig.guestHourlyLimit,
      dailyUsed: ipEntry.dailyCount,
    };
  }

  if (!params.uid) {
    if (ipEntry.dailyCount >= activeConfig.guestHourlyLimit) {
      return {
        allowed: false,
        reason: `Free guest limit (${activeConfig.guestHourlyLimit} requests/day) reached. Sign in with Google or Email to unlock your personal daily quota.`,
        remainingDaily: 0,
        dailyLimit: activeConfig.guestHourlyLimit,
        dailyUsed: ipEntry.dailyCount,
      };
    }
    ipEntry.count += 1;
    ipEntry.dailyCount += 1;
    ipBuckets.set(params.ip, ipEntry);
    totalServerRequests += 1;
    return {
      allowed: true,
      remainingDaily: Math.max(0, activeConfig.guestHourlyLimit - ipEntry.dailyCount),
      dailyLimit: activeConfig.guestHourlyLimit,
      dailyUsed: ipEntry.dailyCount,
    };
  }

  // Signed-in user quota
  const userLimit = Math.max(1, Math.min(1000, params.customDailyLimit ?? activeConfig.userDailyLimit));
  const userEntry = userBuckets.get(params.uid) ?? {
    count: 0,
    windowStart: now,
    dailyCount: 0,
    dayKey: day,
  };
  if (now - userEntry.windowStart > 60_000) {
    userEntry.count = 0;
    userEntry.windowStart = now;
  }
  if (userEntry.dayKey !== day) {
    userEntry.dailyCount = 0;
    userEntry.dayKey = day;
  }

  if (userEntry.dailyCount >= userLimit) {
    return {
      allowed: false,
      reason: `Daily free-tier limit (${userLimit} AI requests) reached. Your quota resets tomorrow at midnight UTC.`,
      remainingDaily: 0,
      dailyLimit: userLimit,
      dailyUsed: userEntry.dailyCount,
    };
  }

  ipEntry.count += 1;
  ipEntry.dailyCount += 1;
  ipBuckets.set(params.ip, ipEntry);

  userEntry.count += 1;
  userEntry.dailyCount += 1;
  userBuckets.set(params.uid, userEntry);
  totalServerRequests += 1;

  return {
    allowed: true,
    remainingDaily: Math.max(0, userLimit - userEntry.dailyCount),
    dailyLimit: userLimit,
    dailyUsed: userEntry.dailyCount,
  };
}

export function getUsageSummary(ip: string, uid?: string, customDailyLimit?: number) {
  const day = todayKey();
  if (!uid) {
    const ipEntry = ipBuckets.get(ip);
    const used = ipEntry && ipEntry.dayKey === day ? ipEntry.dailyCount : 0;
    return {
      dailyUsed: used,
      dailyLimit: activeConfig.guestHourlyLimit,
      remainingDaily: Math.max(0, activeConfig.guestHourlyLimit - used),
      isGuest: true,
    };
  }
  const limit = Math.max(1, Math.min(1000, customDailyLimit ?? activeConfig.userDailyLimit));
  const userEntry = userBuckets.get(uid);
  const used = userEntry && userEntry.dayKey === day ? userEntry.dailyCount : 0;
  return {
    dailyUsed: used,
    dailyLimit: limit,
    remainingDaily: Math.max(0, limit - used),
    isGuest: false,
  };
}

export function getAdminMetrics() {
  return {
    totalServerRequests,
    totalFilesProcessed,
    totalErrors,
    activeUsersToday: userBuckets.size,
    activeIpsToday: ipBuckets.size,
    rateConfig: activeConfig,
  };
}
