import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  CloudSun,
  ExternalLink,
  Globe,
  RefreshCw,
  Search,
  Trophy,
} from 'lucide-react';
import {
  fetchLiveCricketRefreshApi,
  type GroundingPayload,
  type LiveCricketCard,
  type LiveCurrencyCard,
  type LiveDataBundle,
  type LiveWeatherCard,
} from '../services/apiClient';

function isSafeHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('http://');
}

function formatDisplayTime(iso: string | undefined): string {
  if (!iso) return 'Just now';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const CricketLiveView: React.FC<{
  initialCard?: LiveCricketCard;
  notice?: string;
  promptHint?: string;
}> = ({ initialCard, notice, promptHint }) => {
  const [card, setCard] = useState<LiveCricketCard | undefined>(initialCard);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(Boolean(initialCard?.isLive));
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [selectedInningsIdx, setSelectedInningsIdx] = useState(0);

  useEffect(() => {
    setCard(initialCard);
    setAutoRefresh(Boolean(initialCard?.isLive));
    setSelectedInningsIdx(0);
  }, [initialCard]);

  const runRefresh = async (force = true) => {
    if (!card?.providerConfigured) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetchLiveCricketRefreshApi({
        q: promptHint,
        matchId: card.matchId,
        refresh: force,
      });
      if (res.card) {
        setCard(res.card);
        if (!res.card.isLive) {
          setAutoRefresh(false);
        }
      } else if (res.error) {
        setRefreshError(res.error);
      }
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : 'Unable to refresh scorecard.');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!autoRefresh || !card?.providerConfigured) return;
    const timer = window.setInterval(() => {
      void runRefresh(true);
    }, 30_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, card?.matchId, card?.providerConfigured]);

  if (!card && !notice) return null;

  if (!card && notice) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-4 py-3 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2.5">
        <Trophy className="w-4 h-4 text-indigo-500 shrink-0" />
        <span>{notice}</span>
      </div>
    );
  }

  if (!card) return null;

  const activeInnings = card.innings[selectedInningsIdx] || card.innings[0];
  const hasScorecardTables =
    Boolean(activeInnings?.batters && activeInnings.batters.length > 0) ||
    Boolean(activeInnings?.bowlers && activeInnings.bowlers.length > 0);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Trophy className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
              {card.name}
            </span>
            {card.matchType && (
              <>
                <span aria-hidden="true">·</span>
                <span className="uppercase">{card.matchType}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className={card.isLive ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''}>
              {card.isLive ? 'Live Match' : card.matchEnded ? 'Completed' : 'Fixture'}
            </span>
          </div>
          <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{card.status}</p>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            {card.venue && <span>{card.venue}</span>}
            {card.venue && <span aria-hidden="true">·</span>}
            <span className="tabular-nums">Updated {formatDisplayTime(card.lastUpdatedIso)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void runRefresh(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing' : 'Refresh'}
          </button>

          {card.isLive && (
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                autoRefresh
                  ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Auto 30s: {autoRefresh ? 'On' : 'Off'}
            </button>
          )}
        </div>
      </div>

      {/* Innings Score Summary */}
      {card.innings.length > 0 && (
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
            {card.innings.map((inn, idx) => (
              <button
                key={`${inn.inning}-${idx}`}
                type="button"
                onClick={() => setSelectedInningsIdx(idx)}
                className={`px-4 py-3 text-left transition-colors ${
                  selectedInningsIdx === idx
                    ? 'bg-slate-50 dark:bg-slate-900/60'
                    : 'hover:bg-slate-50/60 dark:hover:bg-slate-900/30'
                }`}
              >
                <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {inn.inning}
                </div>
                <div className="mt-1 flex items-baseline gap-2.5">
                  <span className="text-lg font-bold text-slate-900 dark:text-white tabular-nums font-mono">
                    {inn.runs}/{inn.wickets}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    ({inn.overs} ov)
                  </span>
                  {inn.runRate && (
                    <span className="text-xs text-indigo-600 dark:text-indigo-400 tabular-nums font-mono">
                      RR {inn.runRate}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>

          {/* Batting & Bowling Scorecard Tables */}
          {hasScorecardTables && activeInnings && (
            <div className="p-4 space-y-4">
              {activeInnings.batters && activeInnings.batters.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="py-1.5 pr-3 font-medium">Batter</th>
                        <th className="py-1.5 px-2 font-medium text-right">R</th>
                        <th className="py-1.5 px-2 font-medium text-right">B</th>
                        <th className="py-1.5 px-2 font-medium text-right">4s</th>
                        <th className="py-1.5 px-2 font-medium text-right">6s</th>
                        <th className="py-1.5 pl-2 font-medium text-right">SR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {activeInnings.batters.map((b, bIdx) => (
                        <tr key={`${b.name}-${bIdx}`}>
                          <td className="py-1.5 pr-3">
                            <div className="font-medium text-slate-800 dark:text-slate-100">{b.name}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{b.dismissal}</div>
                          </td>
                          <td className="py-1.5 px-2 text-right font-semibold tabular-nums">{b.runs}</td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{b.balls}</td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{b.fours}</td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{b.sixes}</td>
                          <td className="py-1.5 pl-2 text-right text-slate-500 tabular-nums">{b.strikeRate}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeInnings.bowlers && activeInnings.bowlers.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-left">
                        <th className="py-1.5 pr-3 font-medium">Bowler</th>
                        <th className="py-1.5 px-2 font-medium text-right">O</th>
                        <th className="py-1.5 px-2 font-medium text-right">M</th>
                        <th className="py-1.5 px-2 font-medium text-right">R</th>
                        <th className="py-1.5 px-2 font-medium text-right">W</th>
                        <th className="py-1.5 pl-2 font-medium text-right">Econ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {activeInnings.bowlers.map((bw, bwIdx) => (
                        <tr key={`${bw.name}-${bwIdx}`}>
                          <td className="py-1.5 pr-3 font-medium text-slate-800 dark:text-slate-100">
                            {bw.name}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{bw.overs}</td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{bw.maidens}</td>
                          <td className="py-1.5 px-2 text-right text-slate-500 tabular-nums">{bw.runs}</td>
                          <td className="py-1.5 px-2 text-right font-semibold tabular-nums">{bw.wickets}</td>
                          <td className="py-1.5 pl-2 text-right text-slate-500 tabular-nums">{bw.economy}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Upcoming Fixtures */}
      {card.upcomingFixtures && card.upcomingFixtures.length > 0 && (
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Upcoming Fixtures
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {card.upcomingFixtures.map((fx, fIdx) => (
              <div key={fIdx} className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-800 dark:text-slate-200">{fx.name}</span>
                <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                  {fx.dateTimeGMT || fx.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {refreshError && (
        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 text-xs text-amber-600 dark:text-amber-400">
          {refreshError}
        </div>
      )}
    </div>
  );
};

export const WeatherLiveView: React.FC<{ card: LiveWeatherCard }> = ({ card }) => {
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CloudSun className="w-5 h-5 text-indigo-500 shrink-0" />
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">
              {card.locationName}
              {card.country ? `, ${card.country}` : ''}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {card.condition} · Updated {formatDisplayTime(card.lastUpdatedIso)}
            </div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums font-mono">
            {card.temperatureC}°C
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Feels like {card.feelsLikeC}°C
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
        <div className="px-4 py-2.5">
          <div className="text-slate-500 dark:text-slate-400">Humidity</div>
          <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {card.humidityPct}%
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-slate-500 dark:text-slate-400">Wind</div>
          <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {card.windKmh} km/h
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-slate-500 dark:text-slate-400">Rain Chance Today</div>
          <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {card.rainChanceTodayPct ?? 0}%
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-slate-500 dark:text-slate-400">Precipitation</div>
          <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {card.precipitationMm} mm
          </div>
        </div>
      </div>

      {card.advisory && (
        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 text-xs text-amber-700 dark:text-amber-300 bg-amber-50/50 dark:bg-amber-950/20">
          {card.advisory}
        </div>
      )}

      {card.dailyForecast.length > 0 && (
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-500 dark:text-slate-400 text-left">
                <th className="py-1 pr-3 font-medium">Date</th>
                <th className="py-1 px-2 font-medium">Forecast</th>
                <th className="py-1 px-2 font-medium text-right">Low / High</th>
                <th className="py-1 pl-2 font-medium text-right">Rain</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {card.dailyForecast.map((d) => (
                <tr key={d.date}>
                  <td className="py-1.5 pr-3 tabular-nums text-slate-700 dark:text-slate-200">{d.date}</td>
                  <td className="py-1.5 px-2 text-slate-600 dark:text-slate-300">{d.condition}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums text-slate-800 dark:text-slate-100">
                    {d.minC}° / {d.maxC}°C
                  </td>
                  <td className="py-1.5 pl-2 text-right tabular-nums text-slate-500">{d.rainProbPct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span>
          Source:{' '}
          {isSafeHttpUrl(card.sourceUrl) ? (
            <a
              href={card.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
            >
              {card.providerName}
            </a>
          ) : (
            <span className="font-medium">{card.providerName}</span>
          )}
        </span>
        <span className="tabular-nums">
          {card.observationTime ? `Observed ${card.observationTime} · ` : ''}
          Retrieved {formatDisplayTime(card.lastUpdatedIso)}
        </span>
      </div>
    </div>
  );
};

export const CurrencyLiveView: React.FC<{ card: LiveCurrencyCard }> = ({ card }) => {
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <ArrowRightLeft className="w-4 h-4 text-indigo-500 shrink-0" />
          <span className="font-medium text-slate-700 dark:text-slate-200">Live Exchange Rate</span>
          <span aria-hidden="true">·</span>
          <span>{card.providerName}</span>
        </div>
        <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          Updated {formatDisplayTime(card.lastUpdatedIso)}
        </span>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
        <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tabular-nums font-mono">
          {card.amount.toLocaleString('en-US')} {card.fromCurrency} ={' '}
          {card.convertedAmount.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}{' '}
          {card.toCurrency}
        </div>
        <div className="text-xs text-indigo-600 dark:text-indigo-400 tabular-nums font-mono">
          1 {card.fromCurrency} = {card.rate.toFixed(4)} {card.toCurrency}
        </div>
      </div>

      {card.secondaryRateNote && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          Cross-check: {card.secondaryRateNote}
        </div>
      )}
    </div>
  );
};

export const LiveCardsBundleView: React.FC<{
  liveData?: LiveDataBundle;
  promptHint?: string;
}> = ({ liveData, promptHint }) => {
  if (!liveData) return null;
  return (
    <div className="space-y-2.5 w-full">
      {(liveData.cricketCard || liveData.cricketNotice) && (
        <CricketLiveView
          initialCard={liveData.cricketCard}
          notice={liveData.cricketNotice}
          promptHint={promptHint}
        />
      )}
      {liveData.weatherCard && <WeatherLiveView card={liveData.weatherCard} />}
      {liveData.currencyCard && <CurrencyLiveView card={liveData.currencyCard} />}
    </div>
  );
};

export const GroundingFooterView: React.FC<{ grounding?: GroundingPayload }> = ({ grounding }) => {
  if (!grounding) return null;

  const validSources = grounding.sources.filter((s) => isSafeHttpUrl(s.url));
  const validSuggestions = grounding.searchSuggestions.filter((s) => isSafeHttpUrl(s.url));

  const engineLabel =
    grounding.searchEngine === 'google_search'
      ? 'Google Search Grounding'
      : grounding.searchEngine === 'live_web_feeds'
        ? 'Live Web Feeds (News · RBI · Cricinfo)'
        : grounding.searchEngine === 'open_meteo'
          ? 'Open-Meteo Live Weather'
          : grounding.searchEngine === 'exchange_rate_api'
            ? 'Live Exchange Rate Feed'
            : 'Live Cricket Feed';

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 px-4 py-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
        <Globe className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
        <span className="font-medium text-slate-700 dark:text-slate-200">{engineLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">Retrieved {formatDisplayTime(grounding.retrievedAtIso)}</span>
        {validSources.length > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>{validSources.length} verified source{validSources.length > 1 ? 's' : ''}</span>
          </>
        )}
      </div>

      {validSources.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap gap-2">
          {validSources.map((src, idx) => (
            <a
              key={`${src.url}-${idx}`}
              href={src.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-slate-700 dark:text-slate-200 hover:border-indigo-400 dark:hover:border-indigo-500 transition-colors max-w-full"
            >
              <span className="truncate max-w-[220px] font-medium">{src.title}</span>
              <span className="text-[11px] text-slate-400 truncate max-w-[120px]">({src.domain})</span>
              <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
            </a>
          ))}
        </div>
      )}

      {grounding.searchEngine === 'google_search' && validSuggestions.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <Search className="w-3 h-3" />
            Google Search Suggestions:
          </span>
          {validSuggestions.map((sug, idx) => (
            <a
              key={`${sug.url}-${idx}`}
              href={sug.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 transition-colors"
            >
              <span>{sug.label}</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
};
