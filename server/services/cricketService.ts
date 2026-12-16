import { getCachedValue, setCachedValue } from './cache.ts';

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

interface CricApiScoreItem {
  r?: number;
  w?: number;
  o?: number;
  inning?: string;
}

interface CricApiMatchItem {
  id?: string;
  name?: string;
  matchType?: string;
  status?: string;
  venue?: string;
  date?: string;
  dateTimeGMT?: string;
  teams?: string[];
  score?: CricApiScoreItem[];
  matchStarted?: boolean;
  matchEnded?: boolean;
}

interface CricApiScorecardData {
  id?: string;
  name?: string;
  matchType?: string;
  status?: string;
  venue?: string;
  dateTimeGMT?: string;
  teams?: string[];
  score?: CricApiScoreItem[];
  matchStarted?: boolean;
  matchEnded?: boolean;
  scorecard?: Array<{
    inning?: string;
    batting?: Array<{
      batsman?: { name?: string };
      'dismissal-text'?: string;
      dismissal?: string;
      r?: number;
      b?: number;
      '4s'?: number;
      '6s'?: number;
      sr?: number | string;
    }>;
    bowling?: Array<{
      bowler?: { name?: string };
      o?: number | string;
      m?: number;
      r?: number;
      w?: number;
      eco?: number | string;
    }>;
  }>;
}

const KNOWN_TEAM_TOKENS = [
  'india',
  'australia',
  'england',
  'sri lanka',
  'pakistan',
  'new zealand',
  'south africa',
  'west indies',
  'bangladesh',
  'afghanistan',
  'ireland',
  'zimbabwe',
  'csk',
  'chennai super kings',
  'rcb',
  'royal challengers',
  'mi',
  'mumbai indians',
  'kkr',
  'kolkata knight riders',
  'srh',
  'sunrisers',
  'rr',
  'rajasthan royals',
  'dc',
  'delhi capitals',
  'pbks',
  'punjab kings',
  'gt',
  'gujarat titans',
  'lsg',
  'lucknow super giants',
];

export function isCricketApiConfigured(): boolean {
  return Boolean((process.env.CRICKET_API_KEY || '').trim());
}

async function fetchCricApiJson<T>(endpoint: string, params: Record<string, string>): Promise<T> {
  const apiKey = (process.env.CRICKET_API_KEY || '').trim();
  const baseUrl = ((process.env.CRICKET_API_BASE_URL || '').trim() || 'https://api.cricapi.com/v1').replace(/\/$/, '');
  const qs = new URLSearchParams({ apikey: apiKey, ...params });
  const url = `${baseUrl}/${endpoint}?${qs.toString()}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(7000),
  });

  if (!res.ok) {
    throw new Error(`Cricket provider returned HTTP ${res.status}`);
  }

  const json = (await res.json()) as { status?: string; reason?: string; data?: T };
  if (json.status && json.status.toLowerCase() === 'failure') {
    throw new Error(json.reason || 'Cricket provider rejected the request.');
  }
  if (!json.data) {
    throw new Error('Cricket provider returned empty match data.');
  }
  return json.data;
}

function scoreMatchRelevance(match: CricApiMatchItem, promptLower: string): number {
  let score = 0;
  const hay = `${match.name || ''} ${(match.teams || []).join(' ')} ${match.matchType || ''}`.toLowerCase();

  for (const token of KNOWN_TEAM_TOKENS) {
    if (promptLower.includes(token) && hay.includes(token)) {
      score += 25;
    }
  }
  if (promptLower.includes('odi') && (match.matchType || '').toLowerCase() === 'odi') score += 15;
  if (promptLower.includes('t20') && (match.matchType || '').toLowerCase().includes('t20')) score += 15;
  if (promptLower.includes('test') && (match.matchType || '').toLowerCase() === 'test') score += 15;
  if (match.matchStarted && !match.matchEnded) score += 20;
  else if (match.matchStarted) score += 5;

  return score;
}

function formatRunRate(runs?: number, overs?: number | string): string | undefined {
  if (typeof runs !== 'number' || overs === undefined) return undefined;
  const oversNum = typeof overs === 'number' ? overs : Number(overs);
  if (!Number.isFinite(oversNum) || oversNum <= 0) return undefined;
  const completedOvers = Math.floor(oversNum);
  const balls = Math.round((oversNum - completedOvers) * 10);
  const effectiveOvers = completedOvers + balls / 6;
  if (effectiveOvers <= 0) return undefined;
  return (runs / effectiveOvers).toFixed(2);
}

export async function fetchLiveCricketData(opts: {
  prompt: string;
  matchId?: string;
  forceRefresh?: boolean;
}): Promise<{ configured: boolean; card?: LiveCricketCard; error?: string }> {
  if (!isCricketApiConfigured()) {
    return {
      configured: false,
    };
  }

  const promptLower = (opts.prompt || '').toLowerCase();
  const cacheKey = opts.matchId
    ? `cricket:match:${opts.matchId}`
    : `cricket:query:${promptLower.slice(0, 120)}`;

  if (!opts.forceRefresh) {
    const cached = getCachedValue<LiveCricketCard>(cacheKey);
    if (cached) {
      return { configured: true, card: cached };
    }
  }

  try {
    let targetMatchId = opts.matchId?.trim();
    let bestMatch: CricApiMatchItem | undefined;

    const currentMatches = await fetchCricApiJson<CricApiMatchItem[]>('currentMatches', { offset: '0' });

    if (targetMatchId) {
      bestMatch = currentMatches.find((m) => m.id === targetMatchId);
    } else if (Array.isArray(currentMatches) && currentMatches.length > 0) {
      const sorted = [...currentMatches].sort(
        (a, b) => scoreMatchRelevance(b, promptLower) - scoreMatchRelevance(a, promptLower)
      );
      bestMatch = sorted[0];
      targetMatchId = bestMatch?.id;
    }

    let scorecardData: CricApiScorecardData | undefined;
    if (targetMatchId) {
      try {
        scorecardData = await fetchCricApiJson<CricApiScorecardData>('match_scorecard', {
          id: targetMatchId,
        });
      } catch {
        try {
          scorecardData = await fetchCricApiJson<CricApiScorecardData>('match_info', {
            id: targetMatchId,
          });
        } catch {
          scorecardData = undefined;
        }
      }
    }

    let upcomingFixtures: LiveCricketCard['upcomingFixtures'];
    if (/\b(upcoming|schedule|fixture|fixtures|next\s+match|calendar)\b/.test(promptLower)) {
      try {
        const allMatches = await fetchCricApiJson<CricApiMatchItem[]>('matches', { offset: '0' });
        upcomingFixtures = allMatches
          .filter((m) => !m.matchStarted)
          .slice(0, 6)
          .map((m) => ({
            name: m.name || 'Scheduled Match',
            matchType: m.matchType,
            dateTimeGMT: m.dateTimeGMT || m.date,
            venue: m.venue,
            status: m.status || 'Scheduled',
          }));
      } catch {
        upcomingFixtures = undefined;
      }
    }

    const src = scorecardData || bestMatch;
    if (!src) {
      return {
        configured: true,
        card: {
          providerConfigured: true,
          providerName: 'CricketData (CricAPI)',
          name: 'Live Cricket Feed',
          status: 'No active or matching cricket match was returned by the provider right now.',
          isLive: false,
          innings: [],
          upcomingFixtures,
          lastUpdatedIso: new Date().toISOString(),
          sourceUrl: 'https://cricketdata.org/',
        },
      };
    }

    const baseScores = src.score || bestMatch?.score || [];
    const detailedScorecard = scorecardData?.scorecard || [];

    const innings: CricketInningsScore[] = baseScores.map((sc, idx) => {
      const detail = detailedScorecard[idx];
      return {
        inning: sc.inning || detail?.inning || `Innings ${idx + 1}`,
        runs: typeof sc.r === 'number' ? sc.r : 0,
        wickets: typeof sc.w === 'number' ? sc.w : 0,
        overs: sc.o ?? 0,
        runRate: formatRunRate(sc.r, sc.o),
        batters: detail?.batting?.slice(0, 11).map((b) => ({
          name: b.batsman?.name || 'Batter',
          dismissal: b['dismissal-text'] || b.dismissal || 'not out',
          runs: b.r ?? 0,
          balls: b.b ?? 0,
          fours: b['4s'] ?? 0,
          sixes: b['6s'] ?? 0,
          strikeRate: b.sr !== undefined ? String(b.sr) : '0.0',
        })),
        bowlers: detail?.bowling?.slice(0, 8).map((bw) => ({
          name: bw.bowler?.name || 'Bowler',
          overs: bw.o !== undefined ? String(bw.o) : '0',
          maidens: bw.m ?? 0,
          runs: bw.r ?? 0,
          wickets: bw.w ?? 0,
          economy: bw.eco !== undefined ? String(bw.eco) : '0.0',
        })),
      };
    });

    const isLive = Boolean((src.matchStarted ?? bestMatch?.matchStarted) && !(src.matchEnded ?? bestMatch?.matchEnded));

    const card: LiveCricketCard = {
      providerConfigured: true,
      providerName: 'CricketData (CricAPI)',
      matchId: src.id || targetMatchId,
      name: src.name || bestMatch?.name || 'Cricket Match',
      matchType: src.matchType || bestMatch?.matchType,
      status: src.status || bestMatch?.status || 'Match status unavailable',
      venue: src.venue || bestMatch?.venue,
      dateTimeGMT: src.dateTimeGMT || bestMatch?.dateTimeGMT,
      matchStarted: src.matchStarted ?? bestMatch?.matchStarted,
      matchEnded: src.matchEnded ?? bestMatch?.matchEnded,
      isLive,
      teams: src.teams || bestMatch?.teams,
      innings,
      upcomingFixtures,
      lastUpdatedIso: new Date().toISOString(),
      sourceUrl: 'https://cricketdata.org/',
    };

    setCachedValue(cacheKey, card, 20_000);
    return { configured: true, card };
  } catch (err) {
    return {
      configured: true,
      error: err instanceof Error ? err.message : 'Unable to reach live cricket data provider.',
    };
  }
}
