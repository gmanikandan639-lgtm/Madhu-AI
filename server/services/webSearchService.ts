import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  classifyGeminiError,
  GeminiServiceError,
  generateTextResilient,
  getConfiguredGeminiModels,
  isModelInCooldown,
  markModelCooldown,
  type ModelExecutionMeta,
} from '../gemini.ts';
import { getCachedValue, setCachedValue } from './cache.ts';

export class WebSearchProviderError extends Error {
  readonly status: number;
  readonly provider: string;

  constructor(message: string, opts?: { status?: number; provider?: string }) {
    super(message);
    this.name = 'WebSearchProviderError';
    this.status = opts?.status ?? 502;
    this.provider = opts?.provider ?? 'web-search';
  }
}

export interface GroundedSourceLink {
  title: string;
  url: string;
  domain: string;
}

export interface SearchSuggestionItem {
  label: string;
  url: string;
}

export interface GroundingPayload {
  searchEngine: 'google_search' | 'live_web_feeds' | 'open_meteo' | 'exchange_rate_api' | 'cricapi';
  retrievedAtIso: string;
  sources: GroundedSourceLink[];
  searchQueries: string[];
  searchSuggestions: SearchSuggestionItem[];
}

export interface GroundedSearchResult {
  replyMarkdown: string;
  grounding: GroundingPayload;
  modelMeta: ModelExecutionMeta;
}

let cachedSearchAi: GoogleGenAI | null = null;
let cachedSearchKey: string | undefined;
let googleSearchGroundingCooldownUntilMs = 0;

export function isGoogleSearchGroundingInCooldown(): boolean {
  return Date.now() < googleSearchGroundingCooldownUntilMs;
}

function getSearchAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }
  if (!cachedSearchAi || cachedSearchKey !== apiKey) {
    cachedSearchAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 14000,
        retryOptions: { attempts: 1 },
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedSearchKey = apiKey;
  }
  return cachedSearchAi;
}

export function sanitizeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractDomain(url: string, fallbackTitle?: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (host.includes('vertexaisearch.cloud.google.com') && fallbackTitle) {
      return fallbackTitle;
    }
    return host;
  } catch {
    return fallbackTitle || 'Source';
  }
}

function buildGoogleSuggestionUrls(queries: string[]): SearchSuggestionItem[] {
  const seen = new Set<string>();
  const out: SearchSuggestionItem[] = [];
  for (const q of queries) {
    const clean = q.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label: clean,
      url: `https://www.google.com/search?q=${encodeURIComponent(clean)}`,
    });
    if (out.length >= 5) break;
  }
  return out;
}

function decodeXmlEntities(text: string): string {
  return text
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

interface FeedEvidenceItem {
  title: string;
  url: string;
  publisher: string;
  publishedAt?: string;
  summary?: string;
}

function parseRssItems(xml: string, fallbackPublisher: string, limit = 8): FeedEvidenceItem[] {
  const matches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
  const items: FeedEvidenceItem[] = [];

  for (const m of matches) {
    const block = m[1];
    const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
    const rawLink = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '';
    const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
    const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '';
    const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '';

    const title = decodeXmlEntities(rawTitle);
    const url = sanitizeHttpUrl(decodeXmlEntities(rawLink));
    if (!title || !url) continue;

    const publisher = decodeXmlEntities(rawSource) || fallbackPublisher;
    const publishedAt = decodeXmlEntities(rawDate) || undefined;
    const summary = decodeXmlEntities(rawDesc).slice(0, 260) || undefined;

    items.push({ title, url, publisher, publishedAt, summary });
    if (items.length >= limit) break;
  }

  return items;
}

async function fetchRssFeed(url: string, fallbackPublisher: string, limit = 8): Promise<FeedEvidenceItem[]> {
  const cacheKey = `rss:${url}`;
  const cached = getCachedValue<FeedEvidenceItem[]>(cacheKey);
  if (cached) return cached;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MadhuAssistant/1.0)',
      Accept: 'application/rss+xml, application/xml, text/xml',
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    throw new Error(`Feed returned HTTP ${res.status}`);
  }
  const xml = await res.text();
  const parsed = parseRssItems(xml, fallbackPublisher, limit);
  setCachedValue(cacheKey, parsed, 90_000);
  return parsed;
}

async function fetchPreciousMetalSpotInr(): Promise<{
  date: string;
  gold24kPerGramInr?: number;
  gold22kPerGramInr?: number;
  silverPerKgInr?: number;
} | null> {
  const cacheKey = 'spot:metals:inr';
  const cached = getCachedValue<{
    date: string;
    gold24kPerGramInr?: number;
    gold22kPerGramInr?: number;
    silverPerKgInr?: number;
  }>(cacheKey);
  if (cached) return cached;

  try {
    const [xauRes, xagRes] = await Promise.allSettled([
      fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json', {
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : null)),
      fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xag.json', {
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : null)),
    ]);

    const xauData = xauRes.status === 'fulfilled' ? (xauRes.value as { date?: string; xau?: { inr?: number } } | null) : null;
    const xagData = xagRes.status === 'fulfilled' ? (xagRes.value as { date?: string; xag?: { inr?: number } } | null) : null;

    const xauInrPerOz = xauData?.xau?.inr;
    const xagInrPerOz = xagData?.xag?.inr;
    if (!xauInrPerOz && !xagInrPerOz) return null;

    const TROY_OZ_GRAMS = 31.1034768;
    const gold24kPerGramInr = xauInrPerOz ? Math.round(xauInrPerOz / TROY_OZ_GRAMS) : undefined;
    const gold22kPerGramInr = gold24kPerGramInr ? Math.round((gold24kPerGramInr * 22) / 24) : undefined;
    const silverPerKgInr = xagInrPerOz ? Math.round((xagInrPerOz / TROY_OZ_GRAMS) * 1000) : undefined;

    const out = {
      date: xauData?.date || xagData?.date || new Date().toISOString().slice(0, 10),
      gold24kPerGramInr,
      gold22kPerGramInr,
      silverPerKgInr,
    };
    setCachedValue(cacheKey, out, 10 * 60_000);
    return out;
  } catch {
    return null;
  }
}

function cleanWebSearchKeywords(
  prompt: string,
  domainFocus: 'cricket' | 'finance' | 'news' | 'research'
): { query: string; isGenericCompanyPrompt: boolean } {
  const raw = prompt.replace(/[?!.]+$/g, '').trim();
  const isGenericCompanyPrompt = /\babout\s+(?:a|any)\s+company\s*$/i.test(raw);

  if (isGenericCompanyPrompt) {
    return {
      query: 'major corporate business earnings company news',
      isGenericCompanyPrompt: true,
    };
  }

  const stripped = raw
    .replace(
      /^(?:what\s+is|what\s+are|tell\s+me|explain|show\s+me|check|get|find|search|look\s+up)\s+/i,
      ''
    )
    .replace(
      /\b(?:current|today'?s|right\s+now|now|please|the|latest\s+(?:news|update|updates|info|information)\s+(?:on|about)|information\s+about|details\s+about|a\s+company)\b/gi,
      ' '
    )
    .replace(/[—:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let query = stripped || raw;
  if (domainFocus === 'cricket' && !/\blive\b/i.test(query)) {
    query = `${query} live score`;
  }
  return {
    query: query.slice(0, 110),
    isGenericCompanyPrompt: false,
  };
}

async function fetchHackerNewsTechFeed(query: string): Promise<FeedEvidenceItem[]> {
  const cacheKey = `hn:${query.toLowerCase()}`;
  const cached = getCachedValue<FeedEvidenceItem[]>(cacheKey);
  if (cached) return cached;

  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=6`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) {
    throw new Error(`Hacker News API returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    hits?: Array<{
      title?: string;
      url?: string;
      story_url?: string;
      objectID?: string;
      created_at?: string;
      points?: number;
      author?: string;
    }>;
  };
  const items: FeedEvidenceItem[] = [];
  for (const hit of json.hits || []) {
    const title = (hit.title || '').trim();
    const targetUrl =
      sanitizeHttpUrl(hit.url || hit.story_url) ||
      (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : null);
    if (!title || !targetUrl) continue;
    items.push({
      title,
      url: targetUrl,
      publisher: extractDomain(targetUrl, 'Hacker News'),
      publishedAt: hit.created_at,
      summary: typeof hit.points === 'number' ? `${hit.points} points on Hacker News` : undefined,
    });
  }
  setCachedValue(cacheKey, items, 90_000);
  return items;
}

async function fetchWikipediaEntityFeed(query: string): Promise<FeedEvidenceItem[]> {
  const clean = query.replace(/\b(company|latest|news|updates|stock|share\s+price)\b/gi, '').trim();
  if (!clean || clean.length < 2) return [];
  const cacheKey = `wiki:${clean.toLowerCase()}`;
  const cached = getCachedValue<FeedEvidenceItem[]>(cacheKey);
  if (cached) return cached;

  const openSearchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(clean)}&limit=2&namespace=0&format=json`;
  const res = await fetch(openSearchUrl, {
    headers: { 'User-Agent': 'MadhuAssistant/1.0 (https://open-meteo.com)', Accept: 'application/json' },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`Wikipedia lookup returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as [string, string[], string[], string[]];
  const titles = data?.[1] || [];
  const urls = data?.[3] || [];
  const items: FeedEvidenceItem[] = [];

  for (let i = 0; i < Math.min(2, titles.length); i++) {
    const pageTitle = titles[i];
    const pageUrl = sanitizeHttpUrl(urls[i]);
    if (!pageTitle || !pageUrl) continue;
    let summaryText: string | undefined;
    try {
      const sumRes = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle)}`,
        {
          headers: { 'User-Agent': 'MadhuAssistant/1.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(3500),
        }
      );
      if (sumRes.ok) {
        const sumJson = (await sumRes.json()) as { extract?: string };
        if (sumJson.extract) summaryText = sumJson.extract.slice(0, 320);
      }
    } catch {
      // keep title + link even if summary times out
    }
    items.push({
      title: `${pageTitle} — Wikipedia Verified Profile`,
      url: pageUrl,
      publisher: 'Wikipedia',
      summary: summaryText,
    });
  }

  setCachedValue(cacheKey, items, 10 * 60_000);
  return items;
}

async function runLiveWebFeedsFallback(params: {
  prompt: string;
  historyTranscript?: string;
  preferredLanguage?: string;
  domainFocus: 'cricket' | 'finance' | 'news' | 'research';
}): Promise<GroundedSearchResult> {
  const lower = params.prompt.toLowerCase();
  const isTamil = /[\u0B80-\u0BFF]/.test(params.prompt) || params.preferredLanguage === 'Tamil';
  const gl = 'IN';
  const hl = isTamil ? 'ta' : 'en-IN';
  const ceid = isTamil ? 'IN:ta' : 'IN:en';

  const { query: cleanSearchQuery, isGenericCompanyPrompt } = cleanWebSearchKeywords(
    params.prompt,
    params.domainFocus
  );
  const gnewsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanSearchQuery)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;

  const feedTasks: Array<Promise<{ tag: string; items: FeedEvidenceItem[] }>> = [
    fetchRssFeed(gnewsUrl, 'Google News', 8).then((items) => ({ tag: 'news_search', items })),
  ];

  if (
    params.domainFocus === 'news' ||
    params.domainFocus === 'research' ||
    /\b(tech|technology|ai|software|chip|cloud|startup|developer|compute|model)\b/i.test(lower)
  ) {
    feedTasks.push(
      fetchHackerNewsTechFeed(cleanSearchQuery).then((items) => ({ tag: 'hacker_news_live', items }))
    );
  }

  if (params.domainFocus === 'research' && !isGenericCompanyPrompt) {
    feedTasks.push(
      fetchWikipediaEntityFeed(cleanSearchQuery).then((items) => ({ tag: 'wikipedia_entity', items }))
    );
  }

  if (params.domainFocus === 'cricket') {
    feedTasks.push(
      fetchRssFeed('https://static.cricinfo.com/rss/livescores.xml', 'ESPNcricinfo Live', 12).then((items) => ({
        tag: 'espn_live_scores',
        items,
      }))
    );
  }

  if (
    params.domainFocus === 'finance' ||
    /\b(rbi|reserve\s+bank|banking|bank|repo\s+rate|circular|regulation|sebi)\b/i.test(lower)
  ) {
    feedTasks.push(
      fetchRssFeed('https://www.rbi.org.in/pressreleases_rss.xml', 'Reserve Bank of India (rbi.org.in)', 8).then(
        (items) => ({ tag: 'rbi_official', items })
      )
    );
  }

  const wantsGoldOrSilver = /\b(gold|silver|bullion|22k|24k|mcx|தங்கம்|வெள்ளி)\b/i.test(lower);
  const [feedResults, spotMetals] = await Promise.all([
    Promise.allSettled(feedTasks),
    wantsGoldOrSilver ? fetchPreciousMetalSpotInr() : Promise.resolve(null),
  ]);

  const evidenceSections: string[] = [];
  const sourceMap = new Map<string, GroundedSourceLink>();
  const feedErrors: string[] = [];

  for (const res of feedResults) {
    if (res.status === 'rejected') {
      feedErrors.push(res.reason instanceof Error ? res.reason.message : String(res.reason));
      continue;
    }
    if (res.value.items.length === 0) continue;
    const { tag, items } = res.value;
    const lines = items.map((it, idx) => {
      const safe = sanitizeHttpUrl(it.url);
      if (safe && !sourceMap.has(safe) && sourceMap.size < 10) {
        sourceMap.set(safe, {
          title: it.title.slice(0, 120),
          url: safe,
          domain: it.publisher || extractDomain(safe),
        });
      }
      return `${idx + 1}. ${it.title} [${it.publisher}${it.publishedAt ? ` · ${it.publishedAt}` : ''}]${it.summary ? ` — ${it.summary}` : ''}`;
    });
    evidenceSections.push(`### Source Feed: ${tag}\n${lines.join('\n')}`);
  }

  if (spotMetals?.gold24kPerGramInr) {
    evidenceSections.push(
      `### International Precious Metal Spot Benchmark (${spotMetals.date}, Currency-API XAU/XAG in INR — before Indian customs duty, 3% GST & local jeweller making charges)\n` +
        `- Spot 24K Gold: ₹${spotMetals.gold24kPerGramInr.toLocaleString('en-IN')}/g (₹${(spotMetals.gold24kPerGramInr * 10).toLocaleString('en-IN')} per 10g)\n` +
        `- Spot 22K Gold Equivalent: ₹${(spotMetals.gold22kPerGramInr ?? 0).toLocaleString('en-IN')}/g (₹${((spotMetals.gold22kPerGramInr ?? 0) * 10).toLocaleString('en-IN')} per 10g)` +
        (spotMetals.silverPerKgInr ? `\n- Spot Silver: ₹${spotMetals.silverPerKgInr.toLocaleString('en-IN')}/kg` : '')
    );
    sourceMap.set('https://github.com/fawazahmed0/exchange-api', {
      title: 'Precious Metal XAU/INR Reference Feed',
      url: 'https://github.com/fawazahmed0/exchange-api',
      domain: 'currency-api',
    });
  }

  if (evidenceSections.length === 0 && feedErrors.length > 0) {
    throw new WebSearchProviderError(
      `Live internet search providers failed (${feedErrors.slice(0, 3).join('; ')}). Could not retrieve verified current web results.`,
      { status: 502, provider: 'live-web-feeds' }
    );
  }

  const retrievedAtIso = new Date().toISOString();
  const evidenceText =
    evidenceSections.length > 0
      ? evidenceSections.join('\n\n')
      : 'No matching live feed items were returned for that exact query right now.';

  const synthesisPrompt = `${params.historyTranscript ? `Recent context:\n${params.historyTranscript}\n\n` : ''}User Question: ${params.prompt}

Retrieved Live Evidence (captured at ${retrievedAtIso}):
${evidenceText}

Strict Synthesis Rules:
1. Rely ONLY on the retrieved evidence above for current scores, dates, announcements, headlines, and benchmark prices (and established general knowledge only for background regulatory concepts clearly distinguished from dated announcements).
2. NEVER invent scores, match results, retail jewellery shop prices, or RBI circulars not present in the retrieved evidence.
3. For cricket: if the specifically requested match/series is NOT among the live Cricinfo matches listed above, state that clearly, mention recent verified news items retrieved, and list any ongoing live matches retrieved from ESPNcricinfo without fabricating India's score.
4. For gold rates: present the international XAU/INR spot benchmark clearly (and explicitly note that retail Chennai jewellery counter rates add import duties, 3% GST, and local Chennai Bullion Association spreads as covered in the retrieved headlines).
5. For RBI/banking: cite the exact press release titles, dates, and policy takeaways retrieved above.
${isGenericCompanyPrompt ? '6. Note gently at the end that the user can share any specific company name (e.g., Infosys, TCS, Apple, Reliance, Tesla) for a targeted deep-dive while summarizing the latest retrieved corporate updates above.' : '6. Format cleanly with Markdown headings, bullet points or comparison tables, highlighted figures, source attributions, and timestamps.'} Match the user's language (${isTamil ? 'Tamil / user prompt language' : params.preferredLanguage && params.preferredLanguage !== 'Auto' ? params.preferredLanguage : 'same language as prompt'}).`;

  const configured = getConfiguredGeminiModels();
  const synthesisPrimary =
    isModelInCooldown(configured.primaryModel) && configured.fallbackModel
      ? configured.fallbackModel
      : configured.fallbackModel || configured.primaryModel;

  const searchQueries = [cleanSearchQuery];
  try {
    const { response, meta } = await generateTextResilient(
      {
        contents: synthesisPrompt,
        config: {
          systemInstruction:
            'You are MADHU – Super Intelligent Assistant ("One Assistant. Every Solution."). Synthesize verified live feed data into clear, structured, factual answers without inventing facts.',
          ...(synthesisPrimary !== 'gemini-3.5-flash-lite'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
        },
      },
      {
        primaryModel: synthesisPrimary,
        fallbackModel:
          synthesisPrimary !== configured.primaryModel ? configured.primaryModel : configured.fallbackModel,
      }
    );

    return {
      replyMarkdown:
        (response.text ?? '').trim() ||
        'Live web sources were retrieved, though a formatted summary could not be generated.',
      grounding: {
        searchEngine: 'live_web_feeds',
        retrievedAtIso,
        sources: Array.from(sourceMap.values()).slice(0, 10),
        searchQueries,
        searchSuggestions: buildGoogleSuggestionUrls(searchQueries),
      },
      modelMeta: meta,
    };
  } catch (synthErr) {
    const classified = classifyGeminiError(synthErr);
    if (evidenceSections.length > 0 && classified.category !== 'CONFIG_ERROR') {
      const trimmedEvidence = evidenceSections.join('\n\n').slice(0, 4000);
      return {
        replyMarkdown: `### Verified Live Web Results\n\n*AI narrative synthesis is temporarily unavailable (${classified.category}). Showing directly retrieved live feed results captured at ${retrievedAtIso}:*\n\n${trimmedEvidence}`,
        grounding: {
          searchEngine: 'live_web_feeds',
          retrievedAtIso,
          sources: Array.from(sourceMap.values()).slice(0, 10),
          searchQueries,
          searchSuggestions: buildGoogleSuggestionUrls(searchQueries),
        },
        modelMeta: {
          primaryModel: configured.primaryModel,
          modelUsed: 'live_web_feeds_direct',
          fallbackUsed: true,
          attempts: 1,
        },
      };
    }
    throw synthErr;
  }
}

export async function runGoogleSearchGroundedQuery(params: {
  prompt: string;
  historyTranscript?: string;
  preferredLanguage?: string;
  domainFocus: 'cricket' | 'finance' | 'news' | 'research';
}): Promise<GroundedSearchResult> {
  // If Google Search grounding recently hit quota/billing exhaustion, skip directly to live web feeds fallback
  if (Date.now() < googleSearchGroundingCooldownUntilMs) {
    return runLiveWebFeedsFallback(params);
  }

  const ai = getSearchAiClient();
  const { primaryModel, fallbackModel } = getConfiguredGeminiModels();
  const todayStr = new Date().toISOString().slice(0, 10);

  const domainGuidance: Record<typeof params.domainFocus, string> = {
    cricket: `Focus on verified live/recent cricket scores, match status, batting/bowling highlights, series details, or upcoming schedules from official cricket boards (ICC, BCCI) and authoritative sports coverage. NEVER invent fictional scores or tell the user to visit Cricbuzz/Google. If a live match is currently not underway or exact live ball-by-ball stats aren't in search results, state clearly what is verified vs unavailable.`,
    finance: `Prefer authoritative financial sources (RBI rbi.org.in, SEBI, PIB pib.gov.in, IBJA, NSE/BSE, major Indian banks, and reputable financial dailies). For gold/silver rates (e.g., Chennai 22K/24K per gram and 10g), compare sources, include dates, and clearly separate verified market benchmarks from city-level retail estimates. For RBI announcements and banking regulations, cite circular/announcement dates and practical takeaways.`,
    news: `Prioritize authoritative, up-to-date news organizations and official government announcements (PIB, RBI, official ministries, Reuters, PTI, The Hindu, Economic Times). Group key updates clearly with dates, context, and cross-checked facts.`,
    research: `Search authoritative official sources, company filings, government portals, and recent reports. Distinguish verified facts from estimates/opinions, include relevant dates, provide structured explanations and tables where helpful, and end with concise follow-up insights.`,
  };

  const langHint =
    params.preferredLanguage && params.preferredLanguage !== 'Auto'
      ? `Respond in ${params.preferredLanguage} unless the prompt explicitly uses another language.`
      : 'Match the language of the user prompt (supports English, Tamil, Hindi, Telugu, Malayalam, etc.).';

  const systemInstruction = `You are MADHU – Super Intelligent Assistant ("One Assistant. Every Solution.") operating in Live Web Research mode.
Current UTC date: ${todayStr}.
${domainGuidance[params.domainFocus]}
${langHint}

Strict Grounding & Quality Rules:
1. Rely ONLY on verified information returned by Google Search grounding for current events, scores, prices, announcements, and regulations.
2. Never say "Please check Google", "Visit Cricbuzz", "Open another application", or "Search online yourself". Present the complete answer directly inside Madhu AI.
3. Never invent figures, dates, or sources. If live information cannot be retrieved for a specific detail, explain that limitation transparently.
4. Structure your response cleanly with clear Markdown headings, bullet points or comparison tables where useful, highlighted key figures, relevant dates, and a brief conclusion / practical takeaway.`;

  const inputText = params.historyTranscript
    ? `Recent context:\n${params.historyTranscript}\n\nCurrent question: ${params.prompt}`
    : params.prompt;

  const modelCandidates =
    fallbackModel && isModelInCooldown(primaryModel)
      ? [fallbackModel]
      : fallbackModel
        ? [primaryModel, fallbackModel]
        : [primaryModel];

  for (let i = 0; i < modelCandidates.length; i++) {
    const model = modelCandidates[i];
    try {
      const interaction = await ai.interactions.create(
        {
          model,
          input: inputText,
          system_instruction: systemInstruction,
          tools: [{ type: 'google_search' }],
          store: false,
        },
        { maxRetries: 0, timeout: 12000 }
      );

      const replyMarkdown = (interaction.output_text ?? '').trim();
      const sourceMap = new Map<string, GroundedSourceLink>();
      const querySet = new Set<string>();

      for (const step of interaction.steps ?? []) {
        const s = step as unknown as Record<string, unknown>;
        if (s.type === 'google_search_call' && s.arguments && typeof s.arguments === 'object') {
          const queries = (s.arguments as { queries?: unknown[] }).queries;
          if (Array.isArray(queries)) {
            for (const q of queries) {
              if (typeof q === 'string' && q.trim()) querySet.add(q.trim());
            }
          }
        }
        if (s.type === 'google_search_result' && Array.isArray(s.result)) {
          for (const item of s.result as Array<Record<string, unknown>>) {
            const safeUrl = sanitizeHttpUrl(item.url);
            if (safeUrl && !sourceMap.has(safeUrl)) {
              const title =
                typeof item.title === 'string' && item.title.trim() ? item.title.trim() : extractDomain(safeUrl);
              sourceMap.set(safeUrl, {
                title,
                url: safeUrl,
                domain: extractDomain(safeUrl, title),
              });
            }
          }
        }
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text') {
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'url_citation') {
                  const safeUrl = sanitizeHttpUrl(ann.url);
                  if (safeUrl && !sourceMap.has(safeUrl)) {
                    const title = ann.title?.trim() || extractDomain(safeUrl);
                    sourceMap.set(safeUrl, {
                      title,
                      url: safeUrl,
                      domain: extractDomain(safeUrl, title),
                    });
                  }
                }
              }
            }
          }
        }
      }

      const searchQueries =
        querySet.size > 0 ? Array.from(querySet).slice(0, 5) : [params.prompt.slice(0, 120)];

      return {
        replyMarkdown:
          replyMarkdown ||
          'Live search completed, though no summary text was returned. Please try refining your question.',
        grounding: {
          searchEngine: 'google_search',
          retrievedAtIso: new Date().toISOString(),
          sources: Array.from(sourceMap.values()).slice(0, 10),
          searchQueries,
          searchSuggestions: buildGoogleSuggestionUrls(searchQueries),
        },
        modelMeta: {
          primaryModel,
          modelUsed: model,
          fallbackUsed: model !== primaryModel,
          attempts: i + 1,
        },
      };
    } catch (err) {
      const classified = classifyGeminiError(err);
      const rawMsg = err instanceof Error ? err.message : String(err);

      if (
        model === primaryModel &&
        fallbackModel &&
        (classified.category === 'QUOTA_EXCEEDED' ||
          (classified.category === 'RATE_LIMIT_429' && /per\s*day|rate limit|limit:\s*0|quota/i.test(rawMsg)) ||
          classified.category === 'TIMEOUT')
      ) {
        markModelCooldown(primaryModel, 5 * 60_000);
      }

      const isQuotaExhausted =
        classified.category === 'QUOTA_EXCEEDED' ||
        classified.category === 'RATE_LIMIT_429' ||
        classified.category === 'PERMISSION_ERROR';

      if (isQuotaExhausted) {
        googleSearchGroundingCooldownUntilMs = Date.now() + 5 * 60_000;
      }

      if (i === modelCandidates.length - 1 || isQuotaExhausted) {
        if (classified.category !== 'CONFIG_ERROR' && classified.category !== 'INVALID_REQUEST') {
          console.warn(
            `[Madhu WebSearch] Google Search grounding unavailable (${classified.category}). Switching to live web feeds retriever.`
          );
          return runLiveWebFeedsFallback(params);
        }
        throw new GeminiServiceError(classified.cleanMessage, {
          category: classified.category,
          httpStatus: classified.httpStatus,
          retryable: classified.retryable,
          upstreamStatus: classified.upstreamStatus,
        });
      }
    }
  }

  return runLiveWebFeedsFallback(params);
}
