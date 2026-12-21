import React, { useCallback, useEffect, useState } from 'react';
import {
  Shield,
  ArrowLeft,
  LogOut,
  LogIn,
  RefreshCw,
  Search,
  RotateCcw,
  Ban,
  CheckCircle2,
  Sliders,
  History,
  MessageSquarePlus,
  Users,
  Activity,
  AlertTriangle,
  X,
  Eye,
} from 'lucide-react';
import {
  blockAdminVisitorApi,
  fetchAdminAuditLogsApi,
  fetchAdminDashboardApi,
  fetchAdminSettingsApi,
  fetchAdminSuggestionsApi,
  fetchAdminVisitorDetailApi,
  fetchAdminVisitorsApi,
  resetAdminVisitorQuotaApi,
  reviewAdminSuggestionApi,
  updateAdminSettingsApi,
  verifyAdminMeApi,
  type AdminAuditLogEntry,
  type AdminDashboardMetrics,
  type QuotaSettings,
  type SuggestionItem,
  type VisitorDailyHistoryRow,
  type VisitorUsageSummaryItem,
} from '../services/apiClient';
import {
  getNonAnonymousFirebaseIdToken,
  isAnonymousUser,
  signInWithEmailAccount,
  signInWithGoogleAccount,
  signOutFirebase,
  subscribeToAuth,
} from '../services/firebase';
import type { User } from 'firebase/auth';

interface AdminPortalViewProps {
  onBackToApp: () => void;
  onAuthChanged?: () => void;
}

type AdminTab = 'overview' | 'visitors' | 'settings' | 'audit' | 'suggestions';

const TIMEZONE_OPTIONS = [
  'Asia/Kolkata',
  'UTC',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
];

export const AdminPortalView: React.FC<AdminPortalViewProps> = ({
  onBackToApp,
  onAuthChanged,
}) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [verifyingAdmin, setVerifyingAdmin] = useState(false);
  const [verifiedAdminEmail, setVerifiedAdminEmail] = useState<string | null>(null);
  const [accessDeniedMsg, setAccessDeniedMsg] = useState<string | null>(null);

  // Admin login form state (NO signup/registration)
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Dashboard state
  const [tab, setTab] = useState<AdminTab>('overview');
  const [loadingData, setLoadingData] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<AdminDashboardMetrics | null>(null);
  const [visitors, setVisitors] = useState<VisitorUsageSummaryItem[]>([]);
  const [visitorSearch, setVisitorSearch] = useState('');
  const [selectedVisitor, setSelectedVisitor] = useState<{
    visitor: VisitorUsageSummaryItem;
    history: VisitorDailyHistoryRow[];
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [settingsForm, setSettingsForm] = useState<QuotaSettings>({
    limitEnabled: true,
    defaultDailyLimit: 15,
    resetTimezone: 'Asia/Kolkata',
    updatedBy: 'system',
    updatedAtIso: '',
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const [auditLogs, setAuditLogs] = useState<AdminAuditLogEntry[]>([]);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);

  useEffect(() => {
    const unsub = subscribeToAuth((u) => {
      setFirebaseUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const verifyCurrentAdmin = useCallback(async () => {
    if (!authReady) return;
    if (!firebaseUser || isAnonymousUser(firebaseUser)) {
      setVerifiedAdminEmail(null);
      setAccessDeniedMsg(null);
      return;
    }

    setVerifyingAdmin(true);
    setAccessDeniedMsg(null);
    try {
      const token = await getNonAnonymousFirebaseIdToken(true);
      if (!token) {
        setVerifiedAdminEmail(null);
        return;
      }
      const res = await verifyAdminMeApi(token);
      if (res.isAdmin) {
        setVerifiedAdminEmail(res.email || firebaseUser.email || 'Administrator');
      } else {
        setVerifiedAdminEmail(null);
        setAccessDeniedMsg('This account does not have administrator permissions.');
      }
    } catch (err) {
      setVerifiedAdminEmail(null);
      setAccessDeniedMsg(
        err instanceof Error
          ? err.message
          : 'This account is not authorized to access the Madhu AI Admin Portal.'
      );
    } finally {
      setVerifyingAdmin(false);
    }
  }, [authReady, firebaseUser]);

  useEffect(() => {
    void verifyCurrentAdmin();
  }, [verifyCurrentAdmin]);

  const loadAllAdminData = useCallback(async () => {
    if (!verifiedAdminEmail) return;
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setLoadingData(true);
    setActionError(null);
    try {
      const [dash, vis, cfg, logs, sugg] = await Promise.all([
        fetchAdminDashboardApi(token),
        fetchAdminVisitorsApi(token, visitorSearch),
        fetchAdminSettingsApi(token),
        fetchAdminAuditLogsApi(token),
        fetchAdminSuggestionsApi(token),
      ]);
      setDashboard(dash);
      setVisitors(vis.items);
      setSettingsForm(cfg.settings);
      setAuditLogs(logs.items);
      setSuggestions(sugg.items);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to load admin metrics.');
    } finally {
      setLoadingData(false);
    }
  }, [verifiedAdminEmail, visitorSearch]);

  useEffect(() => {
    if (verifiedAdminEmail) {
      void loadAllAdminData();
    }
  }, [verifiedAdminEmail]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGoogleAdminLogin = async () => {
    setLoginBusy(true);
    setLoginError(null);
    setAccessDeniedMsg(null);
    try {
      await signInWithGoogleAccount();
      onAuthChanged?.();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleEmailAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    setAccessDeniedMsg(null);
    try {
      await signInWithEmailAccount(emailInput, passwordInput);
      setPasswordInput('');
      onAuthChanged?.();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Invalid administrator credentials.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setVerifiedAdminEmail(null);
    setDashboard(null);
    setVisitors([]);
    setSelectedVisitor(null);
    setAuditLogs([]);
    await signOutFirebase();
    onAuthChanged?.();
  };

  const handleVisitorSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setLoadingData(true);
    setActionError(null);
    try {
      const res = await fetchAdminVisitorsApi(token, visitorSearch);
      setVisitors(res.items);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Visitor search failed.');
    } finally {
      setLoadingData(false);
    }
  };

  const handleOpenVisitorDetail = async (uid: string) => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setLoadingDetail(true);
    setActionError(null);
    try {
      const detail = await fetchAdminVisitorDetailApi(token, uid);
      setSelectedVisitor(detail);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to load visitor history.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleResetQuota = async (uid: string) => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setActionError(null);
    setStatusNotice(null);
    try {
      await resetAdminVisitorQuotaApi(token, uid);
      setStatusNotice(`Daily quota reset for ${uid.slice(0, 18)}.`);
      await loadAllAdminData();
      if (selectedVisitor?.visitor.uid === uid) {
        const refreshed = await fetchAdminVisitorDetailApi(token, uid);
        setSelectedVisitor(refreshed);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to reset visitor quota.');
    }
  };

  const handleToggleBlock = async (item: VisitorUsageSummaryItem) => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setActionError(null);
    setStatusNotice(null);
    try {
      const willBlock = !item.blocked;
      await blockAdminVisitorApi(token, item.uid, {
        blocked: willBlock,
        durationHours: willBlock ? 24 : undefined,
        reason: willBlock ? 'Temporarily blocked from Admin Portal' : undefined,
      });
      setStatusNotice(
        willBlock
          ? `Visitor ${item.uid.slice(0, 18)} temporarily blocked for 24 hours.`
          : `Visitor ${item.uid.slice(0, 18)} unblocked.`
      );
      await loadAllAdminData();
      if (selectedVisitor?.visitor.uid === item.uid) {
        const refreshed = await fetchAdminVisitorDetailApi(token, item.uid);
        setSelectedVisitor(refreshed);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update block status.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setSavingSettings(true);
    setActionError(null);
    setStatusNotice(null);
    try {
      const res = await updateAdminSettingsApi(token, {
        limitEnabled: settingsForm.limitEnabled,
        defaultDailyLimit: Number(settingsForm.defaultDailyLimit),
        resetTimezone: settingsForm.resetTimezone,
      });
      setSettingsForm(res.settings);
      setStatusNotice('Quota settings saved successfully.');
      await loadAllAdminData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save quota settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleReviewSuggestion = async (
    id: string,
    status: 'approved' | 'rejected' | 'implemented'
  ) => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setActionError(null);
    setStatusNotice(null);
    try {
      await reviewAdminSuggestionApi(id, { status }, token);
      setStatusNotice(`Suggestion updated to ${status}.`);
      const [sugg, logs] = await Promise.all([
        fetchAdminSuggestionsApi(token),
        fetchAdminAuditLogsApi(token),
      ]);
      setSuggestions(sugg.items);
      setAuditLogs(logs.items);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update suggestion.');
    }
  };

  // Show dedicated Admin Login screen if not verified admin
  if (!authReady || verifyingAdmin) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-slate-50 dark:bg-[#070B16] px-4">
        <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
          <RefreshCw className="w-4 h-4 animate-spin text-indigo-500" />
          <span>Verifying administrator session...</span>
        </div>
      </div>
    );
  }

  if (!verifiedAdminEmail) {
    const signedInNonAdmin = Boolean(firebaseUser && !isAnonymousUser(firebaseUser));
    return (
      <div className="min-h-screen w-full bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#090E1D]/90 flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Madhu AI
          </button>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Administrator Access Only
          </span>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 sm:p-8 shadow-xl space-y-6">
            <div className="space-y-2 text-center">
              <div className="w-12 h-12 rounded-xl bg-indigo-600/12 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 mx-auto flex items-center justify-center">
                <Shield className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Madhu AI Admin Login
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                This portal is restricted to verified administrators. Normal visitors do not need an account to use Madhu AI.
              </p>
            </div>

            {signedInNonAdmin && accessDeniedMsg ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-800 dark:text-red-200 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Access Denied
                  </div>
                  <p>{accessDeniedMsg}</p>
                  <p className="opacity-80 pt-1">Signed in as: {firebaseUser?.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleAdminLogout()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium text-slate-800 dark:text-slate-100"
                >
                  <LogOut className="w-4 h-4" />
                  Sign Out &amp; Try Another Account
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <button
                  type="button"
                  disabled={loginBusy}
                  onClick={() => void handleGoogleAdminLogin()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
                >
                  <LogIn className="w-4 h-4" />
                  Sign in with Google (Admin)
                </button>

                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-slate-200 dark:border-slate-800" />
                  </div>
                  <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
                    <span className="bg-white dark:bg-[#0F172A] px-2 text-slate-400">
                      Or administrator email
                    </span>
                  </div>
                </div>

                <form onSubmit={handleEmailAdminLogin} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Admin Email
                    </label>
                    <input
                      type="email"
                      required
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="admin@domain.com"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="Enter password"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loginBusy}
                    className="w-full px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-sm font-semibold text-slate-800 dark:text-slate-100 transition-colors"
                  >
                    {loginBusy ? 'Signing in...' : 'Sign In as Administrator'}
                  </button>
                </form>

                {loginError && (
                  <p className="text-xs text-red-600 dark:text-red-400 text-center">{loginError}</p>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  // Verified Admin Dashboard
  const maxTrendValue = Math.max(
    1,
    ...(dashboard?.dailyTrend || []).map((d) => Math.max(d.totalRequests, d.successfulRequests))
  );

  return (
    <div className="min-h-screen w-full bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Header */}
      <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#090E1D]/95 backdrop-blur flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Back to Chat</span>
          </button>
          <span className="text-slate-300 dark:text-slate-700">/</span>
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-emerald-500 shrink-0" />
            <span className="text-sm font-bold truncate">Admin Portal</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span className="hidden md:inline text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
            {verifiedAdminEmail} · Unlimited
          </span>
          <button
            type="button"
            disabled={loadingData}
            onClick={() => void loadAllAdminData()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-red-300/70 dark:border-red-900/70 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1020] overflow-x-auto">
        <nav className="flex items-center gap-1 max-w-6xl mx-auto">
          {(
            [
              { id: 'overview', label: 'Overview', icon: <Activity className="w-3.5 h-3.5" /> },
              { id: 'visitors', label: 'Visitors', icon: <Users className="w-3.5 h-3.5" /> },
              { id: 'settings', label: 'Quota Settings', icon: <Sliders className="w-3.5 h-3.5" /> },
              { id: 'audit', label: 'Audit Logs', icon: <History className="w-3.5 h-3.5" /> },
              {
                id: 'suggestions',
                label: `Suggestions (${suggestions.length})`,
                icon: <MessageSquarePlus className="w-3.5 h-3.5" />,
              },
            ] as Array<{ id: AdminTab; label: string; icon: React.ReactNode }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                tab === t.id
                  ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-6xl mx-auto space-y-6">
          {statusNotice && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {statusNotice}
              </span>
              <button type="button" onClick={() => setStatusNotice(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionError && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
              <span>{actionError}</span>
              <button type="button" onClick={() => setActionError(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* OVERVIEW TAB */}
          {tab === 'overview' && (
            <div className="space-y-6">
              {!dashboard ? (
                <div className="text-sm text-slate-500">Loading usage analytics...</div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      Active day: <strong className="text-slate-700 dark:text-slate-200">{dashboard.dayKey}</strong> · Timezone: {dashboard.resetTimezone} · Limit: {dashboard.settings.limitEnabled ? `${dashboard.settings.defaultDailyLimit}/day` : 'Disabled'}
                    </span>
                    <span>Storage: {dashboard.persistedIn}</span>
                  </div>

                  {/* Primary KPI Grid */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                    {[
                      { label: 'Total Public Visitors', value: dashboard.totalPublicVisitors },
                      { label: 'Total Requests Today', value: dashboard.totalRequestsToday },
                      { label: 'Successful Today', value: dashboard.successfulRequestsToday },
                      { label: 'Failed Today (No Charge)', value: dashboard.failedRequestsToday },
                      { label: 'Active Visitors Today', value: dashboard.activeVisitorsToday },
                      { label: 'Visitors at Daily Limit', value: dashboard.visitorsAtLimitToday },
                      { label: 'Avg Requests / Visitor', value: dashboard.averageRequestsPerVisitor },
                      { label: 'Admin Requests (Separate)', value: dashboard.adminRequestsToday },
                    ].map((card) => (
                      <div
                        key={card.label}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 space-y-1"
                      >
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {card.label}
                        </div>
                        <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                          {card.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Gemini Token Usage & Honest Billing Note */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Gemini Token Usage Today
                      </h2>
                      <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400 tabular-nums">
                        {dashboard.geminiTokensToday.totalTokens.toLocaleString()} total tokens
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">Input Tokens</div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {dashboard.geminiTokensToday.inputTokens.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">Output Tokens</div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {dashboard.geminiTokensToday.outputTokens.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                        <div className="text-slate-500 dark:text-slate-400">Next Quota Reset</div>
                        <div className="text-xs font-semibold mt-1">
                          {new Date(dashboard.nextResetIso).toLocaleString('en-IN', {
                            timeZone: dashboard.resetTimezone,
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </div>
                      </div>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {dashboard.geminiTokensToday.billingEstimateNote}
                    </p>
                  </div>

                  {/* Daily Trend */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Recent Daily Usage Trend
                    </h2>
                    {dashboard.dailyTrend.length === 0 ? (
                      <p className="text-xs text-slate-500">No daily usage records yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-2 pr-3">Day</th>
                              <th className="py-2 px-2">Activity</th>
                              <th className="py-2 px-2 text-right">OK</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 px-2 text-right">Admin</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {dashboard.dailyTrend.map((row) => (
                              <tr key={row.dayKey}>
                                <td className="py-2 pr-3 font-mono whitespace-nowrap">
                                  {row.dayKey}
                                </td>
                                <td className="py-2 px-2 w-48">
                                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                    <div
                                      className="h-full bg-indigo-600 dark:bg-indigo-500 rounded-full"
                                      style={{
                                        width: `${Math.max(
                                          row.totalRequests > 0 ? 4 : 0,
                                          Math.round((row.totalRequests / maxTrendValue) * 100)
                                        )}%`,
                                      }}
                                    />
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                                  {row.successfulRequests}
                                </td>
                                <td className="py-2 px-2 text-right tabular-nums text-amber-600 dark:text-amber-400">
                                  {row.failedRequests}
                                </td>
                                <td className="py-2 px-2 text-right tabular-nums text-slate-500">
                                  {row.adminRequests}
                                </td>
                                <td className="py-2 pl-2 text-right tabular-nums">
                                  {row.totalTokens.toLocaleString()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Monthly Summary */}
                  {dashboard.monthlySummary.length > 0 && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Monthly Usage Summary
                      </h2>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-2 pr-3">Month</th>
                              <th className="py-2 px-2 text-right">Public Total</th>
                              <th className="py-2 px-2 text-right">Successful</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 px-2 text-right">Admin</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {dashboard.monthlySummary.map((m) => (
                              <tr key={m.monthKey}>
                                <td className="py-2 pr-3 font-mono">{m.monthKey}</td>
                                <td className="py-2 px-2 text-right tabular-nums">{m.totalRequests}</td>
                                <td className="py-2 px-2 text-right tabular-nums">{m.successfulRequests}</td>
                                <td className="py-2 px-2 text-right tabular-nums">{m.failedRequests}</td>
                                <td className="py-2 px-2 text-right tabular-nums">{m.adminRequests}</td>
                                <td className="py-2 pl-2 text-right tabular-nums">{m.totalTokens.toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* VISITORS TAB */}
          {tab === 'visitors' && (
            <div className="space-y-4">
              <form onSubmit={handleVisitorSearch} className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={visitorSearch}
                    onChange={(e) => setVisitorSearch(e.target.value)}
                    placeholder="Search by anonymous visitor ID..."
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-medium"
                >
                  Search
                </button>
              </form>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-3 px-4">Visitor ID</th>
                        <th className="py-3 px-3">Type</th>
                        <th className="py-3 px-3 text-right">Today</th>
                        <th className="py-3 px-3 text-right">Failed</th>
                        <th className="py-3 px-3 text-right">Lifetime</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {visitors.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-500">
                            No visitor usage records found.
                          </td>
                        </tr>
                      ) : (
                        visitors.map((v) => (
                          <tr key={v.uid} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-3 px-4 font-mono whitespace-nowrap" title={v.uid}>
                              {v.uid.length > 22 ? `${v.uid.slice(0, 22)}…` : v.uid}
                            </td>
                            <td className="py-3 px-3 capitalize text-slate-500">
                              {v.visitorType.replace('_', ' ')}
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums font-medium">
                              {v.dailyUsed} / {v.dailyLimit}
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums text-amber-600 dark:text-amber-400">
                              {v.failedToday}
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums">
                              {v.totalLifetimeRequests}
                            </td>
                            <td className="py-3 px-3">
                              {v.blocked ? (
                                <span className="font-semibold text-red-600 dark:text-red-400">
                                  Blocked
                                </span>
                              ) : v.remainingDaily === 0 ? (
                                <span className="font-semibold text-amber-600 dark:text-amber-400">
                                  At Limit
                                </span>
                              ) : (
                                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                  Active
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                              <button
                                type="button"
                                onClick={() => void handleOpenVisitorDetail(v.uid)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="View usage history"
                              >
                                <Eye className="w-3 h-3" />
                                History
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleResetQuota(v.uid)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-300 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                                title="Reset today's quota"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Reset
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleBlock(v)}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                                  v.blocked
                                    ? 'border-emerald-300 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                                    : 'border-red-300 dark:border-red-900 text-red-600 dark:text-red-400'
                                }`}
                              >
                                <Ban className="w-3 h-3" />
                                {v.blocked ? 'Unblock' : 'Block 24h'}
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Visitor Detail Drawer */}
              {(loadingDetail || selectedVisitor) && (
                <div className="rounded-xl border border-indigo-300/70 dark:border-indigo-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Visitor Usage History
                      </h3>
                      {selectedVisitor && (
                        <p className="text-xs font-mono text-slate-500 mt-0.5 break-all">
                          {selectedVisitor.visitor.uid}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedVisitor(null)}
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {loadingDetail || !selectedVisitor ? (
                    <div className="text-xs text-slate-500">Loading history...</div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-slate-500">First Seen</div>
                          <div className="font-medium mt-0.5">
                            {new Date(selectedVisitor.visitor.firstSeenAtMs).toLocaleDateString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Last Seen</div>
                          <div className="font-medium mt-0.5">
                            {new Date(selectedVisitor.visitor.lastSeenAtMs).toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Network Hash</div>
                          <div className="font-mono mt-0.5">
                            {selectedVisitor.visitor.ipHashPrefix || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Total Tokens</div>
                          <div className="font-medium tabular-nums mt-0.5">
                            {selectedVisitor.visitor.totalTokens.toLocaleString()}
                          </div>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-2 pr-3">Day</th>
                              <th className="py-2 px-2 text-right">Successful</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {selectedVisitor.history.length === 0 ? (
                              <tr>
                                <td colSpan={4} className="py-3 text-slate-500">
                                  No daily breakdown stored yet.
                                </td>
                              </tr>
                            ) : (
                              selectedVisitor.history.map((h) => (
                                <tr key={h.dayKey}>
                                  <td className="py-2 pr-3 font-mono">{h.dayKey}</td>
                                  <td className="py-2 px-2 text-right tabular-nums">
                                    {h.successfulCount}
                                  </td>
                                  <td className="py-2 px-2 text-right tabular-nums">
                                    {h.failedCount}
                                  </td>
                                  <td className="py-2 pl-2 text-right tabular-nums">
                                    {h.totalTokens.toLocaleString()}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SETTINGS TAB */}
          {tab === 'settings' && (
            <form
              onSubmit={handleSaveSettings}
              className="max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-5"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Daily AI Usage Limit Settings
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Changes apply immediately to public visitors. Verified administrators remain unlimited.
                </p>
              </div>

              <label className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 dark:border-slate-800 p-4 cursor-pointer">
                <div>
                  <div className="text-sm font-medium">Enable Daily Limit</div>
                  <div className="text-xs text-slate-500">
                    Enforce per-visitor daily quota on public AI requests
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settingsForm.limitEnabled}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({ ...prev, limitEnabled: e.target.checked }))
                  }
                  className="w-4 h-4 accent-indigo-600"
                />
              </label>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Default Daily Requests per Visitor
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  required
                  value={settingsForm.defaultDailyLimit}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({
                      ...prev,
                      defaultDailyLimit: Number(e.target.value),
                    }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Midnight Reset Timezone
                </label>
                <select
                  value={settingsForm.resetTimezone}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({ ...prev, resetTimezone: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-[11px] text-slate-500">
                  Last updated by {settingsForm.updatedBy || 'system'}
                </span>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          )}

          {/* AUDIT LOGS TAB */}
          {tab === 'audit' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-3 px-4">Timestamp</th>
                      <th className="py-3 px-3">Action</th>
                      <th className="py-3 px-3">Actor</th>
                      <th className="py-3 px-4">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {auditLogs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-slate-500">
                          No admin audit events recorded yet.
                        </td>
                      </tr>
                    ) : (
                      auditLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-3 px-4 whitespace-nowrap text-slate-500 tabular-nums">
                            {new Date(log.createdAtMs).toLocaleString()}
                          </td>
                          <td className="py-3 px-3 font-mono font-medium text-indigo-600 dark:text-indigo-400">
                            {log.action}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">{log.actorEmail}</td>
                          <td className="py-3 px-4">{log.details}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUGGESTIONS TAB */}
          {tab === 'suggestions' && (
            <div className="space-y-3">
              {suggestions.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-8 text-center text-sm text-slate-500">
                  No submitted suggestions in queue.
                </div>
              ) : (
                suggestions.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>
                        <strong className="text-slate-700 dark:text-slate-200">{s.category}</strong> ·{' '}
                        Status: <span className="font-semibold capitalize">{s.status}</span>
                      </span>
                      <span>{new Date(s.createdAtMs).toLocaleString()}</span>
                    </div>
                    <p className="text-sm text-slate-800 dark:text-slate-100">{s.suggestion}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(['approved', 'implemented', 'rejected'] as const).map((nextStatus) => (
                        <button
                          key={nextStatus}
                          type="button"
                          onClick={() => void handleReviewSuggestion(s.id, nextStatus)}
                          className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium capitalize"
                        >
                          Mark {nextStatus}
                        </button>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
