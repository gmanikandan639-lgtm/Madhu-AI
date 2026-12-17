import React, { useEffect, useState } from 'react';
import {
  MessageSquarePlus,
  Send,
  CheckCircle2,
  Shield,
  Clock,
  Check,
  XCircle,
  Sparkles,
} from 'lucide-react';
import {
  fetchAdminSuggestionsApi,
  fetchMySuggestionsApi,
  reviewAdminSuggestionApi,
  submitSuggestionApi,
  type SuggestionItem,
} from '../services/apiClient';
import { auth, db, getOptionalFirebaseIdToken, handleFirestoreError, OperationType } from '../services/firebase';
import { collection, doc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, where } from 'firebase/firestore';

interface SuggestionsFeedbackViewProps {
  isAuthenticated: boolean;
  isVerifiedAdmin: boolean;
  userEmail: string | null;
}

const STATUS_BADGE: Record<SuggestionItem['status'], { label: string; className: string }> = {
  pending: { label: 'Pending Review', className: 'text-amber-600 dark:text-amber-400' },
  approved: { label: 'Approved', className: 'text-emerald-600 dark:text-emerald-400' },
  implemented: { label: 'Implemented', className: 'text-indigo-600 dark:text-indigo-400' },
  rejected: { label: 'Declined', className: 'text-slate-500 dark:text-slate-400' },
};

export const SuggestionsFeedbackView: React.FC<SuggestionsFeedbackViewProps> = ({
  isAuthenticated,
  isVerifiedAdmin,
  userEmail,
}) => {
  const [suggestionText, setSuggestionText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [myItems, setMyItems] = useState<SuggestionItem[]>([]);
  const [adminItems, setAdminItems] = useState<SuggestionItem[]>([]);
  const [loadingMine, setLoadingMine] = useState(true);
  const [adminFilter, setAdminFilter] = useState<string>('pending');
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});
  const [routingHints, setRoutingHints] = useState<Record<string, string>>({});
  const [moderatingId, setModeratingId] = useState<string | null>(null);

  const loadMine = async () => {
    setLoadingMine(true);
    try {
      const token = await getOptionalFirebaseIdToken();
      const serverRes = await fetchMySuggestionsApi(token);
      let combined = serverRes.items;

      // Also read user's own Firestore suggestions directly when signed in & verified
      if (auth?.currentUser?.emailVerified && db) {
        const uid = auth.currentUser.uid;
        try {
          const q = query(
            collection(db, 'userSuggestions'),
            where('uid', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(30)
          );
          const snap = await getDocs(q);
          const map = new Map<string, SuggestionItem>();
          for (const it of combined) map.set(it.id, it);
          for (const d of snap.docs) {
            const raw = d.data() as Record<string, unknown>;
            const id = String(raw.id || d.id);
            if (!map.has(id)) {
              map.set(id, {
                id,
                uid: String(raw.uid || uid),
                suggestion: String(raw.suggestion || ''),
                category: String(raw.category || 'other'),
                summary: String(raw.summary || ''),
                status: (raw.status as SuggestionItem['status']) || 'pending',
                adminNote: typeof raw.adminNote === 'string' ? raw.adminNote : undefined,
                approvedRoutingHint:
                  typeof raw.approvedRoutingHint === 'string' ? raw.approvedRoutingHint : undefined,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              });
            }
          }
          combined = Array.from(map.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
        } catch (fsErr) {
          const msg = fsErr instanceof Error ? fsErr.message : String(fsErr);
          if (msg.toLowerCase().includes('permission')) {
            handleFirestoreError(fsErr, OperationType.LIST, 'userSuggestions');
          }
        }
      }
      setMyItems(combined);
    } catch {
      // keep existing items on transient failure
    } finally {
      setLoadingMine(false);
    }
  };

  const loadAdminQueue = async () => {
    if (!isVerifiedAdmin) return;
    const token = await getOptionalFirebaseIdToken();
    if (!token) return;
    try {
      const res = await fetchAdminSuggestionsApi(token, adminFilter === 'all' ? undefined : adminFilter);
      setAdminItems(res.items);
    } catch {
      // ignore transient admin fetch error
    }
  };

  useEffect(() => {
    void loadMine();
  }, [isAuthenticated, userEmail]);

  useEffect(() => {
    if (isVerifiedAdmin) {
      void loadAdminQueue();
    }
  }, [isVerifiedAdmin, adminFilter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = suggestionText.trim();
    if (clean.length < 3) {
      setError('Please enter at least 3 characters describing your suggestion.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const token = await getOptionalFirebaseIdToken();
      const res = await submitSuggestionApi(clean, token);

      // If signed in with verified Firebase user & server wasn't wired with Admin SDK JSON,
      // also mirror the verified owner record directly to Firestore `userSuggestions` under security rules.
      if (res.persistedIn !== 'firestore' && auth?.currentUser?.emailVerified && db) {
        const docPath = `userSuggestions/${res.record.id}`;
        try {
          await setDoc(doc(db, 'userSuggestions', res.record.id), {
            id: res.record.id,
            uid: auth.currentUser.uid,
            ...(auth.currentUser.email ? { userEmail: auth.currentUser.email } : {}),
            suggestion: res.record.suggestion,
            category: res.record.category,
            summary: res.record.summary,
            status: 'pending',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (fsErr) {
          const msg = fsErr instanceof Error ? fsErr.message : String(fsErr);
          if (msg.toLowerCase().includes('permission')) {
            handleFirestoreError(fsErr, OperationType.CREATE, docPath);
          }
        }
      }

      setMyItems((prev) => [res.record, ...prev]);
      setSuggestionText('');
      setNotice(
        `Suggestion recorded under "${res.record.category.replace(/_/g, ' ')}" and queued for review. Thank you!`
      );
      if (isVerifiedAdmin) {
        void loadAdminQueue();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit suggestion.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleModerate = async (
    item: SuggestionItem,
    status: 'approved' | 'rejected' | 'implemented'
  ) => {
    const token = await getOptionalFirebaseIdToken();
    if (!token) return;
    setModeratingId(item.id);
    setError(null);
    try {
      const res = await reviewAdminSuggestionApi(
        item.id,
        {
          status,
          adminNote: adminNotes[item.id] ?? item.adminNote,
          approvedRoutingHint:
            status === 'approved' || status === 'implemented'
              ? routingHints[item.id] ?? item.approvedRoutingHint ?? item.summary
              : '',
        },
        token
      );
      setAdminItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
      setMyItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update suggestion status.');
    } finally {
      setModeratingId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2">
            <MessageSquarePlus className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Suggestions &amp; Continuous Improvement
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Share response style ideas, language feedback, voice improvements, or feature requests. Approved preferences guide future answers without changing system security.
          </p>
        </div>

        {/* Submission Form */}
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3"
        >
          <label
            htmlFor="suggestion-input"
            className="block text-sm font-semibold text-slate-900 dark:text-white"
          >
            Submit a Suggestion
          </label>
          <textarea
            id="suggestion-input"
            rows={4}
            maxLength={2000}
            value={suggestionText}
            onChange={(e) => setSuggestionText(e.target.value)}
            placeholder="Example: Provide shorter bullet-point summaries first before detailed tables, or add more Tamil conversational examples..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {isAuthenticated
                ? `Signed in as ${userEmail}`
                : 'Submitting in public session (sign in via Settings to sync across devices)'}
            </span>
            <button
              type="submit"
              disabled={submitting || suggestionText.trim().length < 3}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting ? 'Submitting...' : 'Submit Suggestion'}
            </button>
          </div>

          {notice && (
            <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 pt-1">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}
          {error && (
            <div className="text-xs text-amber-600 dark:text-amber-400 pt-1">{error}</div>
          )}
        </form>

        {/* My Submitted Suggestions */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              My Submitted Suggestions
            </h2>
            <span className="text-xs text-slate-400 tabular-nums">{myItems.length}</span>
          </div>

          {loadingMine ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
              Loading your suggestions...
            </div>
          ) : myItems.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
              No suggestions submitted yet in this account/session.
            </div>
          ) : (
            <div className="space-y-3">
              {myItems.map((item) => {
                const badge = STATUS_BADGE[item.status] || STATUS_BADGE.pending;
                return (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-500 dark:text-slate-400 capitalize">
                        {item.category.replace(/_/g, ' ')}
                      </span>
                      <span className={`font-semibold ${badge.className}`}>{badge.label}</span>
                    </div>
                    <p className="text-sm text-slate-800 dark:text-slate-100">{item.suggestion}</p>
                    {item.adminNote && (
                      <p className="text-xs text-indigo-600 dark:text-indigo-400">
                        Admin Note: {item.adminNote}
                      </p>
                    )}
                    <div className="flex items-center gap-1 text-[11px] text-slate-400 tabular-nums">
                      <Clock className="w-3 h-3" />
                      {new Date(item.createdAtMs).toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Administrator Moderation Queue */}
        {isVerifiedAdmin && (
          <section className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Administrator Review Queue
                </h2>
              </div>
              <select
                value={adminFilter}
                onChange={(e) => setAdminFilter(e.target.value)}
                aria-label="Filter suggestions by status"
                className="px-2.5 py-1 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
              >
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="implemented">Implemented</option>
                <option value="rejected">Declined</option>
                <option value="all">All</option>
              </select>
            </div>

            {adminItems.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                No suggestions matching "{adminFilter}".
              </p>
            ) : (
              <div className="space-y-3">
                {adminItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-500 dark:text-slate-400">
                        {item.userEmail || item.uid} · {item.category.replace(/_/g, ' ')}
                      </span>
                      <span className={STATUS_BADGE[item.status]?.className || ''}>
                        {STATUS_BADGE[item.status]?.label || item.status}
                      </span>
                    </div>
                    <p className="text-sm text-slate-900 dark:text-slate-100">{item.suggestion}</p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={routingHints[item.id] ?? item.approvedRoutingHint ?? item.summary}
                        onChange={(e) =>
                          setRoutingHints((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="Approved response-style hint (safe, read-only)"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                      />
                      <input
                        type="text"
                        value={adminNotes[item.id] ?? item.adminNote ?? ''}
                        onChange={(e) =>
                          setAdminNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="Admin note for submitter (optional)"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={moderatingId === item.id}
                        onClick={() => void handleModerate(item, 'approved')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={moderatingId === item.id}
                        onClick={() => void handleModerate(item, 'implemented')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Mark Implemented
                      </button>
                      <button
                        type="button"
                        disabled={moderatingId === item.id}
                        onClick={() => void handleModerate(item, 'rejected')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
