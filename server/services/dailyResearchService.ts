import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ThinkingLevel, Type } from '@google/genai';
import { getAdminFirestore } from '../firebaseAdmin.ts';
import { generateTextResilient } from '../gemini.ts';
import { sanitizeHttpUrl } from './webSearchService.ts';

export type ResearchCategory =
  | 'AI & Models'
  | 'Technology & Software'
  | 'Productivity & Work'
  | 'India & Digital Economy';

export type VerificationStatus = 'verified_fact' | 'developing_report' | 'expert_opinion' | 'uncertain';

export interface DailyDiscoveryItem {
  id: string;
  dateKey: string;
  category: ResearchCategory;
  title: string;
  summary: string;
  verificationStatus: VerificationStatus;
  sourceName: string;
  sourceUrl: string;
  publishedAt: string;
  retrievedAtIso: string;
}

export interface DailyDigestRecord {
  id: string;
  dateKey: string;
  headline: string;
  digestMarkdown: string;
  itemCount: number;
  generatedAtIso: string;
}

export interface DailyDiscoveriesBundle {
  dateKey: string;
  digest: DailyDigestRecord | null;
  items: DailyDiscoveryItem[];
  lastRunIso: string | null;
  nextScheduledIso: string | null;
  persistedIn: 'firestore' | 'server_store';
}

const DATA_FILE = process.env.VERCEL
  ? '/tmp/madhu_daily_discoveries.json'
  : path.resolve(process.cwd(), '.madhu-data', 'daily_discoveries.json');

interface PersistedResearchState {
  digest: DailyDigestRecord | null;
  items: DailyDiscoveryItem[];
  lastRunIso: string | null;
}

let inMemoryState: PersistedResearchState | null = null;
let runInProgress: Promise<DailyDiscoveriesBundle> | null = null;

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function readLocalResearchState(): PersistedResearchState {
  if (inMemoryState) return inMemoryState;
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8')) as Partial<PersistedResearchState>;
      inMemoryState = {
        digest: parsed.digest || null,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        lastRunIso: parsed.lastRunIso || null,
      };
      return inMemoryState;
    }
  } catch {
    // ignore corrupt cache file
  }
  inMemoryState = { digest: null, items: [], lastRunIso: null };
  return inMemoryState;
}

function writeLocalResearchState(state: PersistedResearchState): void {
  const cutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const filteredItems = state.items
    .filter((item) => {
      const t = Date.parse(item.retrievedAtIso);
      return Number.isNaN(t) || t >= cutoffMs;
    })
    .slice(0, 40);

  const nextState: PersistedResearchState = {
    digest: state.digest,
    items: filteredItems,
    lastRunIso: state.lastRunIso,
  };
  inMemoryState = nextState;
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(nextState, null, 2), 'utf-8');
  } catch {
    // keep in memory if filesystem is read-only
  }
}

interface RawFeedCandidate {
  category: ResearchCategory;
  title: string;
  url: string;
  sourceName: string;
  publishedAt: string;
  snippet: string;
}

const APPROVED_FEEDS: Array<{ category: ResearchCategory; publisher: string; url: string }> = [
  {
    category: 'AI & Models',
    publisher: 'Google News · AI Research',
    url: 'https://news.google.com/rss/search?q=artificial+intelligence+OR+LLM+when:2d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    category: 'Technology & Software',
    publisher: 'Google News · Technology',
    url: 'https://news.google.com/rss/search?q=software+engineering+OR+cloud+computing+when:2d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    category: 'Productivity & Work',
    publisher: 'Google News · AI Productivity',
    url: 'https://news.google.com/rss/search?q=workplace+productivity+tools+OR+excel+automation+when:3d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    category: 'India & Digital Economy',
    publisher: 'Reserve Bank of India',
    url: 'https://www.rbi.org.in/pressreleases_rss.xml',
  },
];

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchCategoryFeedCandidates(feed: {
  category: ResearchCategory;
  publisher: string;
  url: string;
}): Promise<RawFeedCandidate[]> {
  try {
    const res = await fetch(feed.url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MadhuResearchBot/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
    const out: RawFeedCandidate[] = [];

    for (const m of matches) {
      const block = m[1];
      const title = decodeXml(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
      const url = sanitizeHttpUrl(decodeXml(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || ''));
      const pubDate = decodeXml(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '');
      const source = decodeXml(block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '') || feed.publisher;
      const snippet = decodeXml(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '').slice(0, 260);
      if (!title || !url) continue;

      // Reject stale items older than 7 days
      if (pubDate) {
        const parsedMs = Date.parse(pubDate);
        if (!Number.isNaN(parsedMs) && Date.now() - parsedMs > 7 * 24 * 60 * 60 * 1000) {
          continue;
        }
      }

      out.push({
        category: feed.category,
        title: title.slice(0, 200),
        url,
        sourceName: source.slice(0, 100),
        publishedAt: pubDate || new Date().toUTCString(),
        snippet,
      });
      if (out.length >= 4) break;
    }
    return out;
  } catch {
    return [];
  }
}

function deduplicateCandidates(candidates: RawFeedCandidate[]): RawFeedCandidate[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const result: RawFeedCandidate[] = [];

  for (const c of candidates) {
    const normUrl = c.url.split('#')[0].trim().toLowerCase();
    const normTitle = c.title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 65);
    if (seenUrls.has(normUrl) || seenTitles.has(normTitle)) continue;
    seenUrls.add(normUrl);
    seenTitles.add(normTitle);
    result.push(c);
  }
  return result.slice(0, 12);
}

export async function runScheduledDailyResearchJob(): Promise<DailyDiscoveriesBundle> {
  if (runInProgress) return runInProgress;

  runInProgress = (async () => {
    const dateKey = todayDateKey();
    const retrievedAtIso = new Date().toISOString();

    const feedBatches = await Promise.allSettled(
      APPROVED_FEEDS.map((feed) => fetchCategoryFeedCandidates(feed))
    );

    const rawCandidates: RawFeedCandidate[] = [];
    for (const batch of feedBatches) {
      if (batch.status === 'fulfilled') {
        rawCandidates.push(...batch.value);
      }
    }

    const candidates = deduplicateCandidates(rawCandidates);

    let items: DailyDiscoveryItem[] = candidates.map((c) => {
      const idHash = crypto.createHash('sha256').update(c.url).digest('hex').slice(0, 12);
      return {
        id: `disc_${dateKey.replace(/-/g, '')}_${idHash}`,
        dateKey,
        category: c.category,
        title: c.title,
        summary: c.snippet || `${c.title} reported by ${c.sourceName}.`,
        verificationStatus: c.sourceName.toLowerCase().includes('reserve bank')
          ? 'verified_fact'
          : 'developing_report',
        sourceName: c.sourceName,
        sourceUrl: c.url,
        publishedAt: c.publishedAt,
        retrievedAtIso,
      };
    });

    let digest: DailyDigestRecord = {
      id: `digest_${dateKey.replace(/-/g, '')}`,
      dateKey,
      headline: `Daily Knowledge Briefing — ${dateKey}`,
      digestMarkdown:
        items.length > 0
          ? items
              .slice(0, 6)
              .map((it) => `- **${it.category}**: ${it.title} *(${it.sourceName})*`)
              .join('\n')
          : 'No verified external feed updates were reachable during this scheduled run.',
      itemCount: items.length,
      generatedAtIso: retrievedAtIso,
    };

    // Synthesize verified summaries, verification classifications, and executive digest with Gemini
    if (items.length > 0 && process.env.GEMINI_API_KEY) {
      try {
        const evidenceJson = JSON.stringify(
          items.map((it, idx) => ({
            idx,
            category: it.category,
            title: it.title,
            sourceName: it.sourceName,
            publishedAt: it.publishedAt,
            snippet: it.summary,
          }))
        );

        const { response } = await generateTextResilient(
          {
            contents: `You are running Madhu AI's scheduled Daily Knowledge Discovery briefing for ${dateKey}.
Verified source items retrieved:
${evidenceJson}

Instructions:
1. For each item index, write a concise 1-2 sentence factual summary strictly grounded in the retrieved title/snippet and classify verificationStatus as one of:
   - "verified_fact" (official release, confirmed launch/policy, primary documentation)
   - "developing_report" (reputable news report still unfolding)
   - "expert_opinion" (commentary, forecast, or analyst view)
   - "uncertain" (early claim requiring secondary confirmation)
2. Write an executive digest headline and a crisp 4-bullet digestMarkdown summarizing today's verified key takeaways across categories.`,
            config: {
              systemInstruction:
                'Strictly distinguish verified facts from opinions or unverified claims. Never invent URLs, numbers, or facts outside the retrieved items.',
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  headline: { type: Type.STRING },
                  digestMarkdown: { type: Type.STRING },
                  enrichedItems: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        idx: { type: Type.NUMBER },
                        summary: { type: Type.STRING },
                        verificationStatus: { type: Type.STRING },
                      },
                      required: ['idx', 'summary', 'verificationStatus'],
                    },
                  },
                },
                required: ['headline', 'digestMarkdown', 'enrichedItems'],
              },
            },
          },
          { maxAttempts: 2 }
        );

        const parsed = JSON.parse((response.text || '').trim()) as {
          headline?: string;
          digestMarkdown?: string;
          enrichedItems?: Array<{ idx: number; summary: string; verificationStatus: string }>;
        };

        const validStatuses = new Set<VerificationStatus>([
          'verified_fact',
          'developing_report',
          'expert_opinion',
          'uncertain',
        ]);

        if (Array.isArray(parsed.enrichedItems)) {
          for (const enriched of parsed.enrichedItems) {
            const target = items[enriched.idx];
            if (!target) continue;
            if (typeof enriched.summary === 'string' && enriched.summary.trim()) {
              target.summary = enriched.summary.trim().slice(0, 600);
            }
            if (validStatuses.has(enriched.verificationStatus as VerificationStatus)) {
              target.verificationStatus = enriched.verificationStatus as VerificationStatus;
            }
          }
        }

        if (parsed.headline) {
          digest.headline = parsed.headline.trim().slice(0, 200);
        }
        if (parsed.digestMarkdown) {
          digest.digestMarkdown = parsed.digestMarkdown.trim().slice(0, 6000);
        }
      } catch {
        // Keep clean deterministic digest if Gemini quota/network is busy
      }
    }

    // Persist to Firestore when Admin SDK is available, AND always update server cache
    let persistedIn: 'firestore' | 'server_store' = 'server_store';
    const db = getAdminFirestore();
    if (db && items.length > 0) {
      try {
        const batch = db.batch();
        batch.set(db.collection('dailyDigests').doc(digest.id), digest, { merge: true });
        for (const item of items) {
          batch.set(db.collection('dailyDiscoveries').doc(item.id), item, { merge: true });
        }
        await batch.commit();
        persistedIn = 'firestore';
      } catch (err) {
        console.warn('[Madhu DailyResearch] Firestore batch write skipped:', err);
      }
    }

    const previous = readLocalResearchState();
    const existingByUrl = new Map<string, DailyDiscoveryItem>();
    for (const item of items) existingByUrl.set(item.sourceUrl, item);
    for (const oldItem of previous.items) {
      if (!existingByUrl.has(oldItem.sourceUrl)) {
        existingByUrl.set(oldItem.sourceUrl, oldItem);
      }
    }

    const mergedItems = Array.from(existingByUrl.values()).slice(0, 30);
    writeLocalResearchState({
      digest,
      items: mergedItems,
      lastRunIso: retrievedAtIso,
    });

    const nextScheduledIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    return {
      dateKey,
      digest,
      items: mergedItems,
      lastRunIso: retrievedAtIso,
      nextScheduledIso,
      persistedIn,
    };
  })().finally(() => {
    runInProgress = null;
  });

  return runInProgress;
}

export async function getDailyDiscoveriesBundle(): Promise<DailyDiscoveriesBundle> {
  const local = readLocalResearchState();
  const db = getAdminFirestore();
  let persistedIn: 'firestore' | 'server_store' = 'server_store';

  if (db) {
    try {
      const [digestSnap, itemsSnap] = await Promise.all([
        db.collection('dailyDigests').orderBy('generatedAtIso', 'desc').limit(1).get(),
        db.collection('dailyDiscoveries').orderBy('retrievedAtIso', 'desc').limit(24).get(),
      ]);
      const fsDigest = digestSnap.empty ? null : (digestSnap.docs[0].data() as DailyDigestRecord);
      const fsItems = itemsSnap.docs.map((d) => d.data() as DailyDiscoveryItem);
      if (fsItems.length > 0 || fsDigest) {
        persistedIn = 'firestore';
        writeLocalResearchState({
          digest: fsDigest || local.digest,
          items: fsItems.length > 0 ? fsItems : local.items,
          lastRunIso: fsDigest?.generatedAtIso || local.lastRunIso,
        });
        return {
          dateKey: fsDigest?.dateKey || todayDateKey(),
          digest: fsDigest || local.digest,
          items: fsItems.length > 0 ? fsItems : local.items,
          lastRunIso: fsDigest?.generatedAtIso || local.lastRunIso,
          nextScheduledIso: fsDigest?.generatedAtIso
            ? new Date(Date.parse(fsDigest.generatedAtIso) + 24 * 60 * 60 * 1000).toISOString()
            : null,
          persistedIn,
        };
      }
    } catch {
      // fall back cleanly to local store
    }
  }

  // If no research has run yet today, trigger background generation once on first fetch
  if (local.items.length === 0) {
    return runScheduledDailyResearchJob();
  }

  return {
    dateKey: local.digest?.dateKey || todayDateKey(),
    digest: local.digest,
    items: local.items,
    lastRunIso: local.lastRunIso,
    nextScheduledIso: local.lastRunIso
      ? new Date(Date.parse(local.lastRunIso) + 24 * 60 * 60 * 1000).toISOString()
      : null,
    persistedIn,
  };
}

let dailySchedulerTimer: ReturnType<typeof setInterval> | null = null;

export function startDailyResearchScheduler(): void {
  if (dailySchedulerTimer) return;
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

  // Non-blocking warm-up 3 seconds after server boot only if today's digest isn't already stored
  setTimeout(() => {
    const state = readLocalResearchState();
    if (!state.digest || state.digest.dateKey !== todayDateKey() || state.items.length === 0) {
      void runScheduledDailyResearchJob().catch((err) => {
        console.warn('[Madhu DailyResearch] Startup warm-up error:', err);
      });
    }
  }, 3000);

  dailySchedulerTimer = setInterval(() => {
    void runScheduledDailyResearchJob().catch((err) => {
      console.warn('[Madhu DailyResearch] Scheduled 24h run error:', err);
    });
  }, TWENTY_FOUR_HOURS_MS);
  if (typeof dailySchedulerTimer.unref === 'function') {
    dailySchedulerTimer.unref();
  }
}
