import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from '../firebaseAdmin.ts';

export const DEFAULT_DAILY_VISITOR_LIMIT = 15;
export const DEFAULT_RESET_TIMEZONE = 'Asia/Kolkata';
const STALE_PENDING_RESERVATION_MS = 120_000;
const SETTINGS_CACHE_TTL_MS = 20_000;
const SETTINGS_DOC_PATH = 'quota_settings';

export interface QuotaSettings {
  limitEnabled: boolean;
  defaultDailyLimit: number;
  resetTimezone: string;
  updatedBy: string;
  updatedAtIso: string;
}

export interface VisitorQuotaCheckResult {
  allowed: boolean;
  statusCode: 200 | 403 | 429;
  errorCode?: 'PUBLIC_QUOTA_EXCEEDED' | 'VISITOR_BLOCKED';
  reason?: string;
  retryAfterSec?: number;
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  limitEnabled: boolean;
  resetTimezone: string;
  nextResetIso: string;
  dayKey: string;
  isAnonymous: boolean;
  isAdmin: boolean;
  unlimited: boolean;
  blocked: boolean;
  blockedUntilMs?: number | null;
  alreadyCounted?: boolean;
  persistedIn: 'firestore' | 'memory';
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

const DEFAULT_SETTINGS: QuotaSettings = {
  limitEnabled: true,
  defaultDailyLimit: DEFAULT_DAILY_VISITOR_LIMIT,
  resetTimezone: DEFAULT_RESET_TIMEZONE,
  updatedBy: 'system',
  updatedAtIso: new Date().toISOString(),
};

let cachedSettings: { fetchedAtMs: number; value: QuotaSettings } | null = null;

// In-memory fallback store used ONLY when Admin Firestore is unavailable (e.g., local shell without service account)
interface MemVisitor {
  uid: string;
  visitorType: 'anonymous' | 'signed_in' | 'ip_session';
  blocked: boolean;
  blockedUntilMs: number | null;
  blockReason: string | null;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  totalLifetimeRequests: number;
  totalTokens: number;
  ipHashPrefix: string;
  daily: Record<
    string,
    {
      successfulCount: number;
      failedCount: number;
      pending: Record<string, number>;
      committedKeys: string[];
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  >;
}

const memVisitors = new Map<string, MemVisitor>();
const memDailyStats = new Map<
  string,
  {
    totalRequests: number;
    successfulRequests: number;
    failedRequests: number;
    adminRequests: number;
    activeVisitorIds: Set<string>;
    atLimitVisitorIds: Set<string>;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  }
>();
const memAuditLogs: AdminAuditLogEntry[] = [];

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function getDayKeyForTimezone(timeZone = DEFAULT_RESET_TIMEZONE, date = new Date()): string {
  const safeTz = isValidTimezone(timeZone) ? timeZone : DEFAULT_RESET_TIMEZONE;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function getNextMidnightResetIso(timeZone = DEFAULT_RESET_TIMEZONE): string {
  const safeTz = isValidTimezone(timeZone) ? timeZone : DEFAULT_RESET_TIMEZONE;
  const now = new Date();
  const currentDay = getDayKeyForTimezone(safeTz, now);

  // Step forward in 15-minute increments up to 26 hours to find the exact next local midnight crossing (DST-safe)
  let lo = now.getTime();
  let hi = lo + 26 * 60 * 60 * 1000;
  for (let ms = lo + 60_000; ms <= hi; ms += 15 * 60_000) {
    if (getDayKeyForTimezone(safeTz, new Date(ms)) !== currentDay) {
      hi = ms;
      lo = Math.max(now.getTime(), ms - 15 * 60_000);
      break;
    }
  }
  while (hi - lo > 60_000) {
    const mid = Math.floor((lo + hi) / 2);
    if (getDayKeyForTimezone(safeTz, new Date(mid)) === currentDay) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return new Date(Math.ceil(hi / 60_000) * 60_000).toISOString();
}

export function hashIpToPrefix(ip: string): string {
  return crypto
    .createHash('sha256')
    .update(`madhu_ip_${ip || 'unknown'}`)
    .digest('hex')
    .slice(0, 12);
}

export function makeServerDerivedVisitorUid(ip: string): string {
  return `ip_${hashIpToPrefix(ip)}`;
}

export function buildLimitExceededMessage(limit: number): string {
  return `You have reached your daily AI usage limit of ${limit} requests. Your usage will reset at midnight. Please come back tomorrow.`;
}

function sanitizePendingMap(
  pending: Record<string, unknown> | undefined,
  nowMs: number
): Record<string, number> {
  const clean: Record<string, number> = {};
  if (!pending || typeof pending !== 'object') return clean;
  for (const [k, v] of Object.entries(pending)) {
    if (typeof v === 'number' && nowMs - v < STALE_PENDING_RESERVATION_MS) {
      clean[k] = v;
    }
  }
  return clean;
}

function normalizeVisitorId(raw: string): string {
  const trimmed = String(raw || '').trim();
  return trimmed.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128) || 'unknown_visitor';
}

function sanitizeDocId(raw: string): string {
  return String(raw || '').replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
}

export async function getQuotaSettings(forceRefresh = false): Promise<QuotaSettings> {
  if (!forceRefresh && cachedSettings && Date.now() - cachedSettings.fetchedAtMs < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings.value;
  }

  const db = getAdminFirestore();
  if (!db) {
    const val = cachedSettings?.value ?? { ...DEFAULT_SETTINGS };
    return val;
  }

  try {
    const snap = await db.collection('appConfig').doc(SETTINGS_DOC_PATH).get();
    if (snap.exists) {
      const data = snap.data() || {};
      const parsed: QuotaSettings = {
        limitEnabled: typeof data.limitEnabled === 'boolean' ? data.limitEnabled : true,
        defaultDailyLimit:
          typeof data.defaultDailyLimit === 'number' &&
          Number.isFinite(data.defaultDailyLimit) &&
          data.defaultDailyLimit >= 1 &&
          data.defaultDailyLimit <= 10000
            ? Math.floor(data.defaultDailyLimit)
            : DEFAULT_DAILY_VISITOR_LIMIT,
        resetTimezone:
          typeof data.resetTimezone === 'string' && isValidTimezone(data.resetTimezone)
            ? data.resetTimezone
            : DEFAULT_RESET_TIMEZONE,
        updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : 'system',
        updatedAtIso:
          typeof data.updatedAtIso === 'string' ? data.updatedAtIso : new Date().toISOString(),
      };
      cachedSettings = { fetchedAtMs: Date.now(), value: parsed };
      return parsed;
    }
  } catch {
    // fallback cleanly to default settings
  }

  const fallback = { ...DEFAULT_SETTINGS };
  cachedSettings = { fetchedAtMs: Date.now(), value: fallback };
  return fallback;
}

export async function recordAdminAuditLog(params: {
  action: string;
  actorUid: string;
  actorEmail: string;
  targetUid?: string;
  details: string;
}): Promise<void> {
  const nowMs = Date.now();
  const id = `log_${nowMs.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const entry: AdminAuditLogEntry = {
    id,
    action: params.action.slice(0, 80),
    actorUid: sanitizeDocId(params.actorUid),
    actorEmail: String(params.actorEmail || '').slice(0, 180),
    ...(params.targetUid ? { targetUid: sanitizeDocId(params.targetUid) } : {}),
    details: String(params.details || '').slice(0, 500),
    createdAtMs: nowMs,
    createdAtIso: new Date(nowMs).toISOString(),
  };

  memAuditLogs.unshift(entry);
  if (memAuditLogs.length > 200) memAuditLogs.length = 200;

  const db = getAdminFirestore();
  if (!db) return;
  try {
    await db
      .collection('adminAuditLogs')
      .doc(id)
      .set({
        ...entry,
        createdAt: FieldValue.serverTimestamp(),
      });
  } catch {
    // non-fatal audit fallback
  }
}

export async function updateQuotaSettings(params: {
  limitEnabled?: boolean;
  defaultDailyLimit?: number;
  resetTimezone?: string;
  actorUid: string;
  actorEmail: string;
}): Promise<QuotaSettings> {
  const current = await getQuotaSettings(true);
  const nextTimezone =
    typeof params.resetTimezone === 'string' && params.resetTimezone.trim()
      ? params.resetTimezone.trim()
      : current.resetTimezone;
  if (!isValidTimezone(nextTimezone)) {
    throw new Error(`Invalid timezone: "${nextTimezone}". Use a valid IANA timezone such as Asia/Kolkata.`);
  }

  let nextLimit = current.defaultDailyLimit;
  if (params.defaultDailyLimit !== undefined) {
    const n = Number(params.defaultDailyLimit);
    if (!Number.isFinite(n) || n < 1 || n > 10000) {
      throw new Error('Default daily limit must be a number between 1 and 10,000.');
    }
    nextLimit = Math.floor(n);
  }

  const next: QuotaSettings = {
    limitEnabled: typeof params.limitEnabled === 'boolean' ? params.limitEnabled : current.limitEnabled,
    defaultDailyLimit: nextLimit,
    resetTimezone: nextTimezone,
    updatedBy: String(params.actorEmail || params.actorUid).slice(0, 128),
    updatedAtIso: new Date().toISOString(),
  };

  cachedSettings = { fetchedAtMs: Date.now(), value: next };

  const db = getAdminFirestore();
  if (db) {
    await db
      .collection('appConfig')
      .doc(SETTINGS_DOC_PATH)
      .set(
        {
          ...next,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  }

  await recordAdminAuditLog({
    action: 'update_quota_settings',
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    details: `limitEnabled=${next.limitEnabled}, defaultDailyLimit=${next.defaultDailyLimit}, resetTimezone=${next.resetTimezone}`,
  });

  return next;
}

export async function getVisitorUsageStatus(params: {
  uid: string;
  isAnonymous: boolean;
  isAdmin: boolean;
}): Promise<VisitorQuotaCheckResult> {
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const nextResetIso = getNextMidnightResetIso(settings.resetTimezone);

  if (params.isAdmin) {
    return {
      allowed: true,
      statusCode: 200,
      dailyUsed: 0,
      dailyLimit: settings.defaultDailyLimit,
      remainingDaily: settings.defaultDailyLimit,
      limitEnabled: settings.limitEnabled,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: false,
      isAdmin: true,
      unlimited: true,
      blocked: false,
      persistedIn: getAdminFirestore() ? 'firestore' : 'memory',
    };
  }

  const safeUid = normalizeVisitorId(params.uid);
  const nowMs = Date.now();
  const db = getAdminFirestore();

  if (db) {
    try {
      const [visitorSnap, dailySnap] = await Promise.all([
        db.collection('visitorUsage').doc(safeUid).get(),
        db.collection('visitorUsage').doc(safeUid).collection('daily').doc(dayKey).get(),
      ]);

      const vData = visitorSnap.exists ? visitorSnap.data() || {} : {};
      const dData = dailySnap.exists ? dailySnap.data() || {} : {};
      const blockedUntilMs = typeof vData.blockedUntilMs === 'number' ? vData.blockedUntilMs : null;
      const isBlocked = Boolean(vData.blocked) && (blockedUntilMs === null || blockedUntilMs > nowMs);
      const pending = sanitizePendingMap(dData.pendingReservations as Record<string, unknown> | undefined, nowMs);
      const used = Number(dData.successfulCount || 0) + Object.keys(pending).length;
      const limit = settings.defaultDailyLimit;
      const remaining = Math.max(0, limit - used);

      return {
        allowed: !isBlocked && (!settings.limitEnabled || used < limit),
        statusCode: isBlocked ? 403 : !settings.limitEnabled || used < limit ? 200 : 429,
        ...(isBlocked
          ? {
              errorCode: 'VISITOR_BLOCKED' as const,
              reason: 'Your visitor access is temporarily suspended. Please try again later.',
            }
          : settings.limitEnabled && used >= limit
            ? {
                errorCode: 'PUBLIC_QUOTA_EXCEEDED' as const,
                reason: buildLimitExceededMessage(limit),
              }
            : {}),
        dailyUsed: Number(dData.successfulCount || 0),
        dailyLimit: limit,
        remainingDaily: remaining,
        limitEnabled: settings.limitEnabled,
        resetTimezone: settings.resetTimezone,
        nextResetIso,
        dayKey,
        isAnonymous: params.isAnonymous,
        isAdmin: false,
        unlimited: false,
        blocked: isBlocked,
        blockedUntilMs,
        persistedIn: 'firestore',
      };
    } catch {
      // fall through cleanly to memory summary
    }
  }

  const mv = memVisitors.get(safeUid);
  const md = mv?.daily[dayKey];
  const pending = sanitizePendingMap(md?.pending, nowMs);
  const isBlocked = Boolean(mv?.blocked) && (mv?.blockedUntilMs === null || (mv?.blockedUntilMs ?? 0) > nowMs);
  const used = (md?.successfulCount || 0) + Object.keys(pending).length;
  const limit = settings.defaultDailyLimit;
  return {
    allowed: !isBlocked && (!settings.limitEnabled || used < limit),
    statusCode: isBlocked ? 403 : !settings.limitEnabled || used < limit ? 200 : 429,
    dailyUsed: md?.successfulCount || 0,
    dailyLimit: limit,
    remainingDaily: Math.max(0, limit - used),
    limitEnabled: settings.limitEnabled,
    resetTimezone: settings.resetTimezone,
    nextResetIso,
    dayKey,
    isAnonymous: params.isAnonymous,
    isAdmin: false,
    unlimited: false,
    blocked: isBlocked,
    blockedUntilMs: mv?.blockedUntilMs ?? null,
    persistedIn: 'memory',
  };
}

export async function reserveVisitorQuota(params: {
  uid: string;
  visitorType: 'anonymous' | 'signed_in' | 'ip_session';
  isAdmin: boolean;
  ip: string;
  requestId: string;
  idempotencyKey?: string;
}): Promise<VisitorQuotaCheckResult> {
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const nextResetIso = getNextMidnightResetIso(settings.resetTimezone);

  if (params.isAdmin) {
    return {
      allowed: true,
      statusCode: 200,
      dailyUsed: 0,
      dailyLimit: settings.defaultDailyLimit,
      remainingDaily: settings.defaultDailyLimit,
      limitEnabled: settings.limitEnabled,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: false,
      isAdmin: true,
      unlimited: true,
      blocked: false,
      persistedIn: getAdminFirestore() ? 'firestore' : 'memory',
    };
  }

  const safeUid = normalizeVisitorId(params.uid);
  const ipHashPrefix = hashIpToPrefix(params.ip);
  const nowMs = Date.now();
  const limit = settings.defaultDailyLimit;
  const db = getAdminFirestore();

  if (db) {
    const visitorRef = db.collection('visitorUsage').doc(safeUid);
    const dailyRef = visitorRef.collection('daily').doc(dayKey);

    try {
      return await db.runTransaction(async (tx) => {
        const [vSnap, dSnap] = await Promise.all([tx.get(visitorRef), tx.get(dailyRef)]);
        const vData = vSnap.exists ? vSnap.data() || {} : {};
        const dData = dSnap.exists ? dSnap.data() || {} : {};

        const blockedUntilMs = typeof vData.blockedUntilMs === 'number' ? vData.blockedUntilMs : null;
        const isBlocked = Boolean(vData.blocked) && (blockedUntilMs === null || blockedUntilMs > nowMs);
        if (isBlocked) {
          return {
            allowed: false,
            statusCode: 403 as const,
            errorCode: 'VISITOR_BLOCKED' as const,
            reason: 'Your visitor access is temporarily suspended due to abuse protection. Please try again later.',
            retryAfterSec: blockedUntilMs ? Math.max(60, Math.ceil((blockedUntilMs - nowMs) / 1000)) : 3600,
            dailyUsed: Number(dData.successfulCount || 0),
            dailyLimit: limit,
            remainingDaily: 0,
            limitEnabled: settings.limitEnabled,
            resetTimezone: settings.resetTimezone,
            nextResetIso,
            dayKey,
            isAnonymous: params.visitorType === 'anonymous',
            isAdmin: false,
            unlimited: false,
            blocked: true,
            blockedUntilMs,
            persistedIn: 'firestore' as const,
          };
        }

        const committedKeys = Array.isArray(dData.committedKeys)
          ? (dData.committedKeys as string[])
          : [];
        if (params.idempotencyKey && committedKeys.includes(params.idempotencyKey)) {
          const used = Number(dData.successfulCount || 0);
          return {
            allowed: true,
            statusCode: 200 as const,
            dailyUsed: used,
            dailyLimit: limit,
            remainingDaily: Math.max(0, limit - used),
            limitEnabled: settings.limitEnabled,
            resetTimezone: settings.resetTimezone,
            nextResetIso,
            dayKey,
            isAnonymous: params.visitorType === 'anonymous',
            isAdmin: false,
            unlimited: false,
            blocked: false,
            alreadyCounted: true,
            persistedIn: 'firestore' as const,
          };
        }

        const pending = sanitizePendingMap(dData.pendingReservations as Record<string, unknown> | undefined, nowMs);
        const successfulCount = Number(dData.successfulCount || 0);
        const effectiveUsed = successfulCount + Object.keys(pending).length;

        if (settings.limitEnabled && effectiveUsed >= limit) {
          return {
            allowed: false,
            statusCode: 429 as const,
            errorCode: 'PUBLIC_QUOTA_EXCEEDED' as const,
            reason: buildLimitExceededMessage(limit),
            retryAfterSec: Math.max(60, Math.ceil((Date.parse(nextResetIso) - nowMs) / 1000)),
            dailyUsed: successfulCount,
            dailyLimit: limit,
            remainingDaily: 0,
            limitEnabled: true,
            resetTimezone: settings.resetTimezone,
            nextResetIso,
            dayKey,
            isAnonymous: params.visitorType === 'anonymous',
            isAdmin: false,
            unlimited: false,
            blocked: false,
            persistedIn: 'firestore' as const,
          };
        }

        pending[params.requestId] = nowMs;

        tx.set(
          visitorRef,
          {
            uid: safeUid,
            visitorType: params.visitorType,
            ipHashPrefix,
            firstSeenAtMs: typeof vData.firstSeenAtMs === 'number' ? vData.firstSeenAtMs : nowMs,
            lastSeenAtMs: nowMs,
            lastDayKey: dayKey,
            blocked: Boolean(vData.blocked) && blockedUntilMs !== null && blockedUntilMs > nowMs,
            blockedUntilMs: blockedUntilMs !== null && blockedUntilMs > nowMs ? blockedUntilMs : null,
            blockReason:
              blockedUntilMs !== null && blockedUntilMs > nowMs && typeof vData.blockReason === 'string'
                ? vData.blockReason
                : null,
            totalLifetimeRequests: Number(vData.totalLifetimeRequests || 0),
            totalTokens: Number(vData.totalTokens || 0),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        tx.set(
          dailyRef,
          {
            uid: safeUid,
            dayKey,
            successfulCount,
            failedCount: Number(dData.failedCount || 0),
            pendingReservations: pending,
            committedKeys: committedKeys.slice(-60),
            inputTokens: Number(dData.inputTokens || 0),
            outputTokens: Number(dData.outputTokens || 0),
            totalTokens: Number(dData.totalTokens || 0),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        return {
          allowed: true,
          statusCode: 200 as const,
          dailyUsed: successfulCount,
          dailyLimit: limit,
          remainingDaily: Math.max(0, limit - effectiveUsed - 1),
          limitEnabled: settings.limitEnabled,
          resetTimezone: settings.resetTimezone,
          nextResetIso,
          dayKey,
          isAnonymous: params.visitorType === 'anonymous',
          isAdmin: false,
          unlimited: false,
          blocked: false,
          persistedIn: 'firestore' as const,
        };
      });
    } catch {
      // fall through cleanly to memory fallback if Firestore transaction momentarily fails
    }
  }

  // Memory fallback (used only if Firestore Admin unavailable)
  const mv: MemVisitor = memVisitors.get(safeUid) ?? {
    uid: safeUid,
    visitorType: params.visitorType,
    blocked: false,
    blockedUntilMs: null,
    blockReason: null,
    firstSeenAtMs: nowMs,
    lastSeenAtMs: nowMs,
    totalLifetimeRequests: 0,
    totalTokens: 0,
    ipHashPrefix,
    daily: {},
  };
  mv.lastSeenAtMs = nowMs;
  mv.ipHashPrefix = ipHashPrefix;
  const isBlocked = mv.blocked && (mv.blockedUntilMs === null || mv.blockedUntilMs > nowMs);
  if (isBlocked) {
    memVisitors.set(safeUid, mv);
    return {
      allowed: false,
      statusCode: 403,
      errorCode: 'VISITOR_BLOCKED',
      reason: 'Your visitor access is temporarily suspended due to abuse protection. Please try again later.',
      retryAfterSec: 3600,
      dailyUsed: mv.daily[dayKey]?.successfulCount || 0,
      dailyLimit: limit,
      remainingDaily: 0,
      limitEnabled: settings.limitEnabled,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: params.visitorType === 'anonymous',
      isAdmin: false,
      unlimited: false,
      blocked: true,
      blockedUntilMs: mv.blockedUntilMs,
      persistedIn: 'memory',
    };
  }
  const md = mv.daily[dayKey] ?? {
    successfulCount: 0,
    failedCount: 0,
    pending: {},
    committedKeys: [],
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  md.pending = sanitizePendingMap(md.pending, nowMs);
  if (params.idempotencyKey && md.committedKeys.includes(params.idempotencyKey)) {
    return {
      allowed: true,
      statusCode: 200,
      dailyUsed: md.successfulCount,
      dailyLimit: limit,
      remainingDaily: Math.max(0, limit - md.successfulCount),
      limitEnabled: settings.limitEnabled,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: params.visitorType === 'anonymous',
      isAdmin: false,
      unlimited: false,
      blocked: false,
      alreadyCounted: true,
      persistedIn: 'memory',
    };
  }
  const effectiveUsed = md.successfulCount + Object.keys(md.pending).length;
  if (settings.limitEnabled && effectiveUsed >= limit) {
    mv.daily[dayKey] = md;
    memVisitors.set(safeUid, mv);
    return {
      allowed: false,
      statusCode: 429,
      errorCode: 'PUBLIC_QUOTA_EXCEEDED',
      reason: buildLimitExceededMessage(limit),
      retryAfterSec: Math.max(60, Math.ceil((Date.parse(nextResetIso) - nowMs) / 1000)),
      dailyUsed: md.successfulCount,
      dailyLimit: limit,
      remainingDaily: 0,
      limitEnabled: true,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: params.visitorType === 'anonymous',
      isAdmin: false,
      unlimited: false,
      blocked: false,
      persistedIn: 'memory',
    };
  }
  md.pending[params.requestId] = nowMs;
  mv.daily[dayKey] = md;
  memVisitors.set(safeUid, mv);

  return {
    allowed: true,
    statusCode: 200,
    dailyUsed: md.successfulCount,
    dailyLimit: limit,
    remainingDaily: Math.max(0, limit - effectiveUsed - 1),
    limitEnabled: settings.limitEnabled,
    resetTimezone: settings.resetTimezone,
    nextResetIso,
    dayKey,
    isAnonymous: params.visitorType === 'anonymous',
    isAdmin: false,
    unlimited: false,
    blocked: false,
    persistedIn: 'memory',
  };
}

export async function commitVisitorQuota(params: {
  uid: string;
  isAdmin: boolean;
  isAnonymous: boolean;
  requestId: string;
  idempotencyKey?: string;
  dayKey?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}): Promise<{
  dailyUsed: number;
  dailyLimit: number;
  remainingDaily: number;
  limitEnabled: boolean;
  resetTimezone: string;
  nextResetIso: string;
  dayKey: string;
  isAnonymous: boolean;
  isAdmin: boolean;
  unlimited: boolean;
}> {
  const settings = await getQuotaSettings();
  const dayKey = params.dayKey || getDayKeyForTimezone(settings.resetTimezone);
  const nextResetIso = getNextMidnightResetIso(settings.resetTimezone);
  const inTok = Math.max(0, Math.floor(params.inputTokens || 0));
  const outTok = Math.max(0, Math.floor(params.outputTokens || 0));
  const totTok = Math.max(inTok + outTok, Math.floor(params.totalTokens || 0));
  const db = getAdminFirestore();

  if (params.isAdmin) {
    if (db) {
      try {
        const statsRef = db.collection('dailyUsageStats').doc(dayKey);
        await statsRef.set(
          {
            dayKey,
            adminRequests: FieldValue.increment(1),
            totalRequests: FieldValue.increment(1),
            successfulRequests: FieldValue.increment(1),
            inputTokens: FieldValue.increment(inTok),
            outputTokens: FieldValue.increment(outTok),
            totalTokens: FieldValue.increment(totTok),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      } catch {
        // non-fatal stats update
      }
    }
    const ms = memDailyStats.get(dayKey) ?? {
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      adminRequests: 0,
      activeVisitorIds: new Set<string>(),
      atLimitVisitorIds: new Set<string>(),
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
    ms.adminRequests += 1;
    ms.totalRequests += 1;
    ms.successfulRequests += 1;
    ms.inputTokens += inTok;
    ms.outputTokens += outTok;
    ms.totalTokens += totTok;
    memDailyStats.set(dayKey, ms);

    return {
      dailyUsed: 0,
      dailyLimit: settings.defaultDailyLimit,
      remainingDaily: settings.defaultDailyLimit,
      limitEnabled: settings.limitEnabled,
      resetTimezone: settings.resetTimezone,
      nextResetIso,
      dayKey,
      isAnonymous: false,
      isAdmin: true,
      unlimited: true,
    };
  }

  const safeUid = normalizeVisitorId(params.uid);
  const nowMs = Date.now();
  const limit = settings.defaultDailyLimit;
  const dedupeKey = params.idempotencyKey || params.requestId;

  if (db) {
    const visitorRef = db.collection('visitorUsage').doc(safeUid);
    const dailyRef = visitorRef.collection('daily').doc(dayKey);
    const statsRef = db.collection('dailyUsageStats').doc(dayKey);

    try {
      const committed = await db.runTransaction(async (tx) => {
        const [vSnap, dSnap] = await Promise.all([tx.get(visitorRef), tx.get(dailyRef)]);
        const vData = vSnap.exists ? vSnap.data() || {} : {};
        const dData = dSnap.exists ? dSnap.data() || {} : {};

        const pending = sanitizePendingMap(dData.pendingReservations as Record<string, unknown> | undefined, nowMs);
        delete pending[params.requestId];

        const committedKeys = Array.isArray(dData.committedKeys)
          ? (dData.committedKeys as string[])
          : [];
        const alreadyCommitted = committedKeys.includes(dedupeKey);
        const nextUsed = alreadyCommitted
          ? Number(dData.successfulCount || 0)
          : Number(dData.successfulCount || 0) + 1;
        const nextKeys = alreadyCommitted ? committedKeys : [...committedKeys.slice(-59), dedupeKey];
        const reachedLimitNow = !alreadyCommitted && settings.limitEnabled && nextUsed === limit;
        const isFirstToday = !alreadyCommitted && Number(dData.successfulCount || 0) === 0;

        tx.set(
          dailyRef,
          {
            uid: safeUid,
            dayKey,
            successfulCount: nextUsed,
            pendingReservations: pending,
            committedKeys: nextKeys,
            inputTokens: Number(dData.inputTokens || 0) + (alreadyCommitted ? 0 : inTok),
            outputTokens: Number(dData.outputTokens || 0) + (alreadyCommitted ? 0 : outTok),
            totalTokens: Number(dData.totalTokens || 0) + (alreadyCommitted ? 0 : totTok),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        tx.set(
          visitorRef,
          {
            uid: safeUid,
            lastSeenAtMs: nowMs,
            lastDayKey: dayKey,
            dailyUsedToday: nextUsed,
            totalLifetimeRequests: Number(vData.totalLifetimeRequests || 0) + (alreadyCommitted ? 0 : 1),
            totalTokens: Number(vData.totalTokens || 0) + (alreadyCommitted ? 0 : totTok),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        if (!alreadyCommitted) {
          tx.set(
            statsRef,
            {
              dayKey,
              totalRequests: FieldValue.increment(1),
              successfulRequests: FieldValue.increment(1),
              activeVisitors: FieldValue.increment(isFirstToday ? 1 : 0),
              visitorsAtLimit: FieldValue.increment(reachedLimitNow ? 1 : 0),
              inputTokens: FieldValue.increment(inTok),
              outputTokens: FieldValue.increment(outTok),
              totalTokens: FieldValue.increment(totTok),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }

        return nextUsed;
      });

      return {
        dailyUsed: committed,
        dailyLimit: limit,
        remainingDaily: Math.max(0, limit - committed),
        limitEnabled: settings.limitEnabled,
        resetTimezone: settings.resetTimezone,
        nextResetIso,
        dayKey,
        isAnonymous: params.isAnonymous,
        isAdmin: false,
        unlimited: false,
      };
    } catch {
      // fall through cleanly to memory update
    }
  }

  const mv = memVisitors.get(safeUid);
  let nextUsed = 1;
  if (mv) {
    const md = mv.daily[dayKey] ?? {
      successfulCount: 0,
      failedCount: 0,
      pending: {},
      committedKeys: [],
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
    delete md.pending[params.requestId];
    if (!md.committedKeys.includes(dedupeKey)) {
      md.successfulCount += 1;
      md.committedKeys.push(dedupeKey);
      if (md.committedKeys.length > 60) md.committedKeys.shift();
      md.inputTokens += inTok;
      md.outputTokens += outTok;
      md.totalTokens += totTok;
      mv.totalLifetimeRequests += 1;
      mv.totalTokens += totTok;
    }
    nextUsed = md.successfulCount;
    mv.daily[dayKey] = md;
    mv.lastSeenAtMs = nowMs;
  }

  const ms = memDailyStats.get(dayKey) ?? {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    adminRequests: 0,
    activeVisitorIds: new Set<string>(),
    atLimitVisitorIds: new Set<string>(),
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  ms.totalRequests += 1;
  ms.successfulRequests += 1;
  ms.activeVisitorIds.add(safeUid);
  if (settings.limitEnabled && nextUsed >= limit) ms.atLimitVisitorIds.add(safeUid);
  ms.inputTokens += inTok;
  ms.outputTokens += outTok;
  ms.totalTokens += totTok;
  memDailyStats.set(dayKey, ms);

  return {
    dailyUsed: nextUsed,
    dailyLimit: limit,
    remainingDaily: Math.max(0, limit - nextUsed),
    limitEnabled: settings.limitEnabled,
    resetTimezone: settings.resetTimezone,
    nextResetIso,
    dayKey,
    isAnonymous: params.isAnonymous,
    isAdmin: false,
    unlimited: false,
  };
}

export async function releaseVisitorQuota(params: {
  uid: string;
  isAdmin: boolean;
  requestId: string;
  dayKey?: string;
}): Promise<void> {
  const settings = await getQuotaSettings();
  const dayKey = params.dayKey || getDayKeyForTimezone(settings.resetTimezone);
  const safeUid = normalizeVisitorId(params.uid);
  const nowMs = Date.now();
  const db = getAdminFirestore();

  if (db) {
    try {
      const statsRef = db.collection('dailyUsageStats').doc(dayKey);
      if (params.isAdmin) {
        await statsRef.set(
          {
            dayKey,
            totalRequests: FieldValue.increment(1),
            failedRequests: FieldValue.increment(1),
            adminRequests: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return;
      }
      const dailyRef = db.collection('visitorUsage').doc(safeUid).collection('daily').doc(dayKey);
      await db.runTransaction(async (tx) => {
        const dSnap = await tx.get(dailyRef);
        const dData = dSnap.exists ? dSnap.data() || {} : {};
        const pending = sanitizePendingMap(dData.pendingReservations as Record<string, unknown> | undefined, nowMs);
        delete pending[params.requestId];
        tx.set(
          dailyRef,
          {
            uid: safeUid,
            dayKey,
            failedCount: Number(dData.failedCount || 0) + 1,
            pendingReservations: pending,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        tx.set(
          statsRef,
          {
            dayKey,
            totalRequests: FieldValue.increment(1),
            failedRequests: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      });
      return;
    } catch {
      // fall through cleanly to memory cleanup
    }
  }

  const mv = memVisitors.get(safeUid);
  if (mv?.daily[dayKey]) {
    delete mv.daily[dayKey].pending[params.requestId];
    mv.daily[dayKey].failedCount += 1;
  }
  const ms = memDailyStats.get(dayKey) ?? {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    adminRequests: 0,
    activeVisitorIds: new Set<string>(),
    atLimitVisitorIds: new Set<string>(),
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  ms.totalRequests += 1;
  ms.failedRequests += 1;
  if (params.isAdmin) ms.adminRequests += 1;
  memDailyStats.set(dayKey, ms);
}

export async function getAdminDashboardMetrics(): Promise<AdminDashboardMetrics> {
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const nextResetIso = getNextMidnightResetIso(settings.resetTimezone);
  const db = getAdminFirestore();

  let totalPublicVisitors = 0;
  let dailyTrend: DailyStatsSummary[] = [];

  if (db) {
    try {
      const [visitorsCountSnap, statsSnap] = await Promise.all([
        db.collection('visitorUsage').count().get(),
        db.collection('dailyUsageStats').orderBy('dayKey', 'desc').limit(90).get(),
      ]);
      totalPublicVisitors = visitorsCountSnap.data().count;
      dailyTrend = statsSnap.docs.map((d) => {
        const x = d.data() || {};
        return {
          dayKey: String(x.dayKey || d.id),
          totalRequests: Number(x.totalRequests || 0),
          successfulRequests: Number(x.successfulRequests || 0),
          failedRequests: Number(x.failedRequests || 0),
          adminRequests: Number(x.adminRequests || 0),
          activeVisitors: Number(x.activeVisitors || 0),
          visitorsAtLimit: Number(x.visitorsAtLimit || 0),
          inputTokens: Number(x.inputTokens || 0),
          outputTokens: Number(x.outputTokens || 0),
          totalTokens: Number(x.totalTokens || 0),
        };
      });
    } catch {
      // fall through to memory summary
    }
  } else {
    totalPublicVisitors = memVisitors.size;
    dailyTrend = [...memDailyStats.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 90)
      .map(([dk, s]) => ({
        dayKey: dk,
        totalRequests: s.totalRequests,
        successfulRequests: s.successfulRequests,
        failedRequests: s.failedRequests,
        adminRequests: s.adminRequests,
        activeVisitors: s.activeVisitorIds.size,
        visitorsAtLimit: s.atLimitVisitorIds.size,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
        totalTokens: s.totalTokens,
      }));
  }

  const today = dailyTrend.find((d) => d.dayKey === dayKey) ?? {
    dayKey,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    adminRequests: 0,
    activeVisitors: 0,
    visitorsAtLimit: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };

  const publicSuccessfulToday = Math.max(0, today.successfulRequests - today.adminRequests);
  const avgPerVisitor =
    today.activeVisitors > 0 ? Math.round((publicSuccessfulToday / today.activeVisitors) * 100) / 100 : 0;

  const monthlyMap = new Map<
    string,
    {
      monthKey: string;
      totalRequests: number;
      successfulRequests: number;
      failedRequests: number;
      adminRequests: number;
      totalTokens: number;
    }
  >();
  for (const d of dailyTrend) {
    const mk = d.dayKey.slice(0, 7);
    const cur = monthlyMap.get(mk) ?? {
      monthKey: mk,
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      adminRequests: 0,
      totalTokens: 0,
    };
    cur.totalRequests += d.totalRequests;
    cur.successfulRequests += d.successfulRequests;
    cur.failedRequests += d.failedRequests;
    cur.adminRequests += d.adminRequests;
    cur.totalTokens += d.totalTokens;
    monthlyMap.set(mk, cur);
  }

  return {
    dayKey,
    resetTimezone: settings.resetTimezone,
    nextResetIso,
    settings,
    persistedIn: db ? 'firestore' : 'memory',
    totalPublicVisitors,
    totalRequestsToday: today.totalRequests,
    successfulRequestsToday: today.successfulRequests,
    failedRequestsToday: today.failedRequests,
    adminRequestsToday: today.adminRequests,
    activeVisitorsToday: today.activeVisitors,
    visitorsAtLimitToday: today.visitorsAtLimit,
    averageRequestsPerVisitor: avgPerVisitor,
    geminiTokensToday: {
      inputTokens: today.inputTokens,
      outputTokens: today.outputTokens,
      totalTokens: today.totalTokens,
      billingEstimateNote:
        today.totalTokens > 0
          ? 'Exact token counts recorded from Gemini usageMetadata. Actual billed cost depends on your Google Cloud/AI Studio billing tier and model pricing.'
          : 'No Gemini billing data connected. Token counts populate automatically as requests return usageMetadata.',
    },
    dailyTrend: dailyTrend.slice(0, 14),
    monthlySummary: [...monthlyMap.values()].sort((a, b) => b.monthKey.localeCompare(a.monthKey)),
  };
}

export async function listAdminVisitors(params?: {
  query?: string;
  limit?: number;
}): Promise<VisitorUsageSummaryItem[]> {
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const nowMs = Date.now();
  const q = (params?.query || '').trim().toLowerCase();
  const maxItems = Math.min(200, Math.max(1, params?.limit || 80));
  const db = getAdminFirestore();

  let items: VisitorUsageSummaryItem[] = [];

  if (db) {
    try {
      const snap = await db
        .collection('visitorUsage')
        .orderBy('lastSeenAtMs', 'desc')
        .limit(maxItems)
        .get();

      const dailySnaps = await Promise.all(
        snap.docs.map((docSnap) =>
          docSnap.ref.collection('daily').doc(dayKey).get().catch(() => null)
        )
      );

      items = snap.docs.map((docSnap, idx) => {
        const v = docSnap.data() || {};
        const d = dailySnaps[idx]?.exists ? dailySnaps[idx]!.data() || {} : {};
        const blockedUntilMs = typeof v.blockedUntilMs === 'number' ? v.blockedUntilMs : null;
        const isBlocked = Boolean(v.blocked) && (blockedUntilMs === null || blockedUntilMs > nowMs);
        const dailyUsed = Number(d.successfulCount || 0);
        return {
          uid: docSnap.id,
          visitorType:
            v.visitorType === 'signed_in' || v.visitorType === 'ip_session' ? v.visitorType : 'anonymous',
          dayKey,
          dailyUsed,
          dailyLimit: settings.defaultDailyLimit,
          remainingDaily: Math.max(0, settings.defaultDailyLimit - dailyUsed),
          failedToday: Number(d.failedCount || 0),
          totalLifetimeRequests: Number(v.totalLifetimeRequests || 0),
          totalTokens: Number(v.totalTokens || 0),
          blocked: isBlocked,
          blockedUntilMs: isBlocked ? blockedUntilMs : null,
          blockReason: isBlocked && typeof v.blockReason === 'string' ? v.blockReason : null,
          firstSeenAtMs: Number(v.firstSeenAtMs || 0),
          lastSeenAtMs: Number(v.lastSeenAtMs || 0),
          ipHashPrefix: typeof v.ipHashPrefix === 'string' ? v.ipHashPrefix : '—',
        };
      });
    } catch {
      items = [];
    }
  } else {
    items = [...memVisitors.values()]
      .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs)
      .slice(0, maxItems)
      .map((v) => {
        const d = v.daily[dayKey];
        const isBlocked = v.blocked && (v.blockedUntilMs === null || v.blockedUntilMs > nowMs);
        const used = d?.successfulCount || 0;
        return {
          uid: v.uid,
          visitorType: v.visitorType,
          dayKey,
          dailyUsed: used,
          dailyLimit: settings.defaultDailyLimit,
          remainingDaily: Math.max(0, settings.defaultDailyLimit - used),
          failedToday: d?.failedCount || 0,
          totalLifetimeRequests: v.totalLifetimeRequests,
          totalTokens: v.totalTokens,
          blocked: isBlocked,
          blockedUntilMs: isBlocked ? v.blockedUntilMs : null,
          blockReason: isBlocked ? v.blockReason : null,
          firstSeenAtMs: v.firstSeenAtMs,
          lastSeenAtMs: v.lastSeenAtMs,
          ipHashPrefix: v.ipHashPrefix,
        };
      });
  }

  if (q) {
    items = items.filter(
      (item) =>
        item.uid.toLowerCase().includes(q) ||
        item.ipHashPrefix.toLowerCase().includes(q) ||
        item.visitorType.toLowerCase().includes(q)
    );
  }
  return items;
}

export async function getAdminVisitorDetail(uid: string): Promise<{
  visitor: VisitorUsageSummaryItem | null;
  history: Array<{
    dayKey: string;
    successfulCount: number;
    failedCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  }>;
}> {
  const safeUid = normalizeVisitorId(uid);
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const db = getAdminFirestore();
  const nowMs = Date.now();

  if (db) {
    try {
      const vRef = db.collection('visitorUsage').doc(safeUid);
      const [vSnap, histSnap] = await Promise.all([
        vRef.get(),
        vRef.collection('daily').orderBy('dayKey', 'desc').limit(30).get(),
      ]);
      if (!vSnap.exists) return { visitor: null, history: [] };
      const v = vSnap.data() || {};
      const history = histSnap.docs.map((h) => {
        const d = h.data() || {};
        return {
          dayKey: String(d.dayKey || h.id),
          successfulCount: Number(d.successfulCount || 0),
          failedCount: Number(d.failedCount || 0),
          inputTokens: Number(d.inputTokens || 0),
          outputTokens: Number(d.outputTokens || 0),
          totalTokens: Number(d.totalTokens || 0),
        };
      });
      const todayHist = history.find((h) => h.dayKey === dayKey);
      const blockedUntilMs = typeof v.blockedUntilMs === 'number' ? v.blockedUntilMs : null;
      const isBlocked = Boolean(v.blocked) && (blockedUntilMs === null || blockedUntilMs > nowMs);
      const used = todayHist?.successfulCount || 0;
      return {
        visitor: {
          uid: vSnap.id,
          visitorType:
            v.visitorType === 'signed_in' || v.visitorType === 'ip_session' ? v.visitorType : 'anonymous',
          dayKey,
          dailyUsed: used,
          dailyLimit: settings.defaultDailyLimit,
          remainingDaily: Math.max(0, settings.defaultDailyLimit - used),
          failedToday: todayHist?.failedCount || 0,
          totalLifetimeRequests: Number(v.totalLifetimeRequests || 0),
          totalTokens: Number(v.totalTokens || 0),
          blocked: isBlocked,
          blockedUntilMs: isBlocked ? blockedUntilMs : null,
          blockReason: isBlocked && typeof v.blockReason === 'string' ? v.blockReason : null,
          firstSeenAtMs: Number(v.firstSeenAtMs || 0),
          lastSeenAtMs: Number(v.lastSeenAtMs || 0),
          ipHashPrefix: typeof v.ipHashPrefix === 'string' ? v.ipHashPrefix : '—',
        },
        history,
      };
    } catch {
      return { visitor: null, history: [] };
    }
  }

  const mv = memVisitors.get(safeUid);
  if (!mv) return { visitor: null, history: [] };
  const history = Object.entries(mv.daily)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 30)
    .map(([dk, d]) => ({
      dayKey: dk,
      successfulCount: d.successfulCount,
      failedCount: d.failedCount,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      totalTokens: d.totalTokens,
    }));
  const used = mv.daily[dayKey]?.successfulCount || 0;
  const isBlocked = mv.blocked && (mv.blockedUntilMs === null || mv.blockedUntilMs > nowMs);
  return {
    visitor: {
      uid: mv.uid,
      visitorType: mv.visitorType,
      dayKey,
      dailyUsed: used,
      dailyLimit: settings.defaultDailyLimit,
      remainingDaily: Math.max(0, settings.defaultDailyLimit - used),
      failedToday: mv.daily[dayKey]?.failedCount || 0,
      totalLifetimeRequests: mv.totalLifetimeRequests,
      totalTokens: mv.totalTokens,
      blocked: isBlocked,
      blockedUntilMs: isBlocked ? mv.blockedUntilMs : null,
      blockReason: isBlocked ? mv.blockReason : null,
      firstSeenAtMs: mv.firstSeenAtMs,
      lastSeenAtMs: mv.lastSeenAtMs,
      ipHashPrefix: mv.ipHashPrefix,
    },
    history,
  };
}

export async function resetVisitorQuotaAsAdmin(params: {
  targetUid: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ ok: boolean; dayKey: string }> {
  const safeUid = normalizeVisitorId(params.targetUid);
  const settings = await getQuotaSettings();
  const dayKey = getDayKeyForTimezone(settings.resetTimezone);
  const db = getAdminFirestore();

  if (db) {
    const vRef = db.collection('visitorUsage').doc(safeUid);
    const dRef = vRef.collection('daily').doc(dayKey);
    await db.runTransaction(async (tx) => {
      tx.set(
        dRef,
        {
          uid: safeUid,
          dayKey,
          successfulCount: 0,
          pendingReservations: {},
          committedKeys: [],
          resetBy: params.actorEmail || params.actorUid,
          resetAtMs: Date.now(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      tx.set(
        vRef,
        {
          dailyUsedToday: 0,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  } else {
    const mv = memVisitors.get(safeUid);
    if (mv?.daily[dayKey]) {
      mv.daily[dayKey].successfulCount = 0;
      mv.daily[dayKey].pending = {};
      mv.daily[dayKey].committedKeys = [];
    }
  }

  await recordAdminAuditLog({
    action: 'reset_visitor_quota',
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    targetUid: safeUid,
    details: `Reset daily quota for ${dayKey} (${settings.resetTimezone})`,
  });

  return { ok: true, dayKey };
}

export async function setVisitorBlockedAsAdmin(params: {
  targetUid: string;
  blocked: boolean;
  durationHours?: number;
  reason?: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ ok: boolean; blocked: boolean; blockedUntilMs: number | null }> {
  const safeUid = normalizeVisitorId(params.targetUid);
  const durationHours =
    params.durationHours && Number.isFinite(params.durationHours) && params.durationHours > 0
      ? Math.min(24 * 90, params.durationHours)
      : 24;
  const blockedUntilMs = params.blocked ? Date.now() + durationHours * 3600 * 1000 : null;
  const blockReason = params.blocked
    ? String(params.reason || 'Temporarily blocked by administrator').slice(0, 240)
    : null;
  const db = getAdminFirestore();

  if (db) {
    await db
      .collection('visitorUsage')
      .doc(safeUid)
      .set(
        {
          uid: safeUid,
          blocked: params.blocked,
          blockedUntilMs,
          blockReason,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } else {
    const mv = memVisitors.get(safeUid);
    if (mv) {
      mv.blocked = params.blocked;
      mv.blockedUntilMs = blockedUntilMs;
      mv.blockReason = blockReason;
    }
  }

  await recordAdminAuditLog({
    action: params.blocked ? 'block_visitor' : 'unblock_visitor',
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    targetUid: safeUid,
    details: params.blocked
      ? `Blocked for ${durationHours}h${blockReason ? ` (${blockReason})` : ''}`
      : 'Unblocked visitor access',
  });

  return { ok: true, blocked: params.blocked, blockedUntilMs };
}

export async function listAdminAuditLogs(limit = 60): Promise<AdminAuditLogEntry[]> {
  const maxItems = Math.min(200, Math.max(1, limit));
  const db = getAdminFirestore();
  if (db) {
    try {
      const snap = await db
        .collection('adminAuditLogs')
        .orderBy('createdAtMs', 'desc')
        .limit(maxItems)
        .get();
      return snap.docs.map((d) => {
        const x = d.data() || {};
        return {
          id: d.id,
          action: String(x.action || ''),
          actorUid: String(x.actorUid || ''),
          actorEmail: String(x.actorEmail || ''),
          ...(typeof x.targetUid === 'string' ? { targetUid: x.targetUid } : {}),
          details: String(x.details || ''),
          createdAtMs: Number(x.createdAtMs || 0),
          createdAtIso: String(x.createdAtIso || ''),
        };
      });
    } catch {
      return memAuditLogs.slice(0, maxItems);
    }
  }
  return memAuditLogs.slice(0, maxItems);
}
