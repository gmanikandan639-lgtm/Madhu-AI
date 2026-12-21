import { getCachedValue, setCachedValue } from './cache.ts';

export interface RbiNewsItem {
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
  category: 'Press Release' | 'Notification';
  sourceName: string;
}

export interface RbiNewsBundle {
  available: boolean;
  sourceUrl: string;
  sourceName: string;
  retrievedAtIso: string;
  items: RbiNewsItem[];
  message?: string;
}

const CACHE_KEY = 'rbi_latest_news_official_v1';
const CACHE_TTL_MS = 10 * 60_000;

const RBI_FEEDS: Array<{
  url: string;
  category: 'Press Release' | 'Notification';
  sourceName: string;
}> = [
  {
    url: 'https://www.rbi.org.in/pressreleases_rss.xml',
    category: 'Press Release',
    sourceName: 'Reserve Bank of India (rbi.org.in)',
  },
  {
    url: 'https://www.rbi.org.in/notifications_rss.xml',
    category: 'Notification',
    sourceName: 'Reserve Bank of India (rbi.org.in)',
  },
];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/-->/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeRbiUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      (parsed.hostname === 'rbi.org.in' || parsed.hostname.endsWith('.rbi.org.in'))
    ) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    // invalid url
  }
  return 'https://www.rbi.org.in/';
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1]) : '';
}

async function fetchSingleRbiFeed(feed: {
  url: string;
  category: 'Press Release' | 'Notification';
  sourceName: string;
}): Promise<RbiNewsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(feed.url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MadhuAssistant/1.0 (+https://www.rbi.org.in/)',
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
      },
    });
    if (!res.ok) {
      throw new Error(`RBI feed returned HTTP ${res.status}`);
    }
    const xml = await res.text();
    const itemMatches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
    const items: RbiNewsItem[] = [];

    for (const block of itemMatches.slice(0, 15)) {
      const title = extractTag(block, 'title');
      const rawLink = extractTag(block, 'link');
      const pubDate = extractTag(block, 'pubDate');
      const desc = extractTag(block, 'description');
      if (!title) continue;
      items.push({
        title: title.slice(0, 260),
        url: sanitizeRbiUrl(rawLink),
        publishedAt: pubDate || 'Date not listed by feed',
        summary: desc.slice(0, 420),
        category: feed.category,
        sourceName: feed.sourceName,
      });
    }
    return items;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOfficialRbiLatestNews(forceRefresh = false): Promise<RbiNewsBundle> {
  if (!forceRefresh) {
    const cached = getCachedValue<RbiNewsBundle>(CACHE_KEY);
    if (cached) return cached;
  }

  const retrievedAtIso = new Date().toISOString();
  const settled = await Promise.allSettled(RBI_FEEDS.map((f) => fetchSingleRbiFeed(f)));

  const seenUrls = new Set<string>();
  const combined: RbiNewsItem[] = [];
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    for (const item of s.value) {
      const key = `${item.title.toLowerCase()}|${item.url}`;
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      combined.push(item);
    }
  }

  combined.sort((a, b) => {
    const ta = Date.parse(a.publishedAt);
    const tb = Date.parse(b.publishedAt);
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });

  if (combined.length === 0) {
    return {
      available: false,
      sourceUrl: 'https://www.rbi.org.in/',
      sourceName: 'Reserve Bank of India (rbi.org.in)',
      retrievedAtIso,
      items: [],
      message:
        'Unable to retrieve current RBI announcements from https://www.rbi.org.in/ right now. Please try refreshing shortly or visit the official RBI website directly.',
    };
  }

  const bundle: RbiNewsBundle = {
    available: true,
    sourceUrl: 'https://www.rbi.org.in/',
    sourceName: 'Reserve Bank of India (rbi.org.in)',
    retrievedAtIso,
    items: combined.slice(0, 24),
  };

  setCachedValue(CACHE_KEY, bundle, CACHE_TTL_MS);
  return bundle;
}
