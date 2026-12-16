import { getCachedValue, setCachedValue } from './cache.ts';

export interface LiveWeatherCard {
  locationName: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  temperatureC: number;
  feelsLikeC: number;
  humidityPct: number;
  windKmh: number;
  precipitationMm: number;
  rainChanceTodayPct?: number;
  condition: string;
  advisory?: string;
  dailyForecast: Array<{
    date: string;
    condition: string;
    minC: number;
    maxC: number;
    rainProbPct: number;
  }>;
  providerName: string;
  sourceUrl: string;
  lastUpdatedIso: string;
}

const WMO_CODES: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

const CITY_PRESETS: Record<string, { name: string; country: string; lat: number; lon: number }> = {
  chennai: { name: 'Chennai', country: 'India', lat: 13.0827, lon: 80.2707 },
  bengaluru: { name: 'Bengaluru', country: 'India', lat: 12.9716, lon: 77.5946 },
  bangalore: { name: 'Bengaluru', country: 'India', lat: 12.9716, lon: 77.5946 },
  mumbai: { name: 'Mumbai', country: 'India', lat: 19.076, lon: 72.8777 },
  delhi: { name: 'New Delhi', country: 'India', lat: 28.6139, lon: 77.209 },
  'new delhi': { name: 'New Delhi', country: 'India', lat: 28.6139, lon: 77.209 },
  hyderabad: { name: 'Hyderabad', country: 'India', lat: 17.385, lon: 78.4867 },
  kolkata: { name: 'Kolkata', country: 'India', lat: 22.5726, lon: 88.3639 },
  coimbatore: { name: 'Coimbatore', country: 'India', lat: 11.0168, lon: 76.9558 },
  madurai: { name: 'Madurai', country: 'India', lat: 9.9252, lon: 78.1198 },
  pune: { name: 'Pune', country: 'India', lat: 18.5204, lon: 73.8567 },
  kochi: { name: 'Kochi', country: 'India', lat: 9.9312, lon: 76.2673 },
};

export function extractCityFromWeatherPrompt(prompt: string): string {
  const lower = prompt.toLowerCase();
  for (const presetKey of Object.keys(CITY_PRESETS)) {
    if (lower.includes(presetKey)) {
      return CITY_PRESETS[presetKey].name;
    }
  }

  const inMatch = prompt.match(/\b(?:in|at|for|of)\s+([A-Za-z][A-Za-z\s]{1,35}?)(?:\s+(?:now|today|tomorrow|right\s+now|currently|weather|forecast)|[?.,!]|$)/i);
  if (inMatch && inMatch[1]) {
    const cleaned = inMatch[1].trim();
    if (cleaned && !/^(the|my|current|today|tomorrow)$/i.test(cleaned)) {
      return cleaned;
    }
  }

  const prefixMatch = prompt.match(/^([A-Za-z][A-Za-z\s]{1,28}?)\s+(?:weather|temperature|rain|forecast)\b/i);
  if (prefixMatch && prefixMatch[1]) {
    const cleaned = prefixMatch[1].replace(/\b(what\s+is|show|check|tell\s+me)\b/gi, '').trim();
    if (cleaned && !/^(today|current|the)$/i.test(cleaned)) {
      return cleaned;
    }
  }

  return 'Chennai';
}

export async function fetchLiveWeatherData(prompt: string): Promise<LiveWeatherCard> {
  const cityQuery = extractCityFromWeatherPrompt(prompt);
  const cacheKey = `weather:${cityQuery.toLowerCase()}`;
  const cached = getCachedValue<LiveWeatherCard>(cacheKey);
  if (cached) return cached;

  let locationName = cityQuery;
  let country = '';
  let lat: number | undefined;
  let lon: number | undefined;

  const preset = CITY_PRESETS[cityQuery.toLowerCase()];
  if (preset) {
    locationName = preset.name;
    country = preset.country;
    lat = preset.lat;
    lon = preset.lon;
  } else {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityQuery)}&count=1&language=en&format=json`;
    const geoRes = await fetch(geoUrl, { signal: AbortSignal.timeout(6000) });
    if (!geoRes.ok) {
      throw new Error(`Weather geocoding service returned HTTP ${geoRes.status}`);
    }
    const geoJson = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; latitude: number; longitude: number }>;
    };
    const top = geoJson.results?.[0];
    if (!top) {
      throw new Error(`Could not find geographic coordinates for "${cityQuery}".`);
    }
    locationName = top.name;
    country = top.country || '';
    lat = top.latitude;
    lon = top.longitude;
  }

  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=auto&forecast_days=4`;

  const wRes = await fetch(forecastUrl, { signal: AbortSignal.timeout(7000) });
  if (!wRes.ok) {
    throw new Error(`Live weather provider returned HTTP ${wRes.status}`);
  }

  const data = (await wRes.json()) as {
    timezone?: string;
    current?: {
      temperature_2m?: number;
      apparent_temperature?: number;
      relative_humidity_2m?: number;
      precipitation?: number;
      weather_code?: number;
      wind_speed_10m?: number;
    };
    daily?: {
      time?: string[];
      weather_code?: number[];
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: number[];
    };
  };

  const cur = data.current || {};
  const tempC = Number(cur.temperature_2m ?? 0);
  const feelsLikeC = Number(cur.apparent_temperature ?? tempC);
  const humidityPct = Number(cur.relative_humidity_2m ?? 0);
  const windKmh = Number(cur.wind_speed_10m ?? 0);
  const precipitationMm = Number(cur.precipitation ?? 0);
  const code = Number(cur.weather_code ?? 0);
  const condition = WMO_CODES[code] || 'Current conditions';

  const dailyTimes = data.daily?.time || [];
  const dailyForecast = dailyTimes.slice(0, 4).map((date, idx) => ({
    date,
    condition: WMO_CODES[Number(data.daily?.weather_code?.[idx] ?? 0)] || 'Clear',
    minC: Number(data.daily?.temperature_2m_min?.[idx] ?? tempC),
    maxC: Number(data.daily?.temperature_2m_max?.[idx] ?? tempC),
    rainProbPct: Number(data.daily?.precipitation_probability_max?.[idx] ?? 0),
  }));

  const rainChanceTodayPct = dailyForecast[0]?.rainProbPct;
  let advisory: string | undefined;
  if ((rainChanceTodayPct ?? 0) >= 65 || code >= 63) {
    advisory = 'High rain probability today — carry rain protection and allow extra travel time.';
  } else if (tempC >= 38 || feelsLikeC >= 41) {
    advisory = 'High heat advisory — stay hydrated and avoid prolonged direct sun during midday.';
  } else if (windKmh >= 40) {
    advisory = 'Strong winds expected — exercise caution outdoors and near coastal areas.';
  }

  const card: LiveWeatherCard = {
    locationName,
    country,
    latitude: lat,
    longitude: lon,
    timezone: data.timezone || 'auto',
    temperatureC: tempC,
    feelsLikeC,
    humidityPct,
    windKmh,
    precipitationMm,
    rainChanceTodayPct,
    condition,
    advisory,
    dailyForecast,
    providerName: 'Open-Meteo Live Weather',
    sourceUrl: 'https://open-meteo.com/',
    lastUpdatedIso: new Date().toISOString(),
  };

  setCachedValue(cacheKey, card, 5 * 60_000);
  return card;
}
