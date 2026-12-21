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
  EyeOff,
  KeyRound,
  UserCog,
  UserPlus,
  Trash2,
  Mail,
} from 'lucide-react';
import {
  blockAdminVisitorApi,
  fetchAdminAccountsApi,
  fetchAdminAuditLogsApi,
  fetchAdminDashboardApi,
  fetchAdminSettingsApi,
  fetchAdminSuggestionsApi,
  fetchAdminVisitorDetailApi,
  fetchAdminVisitorsApi,
  provisionAdminAccountApi,
  resetAdminVisitorQuotaApi,
  reviewAdminSuggestionApi,
  revokeAdminAccountApi,
  syncCurrentAdminClaimsApi,
  updateAdminSettingsApi,
  verifyAdminMeApi,
  type AdminAccountRecord,
  type AdminAuditLogEntry,
  type AdminDashboardMetrics,
  type QuotaSettings,
  type SuggestionItem,
  type VisitorDailyHistoryRow,
  type VisitorUsageSummaryItem,
} from '../services/apiClient';
import {
  changeCurrentUserPassword,
  getCurrentUserProviders,
  getNonAnonymousFirebaseIdToken,
  isAnonymousUser,
  sendAdminPasswordReset,
  signInWithEmailAccount,
  signInWithGoogleAccount,
  signOutFirebase,
  subscribeToAuth,
} from '../services/firebase';
import type { User } from 'firebase/auth';

interface AdminPortalViewProps {
  onBackToApp: () => void;
  onAuthChanged?: () => void;
  onRouteChange?: (path: '/admin' | '/admin/login') => void;
}

type AdminTab = 'overview' | 'visitors' | 'accounts' | 'settings' | 'audit' | 'suggestions';

const TIMEZONE_OPTIONS = [
  'Asia/Kolkata',
  'UTC',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
];

function formatFriendlyAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('auth/invalid-credential') || raw.includes('auth/wrong-password') || raw.includes('auth/user-not-found')) {
    return 'Invalid administrator email or password.';
  }
  if (raw.includes('auth/too-many-requests')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (raw.includes('auth/network-request-failed')) {
    return 'Network error. Please check your connection and try again.';
  }
  if (raw.includes('auth/popup-closed-by-user')) {
    return 'Sign-in window was closed before completing authentication.';
  }
  if (raw.includes('auth/invalid-email')) {
    return 'Please enter a valid email address.';
  }
  if (raw.includes('auth/weak-password')) {
    return 'Please choose a stronger password (at least 8 characters).';
  }
  if (raw.includes('auth/requires-recent-login')) {
    return 'Please sign out and sign back in before changing your password.';
  }
  return raw || 'Authentication failed. Please try again.';
}

export const AdminPortalView: React.FC<AdminPortalViewProps> = ({
  onBackToApp,
  onAuthChanged,
  onRouteChange,
}) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [verifyingAdmin, setVerifyingAdmin] = useState(false);
  const [verifiedAdminEmail, setVerifiedAdminEmail] = useState<string | null>(null);
  const [verifiedAdminUid, setVerifiedAdminUid] = useState<string | null>(null);
  const [accessDeniedMsg, setAccessDeniedMsg] = useState<string | null>(null);

  // Admin Login form state (NO signup/registration)
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Forgot Password flow
  const [forgotMode, setForgotMode] = useState(false);
  const [resetEmailInput, setResetEmailInput] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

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

  // Admin Accounts & Password Change state
  const [adminAccounts, setAdminAccounts] = useState<AdminAccountRecord[]>([]);
  const [adminSdkReady, setAdminSdkReady] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [showNewAdminPassword, setShowNewAdminPassword] = useState(false);
  const [provisioningAdmin, setProvisioningAdmin] = useState(false);
  const [syncingClaims, setSyncingClaims] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [confirmNextPassword, setConfirmNextPassword] = useState('');
  const [showPwdChange, setShowPwdChange] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [pwdMessage, setPwdMessage] = useState<string | null>(null);
  const [pwdError, setPwdError] = useState<string | null>(null);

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
      setVerifiedAdminUid(null);
      setAccessDeniedMsg(null);
      onRouteChange?.('/admin/login');
      return;
    }

    setVerifyingAdmin(true);
    setAccessDeniedMsg(null);
    try {
      const token = await getNonAnonymousFirebaseIdToken(true);
      if (!token) {
        setVerifiedAdminEmail(null);
        setVerifiedAdminUid(null);
        onRouteChange?.('/admin/login');
        return;
      }
      const res = await verifyAdminMeApi(token);
      if (res.isAdmin) {
        setVerifiedAdminEmail(res.email || firebaseUser.email || 'Administrator');
        setVerifiedAdminUid(res.uid || firebaseUser.uid);
        onRouteChange?.('/admin');
      } else {
        setVerifiedAdminEmail(null);
        setVerifiedAdminUid(null);
        setAccessDeniedMsg('This account does not have administrator permissions.');
        onRouteChange?.('/admin/login');
      }
    } catch (err) {
      setVerifiedAdminEmail(null);
      setVerifiedAdminUid(null);
      setAccessDeniedMsg(
        err instanceof Error
          ? err.message
          : 'This account is not authorized to access the Madhu AI Admin Portal.'
      );
      onRouteChange?.('/admin/login');
    } finally {
      setVerifyingAdmin(false);
    }
  }, [authReady, firebaseUser, onRouteChange]);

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
      const [dash, vis, cfg, logs, sugg, accts] = await Promise.all([
        fetchAdminDashboardApi(token),
        fetchAdminVisitorsApi(token, visitorSearch),
        fetchAdminSettingsApi(token),
        fetchAdminAuditLogsApi(token),
        fetchAdminSuggestionsApi(token),
        fetchAdminAccountsApi(token).catch(() => ({
          items: [] as AdminAccountRecord[],
          adminSdkReady: false,
          firestoreReady: false,
        })),
      ]);
      setDashboard(dash);
      setVisitors(vis.items);
      setSettingsForm(cfg.settings);
      setAuditLogs(logs.items);
      setSuggestions(sugg.items);
      setAdminAccounts(accts.items);
      setAdminSdkReady(accts.adminSdkReady);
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
      setLoginError(formatFriendlyAuthError(err));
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
      setLoginError(formatFriendlyAuthError(err));
    } finally {
      setLoginBusy(false);
    }
  };

  const handleForgotPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetBusy(true);
    setResetMessage(null);
    setResetError(null);
    try {
      await sendAdminPasswordReset(resetEmailInput || emailInput);
      setResetMessage(
        'If an authorized account exists for this email address, a password reset link has been sent.'
      );
    } catch (err) {
      setResetError(formatFriendlyAuthError(err));
    } finally {
      setResetBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setVerifiedAdminEmail(null);
    setVerifiedAdminUid(null);
    setDashboard(null);
    setVisitors([]);
    setSelectedVisitor(null);
    setAuditLogs([]);
    setAdminAccounts([]);
    await signOutFirebase();
    onRouteChange?.('/admin/login');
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

  const handleProvisionAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setProvisioningAdmin(true);
    setActionError(null);
    setStatusNotice(null);
    try {
      const res = await provisionAdminAccountApi(token, {
        email: newAdminEmail.trim(),
        displayName: newAdminName.trim() || undefined,
        password: newAdminPassword || undefined,
      });
      setNewAdminEmail('');
      setNewAdminName('');
      setNewAdminPassword('');
      setStatusNotice(
        res.createdNewUser
          ? `Administrator account created and authorized for ${res.email}.`
          : `Administrator role assigned to ${res.email}.`
      );
      await loadAllAdminData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to authorize administrator account.');
    } finally {
      setProvisioningAdmin(false);
    }
  };

  const handleSyncMyClaims = async () => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setSyncingClaims(true);
    setActionError(null);
    setStatusNotice(null);
    try {
      const res = await syncCurrentAdminClaimsApi(token);
      await getNonAnonymousFirebaseIdToken(true);
      setStatusNotice(
        `Admin role synchronized (Custom claims: ${res.syncedClaims ? 'Active' : 'Pending'}, Firestore marker: ${res.syncedDoc ? 'Active' : 'Pending'}).`
      );
      await loadAllAdminData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to synchronize admin claims.');
    } finally {
      setSyncingClaims(false);
    }
  };

  const handleRevokeAdmin = async (account: AdminAccountRecord) => {
    const token = await getNonAnonymousFirebaseIdToken();
    if (!token) return;
    setActionError(null);
    setStatusNotice(null);
    try {
      await revokeAdminAccountApi(token, account.uid);
      setStatusNotice(`Revoked administrator access for ${account.email || account.uid}.`);
      await loadAllAdminData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to revoke administrator role.');
    }
  };

  const handleChangeMyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdMessage(null);
    setPwdError(null);
    if (nextPassword !== confirmNextPassword) {
      setPwdError('New password and confirmation do not match.');
      return;
    }
    setChangingPassword(true);
    try {
      await changeCurrentUserPassword(currentPassword, nextPassword);
      setCurrentPassword('');
      setNextPassword('');
      setConfirmNextPassword('');
      setPwdMessage('Your administrator password has been updated securely.');
    } catch (err) {
      setPwdError(formatFriendlyAuthError(err));
    } finally {
      setChangingPassword(false);
    }
  };

  // Loading state while verifying session
  if (!authReady || verifyingAdmin) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center madhu-cyber-canvas px-4">
        <div className="flex items-center gap-3 text-sm text-neutral-600 dark:text-neutral-300">
          <RefreshCw className="w-4 h-4 animate-spin text-red-500" />
          <span>Verifying administrator session...</span>
        </div>
      </div>
    );
  }

  // Dedicated /admin/login Page
  if (!verifiedAdminEmail) {
    const signedInNonAdmin = Boolean(firebaseUser && !isAnonymousUser(firebaseUser));
    return (
      <div className="min-h-screen w-full madhu-cyber-canvas text-neutral-900 dark:text-neutral-100 flex flex-col">
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-neutral-200 dark:border-white/10 madhu-glass flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4 text-red-500" />
            Back to Madhu AI
          </button>
          <span className="inline-flex items-center gap-2 text-xs font-medium text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(34,197,94,0.8)]" />
            Secure Admin Gateway
          </span>
        </header>

        <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-md space-y-5">
            <div className="rounded-2xl border border-neutral-200 dark:border-white/12 madhu-glass madhu-accent-top p-6 sm:p-8 shadow-2xl shadow-black/40 space-y-6 overflow-hidden">
              <div className="space-y-2.5 text-center">
                <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-red-600/20 to-emerald-500/20 border border-red-500/35 text-red-500 dark:text-red-400 mx-auto flex items-center justify-center madhu-glow-red">
                  <Shield className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h1 className="text-xl font-bold tracking-tight text-neutral-900 dark:text-white font-display">
                    Madhu AI Admin Portal
                  </h1>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                    Authorized administrators only. Public visitors can access Madhu AI without signing in.
                  </p>
                </div>
              </div>

              {signedInNonAdmin && accessDeniedMsg ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-red-300 dark:border-red-500/40 bg-red-50 dark:bg-red-950/35 p-4 text-xs text-red-800 dark:text-red-200 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-red-500" />
                      Access Denied
                    </div>
                    <p>{accessDeniedMsg}</p>
                    <p className="opacity-80 pt-1 font-mono text-[11px]">
                      Account: {firebaseUser?.email}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAdminLogout()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-neutral-300 dark:border-white/15 hover:bg-neutral-100 dark:hover:bg-white/5 text-sm font-medium text-neutral-900 dark:text-neutral-100 transition-colors"
                  >
                    <LogOut className="w-4 h-4 text-red-500" />
                    Sign Out &amp; Switch Account
                  </button>
                </div>
              ) : forgotMode ? (
                <form onSubmit={handleForgotPasswordSubmit} className="space-y-4">
                  <div className="space-y-1">
                    <h2 className="text-sm font-semibold text-neutral-900 dark:text-white flex items-center gap-1.5">
                      <Mail className="w-4 h-4 text-emerald-500" />
                      Reset Administrator Password
                    </h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Enter your authorized admin email address to receive a password reset link.
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="admin-reset-email"
                      className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                    >
                      Admin Email Address
                    </label>
                    <input
                      id="admin-reset-email"
                      type="email"
                      required
                      value={resetEmailInput}
                      onChange={(e) => setResetEmailInput(e.target.value)}
                      placeholder="admin@domain.com"
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/70"
                    />
                  </div>
                  {resetMessage && (
                    <div className="rounded-lg border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/35 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-500" />
                      <span>{resetMessage}</span>
                    </div>
                  )}
                  {resetError && (
                    <p className="text-xs text-red-600 dark:text-red-400">{resetError}</p>
                  )}
                  <div className="space-y-2.5">
                    <button
                      type="submit"
                      disabled={resetBusy}
                      className="w-full px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
                    >
                      {resetBusy ? 'Sending reset link...' : 'Send Password Reset Link'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotMode(false);
                        setResetError(null);
                        setResetMessage(null);
                      }}
                      className="w-full text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white py-1"
                    >
                      Back to Admin Login
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-5">
                  <form onSubmit={handleEmailAdminLogin} className="space-y-3.5">
                    <div>
                      <label
                        htmlFor="admin-email-input"
                        className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                      >
                        Email Address
                      </label>
                      <input
                        id="admin-email-input"
                        type="email"
                        required
                        autoComplete="username"
                        value={emailInput}
                        onChange={(e) => setEmailInput(e.target.value)}
                        placeholder="admin@domain.com"
                        className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-red-500/70"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="admin-password-input"
                          className="block text-xs font-medium text-neutral-700 dark:text-neutral-300"
                        >
                          Password
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setForgotMode(true);
                            setResetEmailInput(emailInput);
                            setLoginError(null);
                          }}
                          className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                        >
                          Forgot Password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          id="admin-password-input"
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete="current-password"
                          value={passwordInput}
                          onChange={(e) => setPasswordInput(e.target.value)}
                          placeholder="Enter administrator password"
                          className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-red-500/70"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {loginError && (
                      <div className="rounded-lg border border-red-300 dark:border-red-500/40 bg-red-50 dark:bg-red-950/35 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                        {loginError}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={loginBusy}
                      className="w-full px-4 py-2.5 rounded-lg madhu-btn-login disabled:opacity-50 text-sm font-bold tracking-wider uppercase shadow-lg shadow-red-950/30"
                    >
                      {loginBusy ? 'Authenticating...' : 'ADMIN LOGIN'}
                    </button>
                  </form>

                  <div className="relative">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-neutral-200 dark:border-white/10" />
                    </div>
                    <div className="relative flex justify-center text-[11px] uppercase tracking-widest">
                      <span className="bg-white dark:bg-[#0B0D10] px-2.5 text-neutral-400">
                        or
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={loginBusy}
                    onClick={() => void handleGoogleAdminLogin()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-neutral-300 dark:border-white/15 bg-neutral-50 dark:bg-white/[0.03] hover:bg-neutral-100 dark:hover:bg-white/[0.07] disabled:opacity-50 text-neutral-800 dark:text-neutral-100 text-sm font-medium transition-colors"
                  >
                    <LogIn className="w-4 h-4 text-emerald-500" />
                    Continue with Google (Admin)
                  </button>
                </div>
              )}
            </div>

            <p className="text-center text-xs sm:text-sm font-medium tracking-wide text-neutral-600 dark:text-neutral-300 font-display">
              Created by <span className="text-red-600 dark:text-red-400 font-semibold">Manikandan Ganesan</span>
            </p>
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
  const currentProviders = getCurrentUserProviders();
  const hasPasswordLogin = currentProviders.includes('password');

  return (
    <div className="min-h-screen w-full madhu-cyber-canvas text-neutral-900 dark:text-neutral-100 flex flex-col">
      {/* Header */}
      <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-neutral-200 dark:border-white/10 madhu-glass flex items-center justify-between gap-3 sticky top-0 z-20">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white whitespace-nowrap transition-colors"
          >
            <ArrowLeft className="w-4 h-4 text-red-500" />
            <span className="hidden sm:inline">Back to Chat</span>
          </button>
          <span className="text-neutral-300 dark:text-white/15">/</span>
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-emerald-500 shrink-0" />
            <span className="text-sm font-bold tracking-tight truncate font-display">Admin Portal</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span className="hidden md:inline-flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 truncate max-w-[260px]">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <span className="truncate">{verifiedAdminEmail}</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">· Unlimited</span>
          </span>
          <button
            type="button"
            disabled={loadingData}
            onClick={() => void loadAllAdminData()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/15 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-500 ${loadingData ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-red-300/80 dark:border-red-500/40 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/35 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="px-4 sm:px-6 border-b border-neutral-200 dark:border-white/10 bg-white/80 dark:bg-[#090B0E]/90 overflow-x-auto">
        <nav className="flex items-center gap-1 max-w-6xl mx-auto">
          {(
            [
              { id: 'overview', label: 'Overview', icon: <Activity className="w-3.5 h-3.5" /> },
              { id: 'visitors', label: 'Visitors', icon: <Users className="w-3.5 h-3.5" /> },
              { id: 'accounts', label: 'Admin Accounts', icon: <UserCog className="w-3.5 h-3.5" /> },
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
              className={`inline-flex items-center gap-1.5 px-3.5 py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                tab === t.id
                  ? 'border-red-500 text-red-600 dark:text-red-400'
                  : 'border-transparent text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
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
            <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/35 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
                {statusNotice}
              </span>
              <button type="button" onClick={() => setStatusNotice(null)} aria-label="Dismiss notice">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionError && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-50 dark:bg-red-950/35 px-4 py-2.5 text-xs text-red-800 dark:text-red-200">
              <span>{actionError}</span>
              <button type="button" onClick={() => setActionError(null)} aria-label="Dismiss error">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* OVERVIEW TAB */}
          {tab === 'overview' && (
            <div className="space-y-6">
              {!dashboard ? (
                <div className="text-sm text-neutral-500 dark:text-neutral-400">
                  Loading usage analytics...
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <span>
                      Active day:{' '}
                      <strong className="text-neutral-800 dark:text-neutral-100 font-mono">
                        {dashboard.dayKey}
                      </strong>{' '}
                      · Timezone: {dashboard.resetTimezone} · Limit:{' '}
                      {dashboard.settings.limitEnabled
                        ? `${dashboard.settings.defaultDailyLimit}/day`
                        : 'Disabled'}
                    </span>
                    <span className="font-mono">Storage: {dashboard.persistedIn}</span>
                  </div>

                  {/* KPI Grid */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                    {[
                      { label: 'Total Public Visitors', value: dashboard.totalPublicVisitors, tone: 'neutral' },
                      { label: 'Total Requests Today', value: dashboard.totalRequestsToday, tone: 'neutral' },
                      { label: 'Successful Today', value: dashboard.successfulRequestsToday, tone: 'green' },
                      { label: 'Failed Today (No Charge)', value: dashboard.failedRequestsToday, tone: 'red' },
                      { label: 'Active Visitors Today', value: dashboard.activeVisitorsToday, tone: 'green' },
                      { label: 'Visitors at Daily Limit', value: dashboard.visitorsAtLimitToday, tone: 'red' },
                      { label: 'Avg Requests / Visitor', value: dashboard.averageRequestsPerVisitor, tone: 'neutral' },
                      { label: 'Admin Requests (Separate)', value: dashboard.adminRequestsToday, tone: 'neutral' },
                    ].map((card) => (
                      <div
                        key={card.label}
                        className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-4 space-y-1.5 hover:border-red-500/35 transition-colors"
                      >
                        <div className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                          {card.label}
                        </div>
                        <div
                          className={`text-2xl font-bold tabular-nums font-display ${
                            card.tone === 'green'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : card.tone === 'red'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-neutral-900 dark:text-white'
                          }`}
                        >
                          {card.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Gemini Token Usage */}
                  <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass madhu-accent-top p-5 space-y-3 overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-neutral-900 dark:text-white font-display">
                        Gemini Token Usage Today
                      </h2>
                      <span className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                        {dashboard.geminiTokensToday.totalTokens.toLocaleString()} total tokens
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-lg bg-neutral-50 dark:bg-[#08090C] p-3.5 border border-neutral-200 dark:border-white/8">
                        <div className="text-neutral-500 dark:text-neutral-400">Input Tokens</div>
                        <div className="text-base font-bold tabular-nums mt-0.5 text-neutral-900 dark:text-white">
                          {dashboard.geminiTokensToday.inputTokens.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-lg bg-neutral-50 dark:bg-[#08090C] p-3.5 border border-neutral-200 dark:border-white/8">
                        <div className="text-neutral-500 dark:text-neutral-400">Output Tokens</div>
                        <div className="text-base font-bold tabular-nums mt-0.5 text-neutral-900 dark:text-white">
                          {dashboard.geminiTokensToday.outputTokens.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-lg bg-neutral-50 dark:bg-[#08090C] p-3.5 border border-neutral-200 dark:border-white/8">
                        <div className="text-neutral-500 dark:text-neutral-400">Next Quota Reset</div>
                        <div className="text-xs font-semibold mt-1 text-neutral-900 dark:text-neutral-100">
                          {new Date(dashboard.nextResetIso).toLocaleString('en-IN', {
                            timeZone: dashboard.resetTimezone,
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </div>
                      </div>
                    </div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {dashboard.geminiTokensToday.billingEstimateNote}
                    </p>
                  </div>

                  {/* Daily Trend */}
                  <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-5 space-y-4">
                    <h2 className="text-sm font-semibold text-neutral-900 dark:text-white font-display">
                      Recent Daily Usage Trend
                    </h2>
                    {dashboard.dailyTrend.length === 0 ? (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        No daily usage records yet.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-white/10">
                            <tr>
                              <th className="py-2 pr-3">Day</th>
                              <th className="py-2 px-2">Activity (Green OK / Red Failed)</th>
                              <th className="py-2 px-2 text-right">OK</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 px-2 text-right">Admin</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                            {dashboard.dailyTrend.map((row) => {
                              const okPct = Math.round((row.successfulRequests / maxTrendValue) * 100);
                              const failPct = Math.round((row.failedRequests / maxTrendValue) * 100);
                              return (
                                <tr key={row.dayKey}>
                                  <td className="py-2.5 pr-3 font-mono whitespace-nowrap">
                                    {row.dayKey}
                                  </td>
                                  <td className="py-2.5 px-2 w-52">
                                    <div className="h-2 rounded-full bg-neutral-200 dark:bg-white/10 overflow-hidden flex">
                                      <div
                                        className="h-full bg-emerald-500"
                                        style={{
                                          width: `${row.successfulRequests > 0 ? Math.max(4, okPct) : 0}%`,
                                        }}
                                      />
                                      <div
                                        className="h-full bg-red-500"
                                        style={{
                                          width: `${row.failedRequests > 0 ? Math.max(3, failPct) : 0}%`,
                                        }}
                                      />
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                                    {row.successfulRequests}
                                  </td>
                                  <td className="py-2.5 px-2 text-right tabular-nums text-red-600 dark:text-red-400 font-medium">
                                    {row.failedRequests}
                                  </td>
                                  <td className="py-2.5 px-2 text-right tabular-nums text-neutral-500">
                                    {row.adminRequests}
                                  </td>
                                  <td className="py-2.5 pl-2 text-right tabular-nums">
                                    {row.totalTokens.toLocaleString()}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Monthly Summary */}
                  {dashboard.monthlySummary.length > 0 && (
                    <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-5 space-y-3">
                      <h2 className="text-sm font-semibold text-neutral-900 dark:text-white font-display">
                        Monthly Usage Summary
                      </h2>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-white/10">
                            <tr>
                              <th className="py-2 pr-3">Month</th>
                              <th className="py-2 px-2 text-right">Public Total</th>
                              <th className="py-2 px-2 text-right">Successful</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 px-2 text-right">Admin</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                            {dashboard.monthlySummary.map((m) => (
                              <tr key={m.monthKey}>
                                <td className="py-2.5 pr-3 font-mono">{m.monthKey}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums">{m.totalRequests}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">{m.successfulRequests}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-red-600 dark:text-red-400">{m.failedRequests}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums">{m.adminRequests}</td>
                                <td className="py-2.5 pl-2 text-right tabular-nums">{m.totalTokens.toLocaleString()}</td>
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
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={visitorSearch}
                    onChange={(e) => setVisitorSearch(e.target.value)}
                    placeholder="Search by anonymous visitor ID..."
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#0B0D10] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg madhu-btn-primary text-xs sm:text-sm font-semibold whitespace-nowrap"
                >
                  Search
                </button>
              </form>

              <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-neutral-100/80 dark:bg-white/[0.03] text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-white/10">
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
                    <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                      {visitors.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-neutral-500 dark:text-neutral-400">
                            No visitor usage records found.
                          </td>
                        </tr>
                      ) : (
                        visitors.map((v) => (
                          <tr key={v.uid} className="hover:bg-neutral-50/70 dark:hover:bg-white/[0.03] transition-colors">
                            <td className="py-3 px-4 font-mono whitespace-nowrap" title={v.uid}>
                              {v.uid.length > 22 ? `${v.uid.slice(0, 22)}…` : v.uid}
                            </td>
                            <td className="py-3 px-3 capitalize text-neutral-500 dark:text-neutral-400">
                              {v.visitorType.replace('_', ' ')}
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums font-medium">
                              {v.dailyUsed} / {v.dailyLimit}
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums text-red-600 dark:text-red-400">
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
                                <span className="font-semibold text-red-500 dark:text-red-300">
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
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-neutral-300 dark:border-white/15 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors"
                              >
                                <Eye className="w-3 h-3" />
                                History
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleResetQuota(v.uid)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/35 transition-colors"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Reset
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleBlock(v)}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded border transition-colors ${
                                  v.blocked
                                    ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                                    : 'border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/35'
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

              {(loadingDetail || selectedVisitor) && (
                <div className="rounded-xl border border-red-500/35 madhu-glass p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-neutral-900 dark:text-white">
                        Visitor Usage History
                      </h3>
                      {selectedVisitor && (
                        <p className="text-xs font-mono text-neutral-500 dark:text-neutral-400 mt-0.5 break-all">
                          {selectedVisitor.visitor.uid}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedVisitor(null)}
                      className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-white/10"
                      aria-label="Close history"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {loadingDetail || !selectedVisitor ? (
                    <div className="text-xs text-neutral-500">Loading history...</div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-neutral-500">First Seen</div>
                          <div className="font-medium mt-0.5">
                            {new Date(selectedVisitor.visitor.firstSeenAtMs).toLocaleDateString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-neutral-500">Last Seen</div>
                          <div className="font-medium mt-0.5">
                            {new Date(selectedVisitor.visitor.lastSeenAtMs).toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-neutral-500">Network Hash</div>
                          <div className="font-mono mt-0.5">
                            {selectedVisitor.visitor.ipHashPrefix || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-neutral-500">Total Tokens</div>
                          <div className="font-medium tabular-nums mt-0.5">
                            {selectedVisitor.visitor.totalTokens.toLocaleString()}
                          </div>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="text-neutral-500 border-b border-neutral-200 dark:border-white/10">
                            <tr>
                              <th className="py-2 pr-3">Day</th>
                              <th className="py-2 px-2 text-right">Successful</th>
                              <th className="py-2 px-2 text-right">Failed</th>
                              <th className="py-2 pl-2 text-right">Tokens</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                            {selectedVisitor.history.length === 0 ? (
                              <tr>
                                <td colSpan={4} className="py-3 text-neutral-500">
                                  No daily breakdown stored yet.
                                </td>
                              </tr>
                            ) : (
                              selectedVisitor.history.map((h) => (
                                <tr key={h.dayKey}>
                                  <td className="py-2 pr-3 font-mono">{h.dayKey}</td>
                                  <td className="py-2 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                                    {h.successfulCount}
                                  </td>
                                  <td className="py-2 px-2 text-right tabular-nums text-red-600 dark:text-red-400">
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

          {/* ADMIN ACCOUNTS & PASSWORD SECURITY TAB */}
          {tab === 'accounts' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass madhu-accent-top p-5 space-y-4 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-neutral-900 dark:text-white font-display flex items-center gap-2">
                      <UserCog className="w-4 h-4 text-emerald-500" />
                      Authorized Administrator Accounts
                    </h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      Roles are enforced server-side via Firebase Admin custom claims and the protected Firestore admins collection.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={syncingClaims}
                    onClick={() => void handleSyncMyClaims()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/45 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/35 text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    <Shield className={`w-3.5 h-3.5 ${syncingClaims ? 'animate-pulse' : ''}`} />
                    {syncingClaims ? 'Syncing...' : 'Sync My Admin Claims'}
                  </button>
                </div>

                {!adminSdkReady && (
                  <div className="rounded-lg border border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                    Firebase Admin Auth SDK is not fully configured on this runtime. Account creation and claim updates require FIREBASE_SERVICE_ACCOUNT_JSON on the server.
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-white/10">
                      <tr>
                        <th className="py-2.5 pr-3">Administrator</th>
                        <th className="py-2.5 px-3">Role / Claims</th>
                        <th className="py-2.5 px-3">Email Verified</th>
                        <th className="py-2.5 px-3">Providers</th>
                        <th className="py-2.5 pl-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                      {adminAccounts.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-neutral-500 dark:text-neutral-400">
                            No administrator records loaded yet. Click &ldquo;Sync My Admin Claims&rdquo; to register your verified account record.
                          </td>
                        </tr>
                      ) : (
                        adminAccounts.map((acc) => {
                          const isSelf = acc.uid === verifiedAdminUid;
                          return (
                            <tr key={acc.uid}>
                              <td className="py-3 pr-3">
                                <div className="font-semibold text-neutral-900 dark:text-white">
                                  {acc.displayName || 'Administrator'}
                                  {isSelf && (
                                    <span className="ml-2 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                      (You)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-neutral-500 dark:text-neutral-400 font-mono">
                                  {acc.email}
                                </div>
                              </td>
                              <td className="py-3 px-3">
                                <div className="font-medium text-neutral-800 dark:text-neutral-200 capitalize">
                                  {acc.role.replace('_', ' ')}
                                </div>
                                <div
                                  className={`text-[11px] ${
                                    acc.hasAdminClaim
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-red-500 dark:text-red-400'
                                  }`}
                                >
                                  {acc.hasAdminClaim ? 'Custom claim active' : 'Claim sync pending'}
                                </div>
                              </td>
                              <td className="py-3 px-3">
                                <span
                                  className={
                                    acc.emailVerified
                                      ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                      : 'text-red-500 dark:text-red-400 font-medium'
                                  }
                                >
                                  {acc.emailVerified ? 'Verified' : 'Unverified'}
                                </span>
                              </td>
                              <td className="py-3 px-3 font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                                {acc.providers.length > 0 ? acc.providers.join(', ') : '—'}
                              </td>
                              <td className="py-3 pl-3 text-right whitespace-nowrap">
                                {!isSelf ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleRevokeAdmin(acc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/35 transition-colors"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    Revoke
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-neutral-400">Protected</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Add / Authorize Additional Admin */}
                <form
                  onSubmit={handleProvisionAdmin}
                  className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-5 space-y-4"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-white font-display flex items-center gap-2">
                      <UserPlus className="w-4 h-4 text-red-500" />
                      Authorize Additional Administrator
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      Creates a new Firebase Auth account (when an initial password is provided) or assigns admin custom claims to an existing user. Passwords are never stored or logged.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Admin Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={newAdminEmail}
                      onChange={(e) => setNewAdminEmail(e.target.value)}
                      placeholder="owner@domain.com"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Display Name
                    </label>
                    <input
                      type="text"
                      value={newAdminName}
                      onChange={(e) => setNewAdminName(e.target.value)}
                      placeholder="Full Name"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Initial Password (required only for brand-new accounts)
                    </label>
                    <div className="relative">
                      <input
                        type={showNewAdminPassword ? 'text' : 'password'}
                        minLength={8}
                        autoComplete="new-password"
                        value={newAdminPassword}
                        onChange={(e) => setNewAdminPassword(e.target.value)}
                        placeholder="Leave blank if account already exists"
                        className="w-full pl-3 pr-10 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewAdminPassword((v) => !v)}
                        aria-label={showNewAdminPassword ? 'Hide initial password' : 'Show initial password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                      >
                        {showNewAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={provisioningAdmin || !newAdminEmail.trim()}
                    className="w-full px-4 py-2.5 rounded-lg madhu-btn-primary disabled:opacity-50 text-xs sm:text-sm font-semibold"
                  >
                    {provisioningAdmin ? 'Authorizing...' : 'Create / Authorize Administrator'}
                  </button>
                </form>

                {/* Change Own Password */}
                <form
                  onSubmit={handleChangeMyPassword}
                  className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-5 space-y-4"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-white font-display flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-emerald-500" />
                      Change My Password
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      {hasPasswordLogin
                        ? 'Re-authenticate with your current password to set a new administrator password.'
                        : 'You are currently signed in via Google. Use Forgot Password on /admin/login if you also want an email password.'}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Current Password
                    </label>
                    <input
                      type={showPwdChange ? 'text' : 'password'}
                      required
                      disabled={!hasPasswordLogin}
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      New Password (min 8 characters)
                    </label>
                    <input
                      type={showPwdChange ? 'text' : 'password'}
                      required
                      minLength={8}
                      disabled={!hasPasswordLogin}
                      autoComplete="new-password"
                      value={nextPassword}
                      onChange={(e) => setNextPassword(e.target.value)}
                      placeholder="New password"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/70"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Confirm New Password
                    </label>
                    <input
                      type={showPwdChange ? 'text' : 'password'}
                      required
                      minLength={8}
                      disabled={!hasPasswordLogin}
                      autoComplete="new-password"
                      value={confirmNextPassword}
                      onChange={(e) => setConfirmNextPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/70"
                    />
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showPwdChange}
                      onChange={(e) => setShowPwdChange(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    Show passwords
                  </label>

                  {pwdMessage && (
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{pwdMessage}</span>
                    </div>
                  )}
                  {pwdError && (
                    <div className="text-xs text-red-600 dark:text-red-400">{pwdError}</div>
                  )}

                  <button
                    type="submit"
                    disabled={changingPassword || !hasPasswordLogin}
                    className="w-full px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors"
                  >
                    {changingPassword ? 'Updating...' : 'Update Password'}
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* SETTINGS TAB */}
          {tab === 'settings' && (
            <form
              onSubmit={handleSaveSettings}
              className="max-w-xl rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass madhu-accent-top p-6 space-y-5 overflow-hidden"
            >
              <div>
                <h2 className="text-base font-semibold text-neutral-900 dark:text-white font-display">
                  Daily AI Usage Limit Settings
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                  Changes apply immediately to public visitors. Verified administrators remain unlimited.
                </p>
              </div>

              <label className="flex items-center justify-between gap-4 rounded-lg border border-neutral-200 dark:border-white/10 p-4 cursor-pointer">
                <div>
                  <div className="text-sm font-medium">Enable Daily Limit</div>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    Enforce per-visitor daily quota on public AI requests
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settingsForm.limitEnabled}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({ ...prev, limitEnabled: e.target.checked }))
                  }
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>

              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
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
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Midnight Reset Timezone
                </label>
                <select
                  value={settingsForm.resetTimezone}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({ ...prev, resetTimezone: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-white/15 bg-white dark:bg-[#08090C] focus:outline-none focus:ring-2 focus:ring-red-500/70"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Last updated by {settingsForm.updatedBy || 'system'}
                </span>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 rounded-lg madhu-btn-primary disabled:opacity-50 text-xs sm:text-sm font-semibold"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          )}

          {/* AUDIT LOGS TAB */}
          {tab === 'audit' && (
            <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-neutral-100/80 dark:bg-white/[0.03] text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-white/10">
                    <tr>
                      <th className="py-3 px-4">Timestamp</th>
                      <th className="py-3 px-3">Action</th>
                      <th className="py-3 px-3">Actor</th>
                      <th className="py-3 px-4">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200/70 dark:divide-white/8">
                    {auditLogs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-neutral-500 dark:text-neutral-400">
                          No admin audit events recorded yet.
                        </td>
                      </tr>
                    ) : (
                      auditLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-3 px-4 whitespace-nowrap text-neutral-500 dark:text-neutral-400 tabular-nums">
                            {new Date(log.createdAtMs).toLocaleString()}
                          </td>
                          <td className="py-3 px-3 font-mono font-medium text-emerald-600 dark:text-emerald-400">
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
                <div className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-8 text-center text-sm text-neutral-500 dark:text-neutral-400">
                  No submitted suggestions in queue.
                </div>
              ) : (
                suggestions.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-xl border border-neutral-200 dark:border-white/10 madhu-glass p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                      <span>
                        <strong className="text-neutral-800 dark:text-neutral-100">{s.category}</strong> ·{' '}
                        Status: <span className="font-semibold capitalize">{s.status}</span>
                      </span>
                      <span className="tabular-nums">{new Date(s.createdAtMs).toLocaleString()}</span>
                    </div>
                    <p className="text-sm text-neutral-800 dark:text-neutral-100">{s.suggestion}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(['approved', 'implemented', 'rejected'] as const).map((nextStatus) => (
                        <button
                          key={nextStatus}
                          type="button"
                          onClick={() => void handleReviewSuggestion(s.id, nextStatus)}
                          className={`px-3 py-1 rounded-lg border text-xs font-medium capitalize transition-colors ${
                            nextStatus === 'approved'
                              ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/35'
                              : nextStatus === 'rejected'
                                ? 'border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/35'
                                : 'border-neutral-300 dark:border-white/15 hover:bg-neutral-100 dark:hover:bg-white/5'
                          }`}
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
