import React, { useEffect, useState } from 'react';
import {
  Landmark,
  ExternalLink,
  RefreshCw,
  MessageSquare,
  AlertCircle,
  Calendar,
} from 'lucide-react';
import { fetchRbiLatestNewsApi, type RbiNewsBundle, type RbiNewsItem } from '../services/apiClient';

interface RbiLatestNewsViewProps {
  onAskAboutNotice: (prompt: string) => void;
}

type CategoryFilter = 'All' | 'Press Release' | 'Notification';

export const RbiLatestNewsView: React.FC<RbiLatestNewsViewProps> = ({ onAskAboutNotice }) => {
  const [bundle, setBundle] = useState<RbiNewsBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CategoryFilter>('All');

  const loadNews = async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const data = await fetchRbiLatestNewsApi(forceRefresh);
      setBundle(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to fetch official RBI Latest News right now. Please try again.'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadNews(false);
  }, []);

  const filteredItems: RbiNewsItem[] = (bundle?.items || []).filter((item) =>
    filter === 'All' ? true : item.category === filter
  );

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600/12 dark:bg-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-300 shrink-0 mt-0.5">
              <Landmark className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                RBI Latest News
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Official Reserve Bank of India press releases and notifications from{' '}
                <a
                  href="https://www.rbi.org.in/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-0.5"
                >
                  rbi.org.in
                  <ExternalLink className="w-3 h-3" />
                </a>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadNews(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Refreshing...' : 'Refresh Feed'}
            </button>
          </div>
        </div>

        {/* Filter bar + metadata */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex p-1 rounded-lg bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            {(['All', 'Press Release', 'Notification'] as CategoryFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  filter === tab
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab === 'All' ? 'All Updates' : `${tab}s`}
              </button>
            ))}
          </div>

          {bundle?.retrievedAtIso && (
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Last checked:{' '}
              {new Date(bundle.retrievedAtIso).toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                dateStyle: 'medium',
                timeStyle: 'short',
              })}{' '}
              IST
            </span>
          )}
        </div>

        {/* Loading state */}
        {loading && (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2.5 animate-pulse"
              >
                <div className="h-3 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-3 w-full rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            ))}
          </div>
        )}

        {/* Network error state */}
        {!loading && error && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-5 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-2 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
              <p className="font-semibold">Official RBI feed temporarily unavailable</p>
              <p>{error}</p>
              <a
                href="https://www.rbi.org.in/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-indigo-700 dark:text-indigo-300 hover:underline"
              >
                Visit https://www.rbi.org.in/ directly
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        )}

        {/* Unreachable / empty official feed notice */}
        {!loading && !error && bundle && !bundle.available && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 p-5 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-2 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
              <p className="font-semibold">Could not load live announcements from RBI</p>
              <p>
                {bundle.message ||
                  'Unable to reach https://www.rbi.org.in/ at this moment. No placeholder items are shown.'}
              </p>
              <a
                href={bundle.sourceUrl || 'https://www.rbi.org.in/'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-indigo-700 dark:text-indigo-300 hover:underline"
              >
                Open Official RBI Portal
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        )}

        {/* Official announcements list */}
        {!loading && !error && bundle?.available && (
          <div className="space-y-3">
            {filteredItems.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                No {filter.toLowerCase()} items returned in the latest RBI feed snapshot.
              </div>
            ) : (
              filteredItems.map((item, idx) => (
                <article
                  key={`${item.url}-${idx}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2.5 hover:border-indigo-400/70 dark:hover:border-indigo-600/70 transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span
                      className={`font-semibold ${
                        item.category === 'Notification'
                          ? 'text-violet-600 dark:text-violet-400'
                          : 'text-indigo-600 dark:text-indigo-400'
                      }`}
                    >
                      {item.category}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      {item.publishedAt}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{item.sourceName}</span>
                  </div>

                  <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white leading-snug">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                    >
                      {item.title}
                    </a>
                  </h2>

                  {item.summary && (
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      {item.summary}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      Read Official RBI Release
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        onAskAboutNotice(
                          `Summarize and explain the practical impact of this official RBI ${item.category} titled "${item.title}" (published: ${item.publishedAt}, source: ${item.url}).`
                        )
                      }
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Ask Madhu to explain
                    </button>
                  </div>
                </article>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
