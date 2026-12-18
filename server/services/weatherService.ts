import { getCachedValue, setCachedValue } from './cache.ts';

export class WeatherProviderError extends Error {
  readonly status: number;
  readonly provider: string;

  constructor(message: string, opts?: { status?: number; provider?: string }) {
    super(message);
    this.name = 'WeatherProviderError';
    this.status = opts?.status ?? 502;
    this.provider = opts?.provider ?? 'weather-provider';
  }
}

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
  observationTime?: string;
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

function computeWeatherAdvisory(tempC: number, feelsLikeC: number, windKmh: number, rainChanceTodayPct?: number, wmoCode = 0): string | undefined {
  if ((rainChanceTodayPct ?? 0) >= 65 || wmoCode >= 63) {
    return 'High rain probability today — carry rain protection and allow extra travel time.';
  }
  if (tempC >= 38 || feelsLikeC >= 41) {
    return 'High heat advisory — stay hydrated and avoid prolonged direct sun during midday.';
  }
  if (windKmh >= 40) {
    return 'Strong winds expected — exercise caution outdoors and near coastal areas.';
  }
  return undefined;
}

async function fetchOpenMeteoWeather(cityQuery: string): Promise<LiveWeatherCard> {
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
      throw new WeatherProviderError(`Open-Meteo geocoding returned HTTP ${geoRes.status}`, {
        status: geoRes.status,
        provider: 'open-meteo-geocoding',
      });
    }
    const geoJson = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; latitude: number; longitude: number }>;
    };
    const top = geoJson.results?.[0];
    if (!top) {
      throw new WeatherProviderError(`Location "${cityQuery}" was not found by Open-Meteo geocoding.`, {
        status: 404,
        provider: 'open-meteo-geocoding',
      });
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
    throw new WeatherProviderError(`Open-Meteo forecast API returned HTTP ${wRes.status}`, {
      status: wRes.status,
      provider: 'open-meteo',
    });
  }

  const data = (await wRes.json()) as {
    timezone?: string;
    current?: {
      time?: string;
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

  if (!data.current || typeof data.current.temperature_2m !== 'number') {
    throw new WeatherProviderError('Open-Meteo returned an incomplete current weather payload.', {
      status: 502,
      provider: 'open-meteo',
    });
  }

  const cur = data.current;
  const tempC = Number(cur.temperature_2m);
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
  const advisory = computeWeatherAdvisory(tempC, feelsLikeC, windKmh, rainChanceTodayPct, code);

  return {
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
    observationTime: cur.time || undefined,
    lastUpdatedIso: new Date().toISOString(),
  };
}

async function fetchWttrWeatherFallback(cityQuery: string): Promise<LiveWeatherCard> {
  const url = `https://wttr.in/${encodeURIComponent(cityQuery)}?format=j1`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'MadhuAssistant/1.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(6500),
  });
  if (!res.ok) {
    throw new WeatherProviderError(`wttr.in fallback API returned HTTP ${res.status}`, {
      status: res.status,
      provider: 'wttr.in',
    });
  }

  const json = (await res.json()) as {
    current_condition?: Array<{
      temp_C?: string;
      FeelsLikeC?: string;
      humidity?: string;
      windspeedKmph?: string;
      precipMM?: string;
      observation_time?: string;
      localObsDateTime?: string;
      weatherDesc?: Array<{ value?: string }>;
    }>;
    nearest_area?: Array<{
      areaName?: Array<{ value?: string }>;
      country?: Array<{ value?: string }>;
      latitude?: string;
      longitude?: string;
    }>;
    weather?: Array<{
      date?: string;
      mintempC?: string;
      maxtempC?: string;
      hourly?: Array<{
        chanceofrain?: string;
        weatherDesc?: Array<{ value?: string }>;
      }>;
    }>;
  };

  const cur = json.current_condition?.[0];
  if (!cur || !cur.temp_C) {
    throw new WeatherProviderError('wttr.in returned an empty weather payload.', {
      status: 502,
      provider: 'wttr.in',
    });
  }

  const area = json.nearest_area?.[0];
  const locationName = area?.areaName?.[0]?.value || cityQuery;
  const country = area?.country?.[0]?.value || '';
  const lat = Number(area?.latitude ?? 0);
  const lon = Number(area?.longitude ?? 0);
  const tempC = Number(cur.temp_C);
  const feelsLikeC = Number(cur.FeelsLikeC ?? tempC);
  const humidityPct = Number(cur.humidity ?? 0);
  const windKmh = Number(cur.windspeedKmph ?? 0);
  const precipitationMm = Number(cur.precipMM ?? 0);
  const condition = cur.weatherDesc?.[0]?.value || 'Current conditions';

  const dailyForecast = (json.weather || []).slice(0, 4).map((d) => {
    const midHour = d.hourly?.[Math.floor((d.hourly?.length || 1) / 2)] || d.hourly?.[0];
    const maxRain = Math.max(
      0,
      ...(d.hourly || []).map((h) => Number(h.chanceofrain ?? 0)).filter((n) => Number.isFinite(n))
    );
    return {
      date: d.date || '',
      condition: midHour?.weatherDesc?.[0]?.value || condition,
      minC: Number(d.mintempC ?? tempC),
      maxC: Number(d.maxtempC ?? tempC),
      rainProbPct: Number.isFinite(maxRain) ? maxRain : 0,
    };
  });

  const rainChanceTodayPct = dailyForecast[0]?.rainProbPct;
  const advisory = computeWeatherAdvisory(tempC, feelsLikeC, windKmh, rainChanceTodayPct);

  return {
    locationName,
    country,
    latitude: Number.isFinite(lat) ? lat : 0,
    longitude: Number.isFinite(lon) ? lon : 0,
    timezone: 'local',
    temperatureC: tempC,
    feelsLikeC,
    humidityPct,
    windKmh,
    precipitationMm,
    rainChanceTodayPct,
    condition,
    advisory,
    dailyForecast,
    providerName: 'wttr.in Live Weather',
    sourceUrl: `https://wttr.in/${encodeURIComponent(locationName)}`,
    observationTime: cur.localObsDateTime || cur.observation_time,
    lastUpdatedIso: new Date().toISOString(),
  };
}

export async function fetchLiveWeatherData(prompt: string): Promise<LiveWeatherCard> {
  const cityQuery = extractCityFromWeatherPrompt(prompt);
  const cacheKey = `weather:${cityQuery.toLowerCase()}`;
  const cached = getCachedValue<LiveWeatherCard>(cacheKey);
  if (cached) return cached;

  let primaryError: string | null = null;
  try {
    const card = await fetchOpenMeteoWeather(cityQuery);
    setCachedValue(cacheKey, card, 5 * 60_000);
    return card;
  } catch (err) {
    primaryError = err instanceof Error ? err.message : String(err);
    console.warn(`[Madhu Weather] Primary provider Open-Meteo failed for "${cityQuery}": ${primaryError}`);
  }

  try {
    const fallbackCard = await fetchWttrWeatherFallback(cityQuery);
    setCachedValue(cacheKey, fallbackCard, 5 * 60_000);
    return fallbackCard;
  } catch (fallbackErr) {
    const secondaryError = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
    throw new WeatherProviderError(
      `Live weather providers failed for "${cityQuery}" (Open-Meteo: ${primaryError}; wttr.in: ${secondaryError}).`,
      { status: 502, provider: 'open-meteo+wttr.in' }
    );
  }
}
