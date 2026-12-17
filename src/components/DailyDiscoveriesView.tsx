import React, { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Compass,
  ExternalLink,
  RefreshCw,
  MessageSquare,
  ShieldCheck,
  AlertCircle,
  Clock,
} from 'lucide-react';
import {
  fetchDailyDiscoveriesApi,
  triggerDailyResearchApi,
  type DailyDiscoveriesBundle,
  type DailyDiscoveryItem,
} from '../services/apiClient';
import { getOptionalFirebaseIdToken } from '../services/firebase';

interface DailyDiscoveriesViewProps {
  isAdmin: boolean;
  onAskAboutTopic: (topicPrompt: string) => void;
}

const CATEGORIES = [
  'All',
  'AI & Models',
  'Technology & Software',
  'Productivity & Work',
  'India & Digital Economy',
];

const STATUS_DISPLAY: Record<
  DailyDiscoveryItem['verificationStatus'],
  { label: string; toneClass: string }
> = {
  verified_fact: {
    label: 'Verified Fact',
    toneClass: 'text-emerald-600 dark:text-emerald-400',
  },
  developing_report: {
    label: 'Developing Report',
    toneClass: 'text-indigo-600 dark:text-indigo-400',
  },
  expert_opinion: {
    label: 'Expert Opinion',
    toneClass: 'text-amber-600 dark:text-amber-400',
  },
  uncertain: {
    label: 'Needs Confirmation',
    toneClass: 'text-slate-500 dark:text-slate-400',
  },
};

export const DailyDiscoveriesView: React.FC<DailyDiscoveriesViewProps> = ({
  isAdmin,
  onAskAboutTopic,
}) => {
  const [bundle, setBundle] = useState<DailyDiscoveriesBundle | null>(null);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDiscoveries = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDailyDiscoveriesApi();
      setBundle(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load daily discoveries.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDiscoveries();
  }, []);

  const handleAdminRefresh = async () => {
    const token = await getOptionalFirebaseIdToken();
    if (!token) {
      setError('Administrator sign-in is required to trigger a manual daily research refresh.');
      return;
    }
    setRefreshing(true);
    setError(null);
    try {
      const updated = await triggerDailyResearchApi(token);
      setBundle(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run daily research refresh.');
    } finally {
      setRefreshing(false);
    }
  };

  const filteredItems = (bundle?.items || []).filter(
    (item) => selectedCategory === 'All' || item.category === selectedCategory
  );

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Compass className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Daily Discoveries
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Scheduled daily verified briefing across AI, technology, productivity, and official announcements.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {bundle?.lastRunIso && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                Updated {new Date(bundle.lastRunIso).toLocaleString()}
              </span>
            )}
            {isAdmin && (
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleAdminRefresh()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                {refreshing ? 'Researching...' : 'Run Daily Job'}
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {loading && !bundle ? (
          <div className="space-y-4">
            <div className="h-32 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] animate-pulse" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="h-40 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] animate-pulse" />
              <div className="h-40 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] animate-pulse" />
            </div>
          </div>
        ) : (
          <>
            {bundle?.digest && (
              <section className="rounded-xl border border-indigo-200/80 dark:border-indigo-900/60 bg-white dark:bg-[#0F172A] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                    <ShieldCheck className="w-4 h-4" />
                    <span>Daily Knowledge Digest · {bundle.digest.dateKey}</span>
                  </div>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {bundle.items.length} curated topics
                  </span>
                </div>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                  {bundle.digest.headline}
                </h2>
                <div className="prose prose-sm prose-slate dark:prose-invert max-w-none text-slate-700 dark:text-slate-300">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {bundle.digest.digestMarkdown}
                  </ReactMarkdown>
                </div>
              </section>
            )}

            <div className="flex flex-wrap gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-3">
              {CATEGORIES.map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      active
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-indigo-400'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>

            {filteredItems.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                No discoveries recorded in this category yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredItems.map((item) => {
                  const statusMeta = STATUS_DISPLAY[item.verificationStatus] || STATUS_DISPLAY.developing_report;
                  return (
                    <article
                      key={item.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            {item.category}
                          </span>
                          <span className={`font-semibold ${statusMeta.toneClass}`}>
                            {statusMeta.label}
                          </span>
                        </div>
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                          {item.title}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {item.summary}
                        </p>
                      </div>

                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <a
                            href={item.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline truncate max-w-[210px]"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" />
                            <span className="truncate">{item.sourceName}</span>
                          </a>
                          <span className="tabular-nums">
                            {item.publishedAt
                              ? new Date(item.publishedAt).toLocaleDateString()
                              : item.dateKey}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            onAskAboutTopic(
                              `Explain this discovery in clear practical detail, highlight verified facts vs uncertainties, and note why it matters: "${item.title}" (Source: ${item.sourceName})`
                            )
                          }
                          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800/80 hover:bg-indigo-600 hover:text-white text-slate-800 dark:text-slate-200 text-xs font-medium transition-colors"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Ask Madhu about this topic
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
