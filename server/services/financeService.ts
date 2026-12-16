import { getCachedValue, setCachedValue } from './cache.ts';

export interface LiveCurrencyCard {
  amount: number;
  fromCurrency: string;
  toCurrency: string;
  rate: number;
  convertedAmount: number;
  rateDate: string;
  providerName: string;
  secondaryRateNote?: string;
  sourceUrl: string;
  lastUpdatedIso: string;
}

const CURRENCY_ALIASES: Record<string, string> = {
  usd: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  inr: 'INR',
  rupee: 'INR',
  rupees: 'INR',
  rs: 'INR',
  eur: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  gbp: 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  aed: 'AED',
  dirham: 'AED',
  dirhams: 'AED',
  sgd: 'SGD',
  sar: 'SAR',
  riyal: 'SAR',
  jpy: 'JPY',
  yen: 'JPY',
  aud: 'AUD',
  cad: 'CAD',
  chf: 'CHF',
  cny: 'CNY',
  myr: 'MYR',
  lkr: 'LKR',
};

export interface ParsedCurrencyQuery {
  amount: number;
  fromCurrency: string;
  toCurrency: string;
}

export function parseCurrencyQuery(prompt: string): ParsedCurrencyQuery | null {
  const lower = prompt.toLowerCase();

  // Pattern 1: "convert 100 usd into inr" or "100 usd to inr"
  const p1 = lower.match(
    /(?:convert\s+)?(\d+(?:,\d{3})*(?:\.\d+)?)\s*([a-z]{3}|dollars?|rupees?|euros?|pounds?|dirhams?|riyals?|yen)\s+(?:to|into|in|as)\s+([a-z]{3}|dollars?|rupees?|euros?|pounds?|dirhams?|riyals?|yen)\b/i
  );
  if (p1) {
    const amount = Number(p1[1].replace(/,/g, ''));
    const from = CURRENCY_ALIASES[p1[2].toLowerCase()] || p1[2].toUpperCase();
    const to = CURRENCY_ALIASES[p1[3].toLowerCase()] || p1[3].toUpperCase();
    if (Number.isFinite(amount) && amount > 0 && from !== to && /^[A-Z]{3}$/.test(from) && /^[A-Z]{3}$/.test(to)) {
      return { amount, fromCurrency: from, toCurrency: to };
    }
  }

  // Pattern 2: "usd to inr exchange rate" (defaults amount=1)
  const p2 = lower.match(
    /\b([a-z]{3}|dollars?|euros?|pounds?|dirhams?|yen)\s+(?:to|into|vs|against)\s+([a-z]{3}|rupees?|dollars?|euros?|pounds?)\b/i
  );
  if (p2) {
    const from = CURRENCY_ALIASES[p2[1].toLowerCase()] || p2[1].toUpperCase();
    const to = CURRENCY_ALIASES[p2[2].toLowerCase()] || p2[2].toUpperCase();
    if (from !== to && /^[A-Z]{3}$/.test(from) && /^[A-Z]{3}$/.test(to)) {
      return { amount: 1, fromCurrency: from, toCurrency: to };
    }
  }

  return null;
}

export async function fetchLiveCurrencyConversion(
  query: ParsedCurrencyQuery
): Promise<LiveCurrencyCard> {
  const cacheKey = `fx:${query.fromCurrency}:${query.toCurrency}`;
  const cached = getCachedValue<Omit<LiveCurrencyCard, 'amount' | 'convertedAmount'>>(cacheKey);
  if (cached) {
    return {
      ...cached,
      amount: query.amount,
      convertedAmount: Number((query.amount * cached.rate).toFixed(2)),
    };
  }

  const [frankfurterRes, openErRes] = await Promise.allSettled([
    fetch(
      `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(query.fromCurrency)}&symbols=${encodeURIComponent(query.toCurrency)}`,
      { signal: AbortSignal.timeout(6000) }
    ).then(async (r) => {
      if (!r.ok) throw new Error(`Frankfurter HTTP ${r.status}`);
      return (await r.json()) as { date?: string; rates?: Record<string, number> };
    }),
    fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(query.fromCurrency)}`, {
      signal: AbortSignal.timeout(6000),
    }).then(async (r) => {
      if (!r.ok) throw new Error(`OpenER HTTP ${r.status}`);
      return (await r.json()) as {
        result?: string;
        time_last_update_utc?: string;
        rates?: Record<string, number>;
      };
    }),
  ]);

  let primaryRate: number | undefined;
  let rateDate = new Date().toISOString().slice(0, 10);
  let providerName = 'ExchangeRate-API & ECB';
  let sourceUrl = 'https://www.frankfurter.dev/';
  let secondaryRateNote: string | undefined;

  const frankRate =
    frankfurterRes.status === 'fulfilled'
      ? frankfurterRes.value?.rates?.[query.toCurrency]
      : undefined;
  const openErRate =
    openErRes.status === 'fulfilled' && openErRes.value?.result === 'success'
      ? openErRes.value?.rates?.[query.toCurrency]
      : undefined;

  if (typeof openErRate === 'number' && openErRate > 0) {
    primaryRate = openErRate;
    rateDate = openErRes.status === 'fulfilled' && openErRes.value?.time_last_update_utc
      ? openErRes.value.time_last_update_utc
      : rateDate;
    providerName = 'Open Exchange Rates';
    sourceUrl = 'https://www.exchangerate-api.com/';

    if (typeof frankRate === 'number' && frankRate > 0) {
      secondaryRateNote = `ECB (Frankfurter ${frankfurterRes.status === 'fulfilled' ? frankfurterRes.value.date || '' : ''}): 1 ${query.fromCurrency} = ${frankRate.toFixed(4)} ${query.toCurrency}`;
    }
  } else if (typeof frankRate === 'number' && frankRate > 0) {
    primaryRate = frankRate;
    rateDate = frankfurterRes.status === 'fulfilled' && frankfurterRes.value.date
      ? frankfurterRes.value.date
      : rateDate;
    providerName = 'European Central Bank (Frankfurter)';
    sourceUrl = 'https://www.frankfurter.dev/';
  }

  if (typeof primaryRate !== 'number' || !Number.isFinite(primaryRate)) {
    throw new Error(`Live exchange rate for ${query.fromCurrency} to ${query.toCurrency} is temporarily unavailable.`);
  }

  const baseRecord = {
    fromCurrency: query.fromCurrency,
    toCurrency: query.toCurrency,
    rate: primaryRate,
    rateDate,
    providerName,
    secondaryRateNote,
    sourceUrl,
    lastUpdatedIso: new Date().toISOString(),
  };
  setCachedValue(cacheKey, baseRecord, 10 * 60_000);

  return {
    ...baseRecord,
    amount: query.amount,
    convertedAmount: Number((query.amount * primaryRate).toFixed(2)),
  };
}
