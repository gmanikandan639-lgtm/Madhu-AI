export interface LatencyMetricEntry {
  timestampIso: string;
  endpoint: string;
  taskType: string;
  modelUsed: string;
  streamed: boolean;
  cacheHit: boolean;
  ttftMs: number;
  firstSentenceMs: number | null;
  totalMs: number;
  status: 'ok' | 'error' | 'timeout';
}

const MAX_METRICS_HISTORY = 120;
const metricsHistory: LatencyMetricEntry[] = [];

export function recordResponseMetric(entry: Omit<LatencyMetricEntry, 'timestampIso'>): void {
  metricsHistory.push({
    ...entry,
    timestampIso: new Date().toISOString(),
  });
  if (metricsHistory.length > MAX_METRICS_HISTORY) {
    metricsHistory.shift();
  }
}

export function getResponseMetricsSummary() {
  const totalRequests = metricsHistory.length;
  const okEntries = metricsHistory.filter((m) => m.status === 'ok');
  const errorCount = metricsHistory.filter((m) => m.status === 'error').length;
  const timeoutCount = metricsHistory.filter((m) => m.status === 'timeout').length;
  const cacheHits = metricsHistory.filter((m) => m.cacheHit).length;

  const avg = (nums: number[]) =>
    nums.length === 0 ? null : Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);

  const ttfts = okEntries.map((m) => m.ttftMs).filter((n) => n >= 0);
  const firstSentences = okEntries
    .map((m) => m.firstSentenceMs)
    .filter((n): n is number => typeof n === 'number' && n >= 0);
  const totals = okEntries.map((m) => m.totalMs).filter((n) => n >= 0);

  const modelBreakdown: Record<string, number> = {};
  for (const m of metricsHistory) {
    if (!m.modelUsed) continue;
    modelBreakdown[m.modelUsed] = (modelBreakdown[m.modelUsed] || 0) + 1;
  }

  return {
    sampleCount: totalRequests,
    successCount: okEntries.length,
    errorCount,
    timeoutCount,
    errorRatePct: totalRequests > 0 ? Math.round(((errorCount + timeoutCount) / totalRequests) * 1000) / 10 : 0,
    cacheHitCount: cacheHits,
    avgTtftMs: avg(ttfts),
    avgFirstSentenceMs: avg(firstSentences),
    avgTotalMs: avg(totals),
    modelBreakdown,
    recent: metricsHistory.slice(-15).reverse(),
  };
}
