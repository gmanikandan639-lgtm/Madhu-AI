import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { Sun, Moon, Save, ShieldCheck, RefreshCw, LogOut } from 'lucide-react';
import type { AppConfigRecord, UserProfileRecord } from '../services/firestoreService';
import {
  fetchAdminUsersList,
  saveAppConfig,
  updateUserPreferences,
} from '../services/firestoreService';
import {
  fetchAdminMetricsApi,
  updateAdminRateConfigApi,
  type UsageInfo,
} from '../services/apiClient';
import { logoutUser, resendVerificationEmail } from '../services/firebase';

interface SettingsViewProps {
  mode: 'settings' | 'admin';
  user: User | null;
  profile: UserProfileRecord | null;
  theme: 'dark' | 'light';
  onToggleTheme: (t: 'dark' | 'light') => void;
  preferredLanguage: string;
  onChangeLanguage: (lang: string) => void;
  usage: UsageInfo | null;
  appConfig: AppConfigRecord;
  onConfigUpdated: (cfg: AppConfigRecord) => void;
  onOpenAuth: () => void;
  isAdmin: boolean;
}

export const SettingsAndAdminView: React.FC<SettingsViewProps> = ({
  mode,
  user,
  profile,
  theme,
  onToggleTheme,
  preferredLanguage,
  onChangeLanguage,
  usage,
  appConfig,
  onConfigUpdated,
  onOpenAuth,
  isAdmin,
}) => {
  const [displayName, setDisplayName] = useState(profile?.displayName || user?.displayName || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // Admin state
  const [dailyFreeLimit, setDailyFreeLimit] = useState(appConfig.dailyFreeLimit);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(appConfig.maxFileSizeMb);
  const [allowImageGen, setAllowImageGen] = useState(appConfig.allowImageGen);
  const [maintenanceMode, setMaintenanceMode] = useState(appConfig.maintenanceMode);
  const [burstPerMinute, setBurstPerMinute] = useState(12);
  const [guestHourlyLimit, setGuestHourlyLimit] = useState(8);
  const [serverMetrics, setServerMetrics] = useState<{
    totalServerRequests: number;
    totalFilesProcessed: number;
    totalErrors: number;
    activeUsersToday: number;
    activeIpsToday: number;
  } | null>(null);
  const [adminUsers, setAdminUsers] = useState<UserProfileRecord[]>([]);

  useEffect(() => {
    setDisplayName(profile?.displayName || user?.displayName || '');
  }, [profile, user]);

  useEffect(() => {
    setDailyFreeLimit(appConfig.dailyFreeLimit);
    setMaxFileSizeMb(appConfig.maxFileSizeMb);
    setAllowImageGen(appConfig.allowImageGen);
    setMaintenanceMode(appConfig.maintenanceMode);
  }, [appConfig]);

  const loadAdminData = async () => {
    if (!isAdmin) return;
    try {
      const [metricsRes, usersList] = await Promise.all([
        fetchAdminMetricsApi(),
        fetchAdminUsersList(),
      ]);
      setServerMetrics(metricsRes);
      if (metricsRes.rateConfig) {
        setBurstPerMinute(metricsRes.rateConfig.burstPerMinute || 12);
        setGuestHourlyLimit(metricsRes.rateConfig.guestHourlyLimit || 8);
      }
      setAdminUsers(usersList);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    if (mode === 'admin' && isAdmin) {
      loadAdminData();
    }
  }, [mode, isAdmin]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingProfile(true);
    setMsg(null);
    try {
      await updateUserPreferences(user.uid, {
        displayName: displayName.trim() || 'Madhu User',
        preferredLanguage,
        theme,
      });
      setMsg('Profile preferences saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveAdminConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isAdmin) return;
    setMsg(null);
    try {
      const nextCfg: AppConfigRecord = {
        dailyFreeLimit: Number(dailyFreeLimit),
        maxFileSizeMb: Number(maxFileSizeMb),
        allowImageGen,
        maintenanceMode,
        updatedBy: user.email || user.uid,
      };
      await saveAppConfig(nextCfg);
      await updateAdminRateConfigApi({
        userDailyLimit: Number(dailyFreeLimit),
        guestHourlyLimit: Number(guestHourlyLimit),
        burstPerMinute: Number(burstPerMinute),
      });
      onConfigUpdated(nextCfg);
      setMsg('Admin configuration and server rate limits updated.');
      await loadAdminData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to update configuration.');
    }
  };

  if (mode === 'admin') {
    if (!isAdmin) {
      return (
        <div className="flex-1 p-8 flex items-center justify-center">
          <div className="max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 text-center space-y-2">
            <ShieldCheck className="w-8 h-8 mx-auto text-slate-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Admin Access Restricted
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sign in with an administrator account to manage usage limits and view system telemetry.
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Admin Control Center
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Manage free-tier request quotas, upload size caps, and monitor active API usage.
              </p>
            </div>
            <button
              type="button"
              onClick={loadAdminData}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          {msg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              {msg}
            </div>
          )}

          {/* Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Server AI Requests</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalServerRequests ?? 0}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Files Processed</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalFilesProcessed ?? 0}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Users Today</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.activeUsersToday ?? 0}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Registered Profiles</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {adminUsers.length}
              </div>
            </div>
          </div>

          {/* Admin Controlled Usage Configuration */}
          <form
            onSubmit={handleSaveAdminConfig}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Usage & Free-Tier Guardrails
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  User Daily Limit
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={dailyFreeLimit}
                  onChange={(e) => setDailyFreeLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Guest Daily Limit
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={guestHourlyLimit}
                  onChange={(e) => setGuestHourlyLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Burst / Minute
                </label>
                <input
                  type="number"
                  min={2}
                  max={60}
                  value={burstPerMinute}
                  onChange={(e) => setBurstPerMinute(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Max File Size (MB)
                </label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={maxFileSizeMb}
                  onChange={(e) => setMaxFileSizeMb(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-6 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowImageGen}
                  onChange={(e) => setAllowImageGen(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Allow AI Image Generation Requests
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={maintenanceMode}
                  onChange={(e) => setMaintenanceMode(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Maintenance Mode Notice
              </label>
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
            >
              <Save className="w-3.5 h-3.5" />
              Save Configuration
            </button>
          </form>

          {/* Users Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-slate-900 dark:text-white">
              Registered Users
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 font-semibold">Display Name</th>
                  <th className="py-2.5 px-4 font-semibold">Preferred Language</th>
                  <th className="py-2.5 px-4 font-semibold">Theme</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {adminUsers.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">{u.displayName}</td>
                    <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400">{u.preferredLanguage}</td>
                    <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400">{u.theme}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // User Settings View
  const used = usage?.dailyUsed ?? 0;
  const limit = usage?.dailyLimit ?? appConfig.dailyFreeLimit;
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Settings & Usage
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Manage appearance, language preferences, account session, and daily free-tier quota.
          </p>
        </div>

        {msg && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
            {msg}
          </div>
        )}

        {/* Usage Information */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Access Tier ({usage?.unlimited ? 'Signed-in Unlimited Access' : 'Guest Preview'})
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {usage?.unlimited
                ? `${used} requests today · Unlimited`
                : `${used} / ${limit} guest requests`}
            </span>
          </div>
          {!usage?.unlimited && (
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {usage?.unlimited
              ? `All signed-in users receive unlimited access across all Madhu tools. Maximum file upload size: ${appConfig.maxFileSizeMb} MB.`
              : `Sign in to unlock unlimited access across all Madhu tools. Maximum upload size: ${appConfig.maxFileSizeMb} MB.`}
          </p>
        </div>

        {/* Appearance & Language */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Appearance & Language
          </h2>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-200">Theme</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Switch between Deep Navy Dark and Crisp Light mode
              </div>
            </div>
            <div className="flex gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => onToggleTheme('dark')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  theme === 'dark'
                    ? 'bg-slate-800 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                Dark
              </button>
              <button
                type="button"
                onClick={() => onToggleTheme('light')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  theme === 'light'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                Light
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Preferred Output Language
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Default language when not specified in your prompt
              </div>
            </div>
            <select
              value={preferredLanguage}
              onChange={(e) => onChangeLanguage(e.target.value)}
              className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
            >
              <option value="Auto">Auto (Match Prompt)</option>
              <option value="English">English</option>
              <option value="Tamil">Tamil</option>
              <option value="Hindi">Hindi</option>
              <option value="Telugu">Telugu</option>
              <option value="Malayalam">Malayalam</option>
            </select>
          </div>
        </div>

        {/* Account Profile */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Account Profile</h2>
          {!user ? (
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sign in with Google or Email to sync your chat history and saved documents.
              </p>
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium whitespace-nowrap"
              >
                Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={handleSaveProfile} className="space-y-4">
              {!user.emailVerified && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
                  <span>Please verify your email address ({user.email}) to sync Firestore history.</span>
                  <button
                    type="button"
                    onClick={() => resendVerificationEmail().then(() => setMsg('Verification email resent.'))}
                    className="underline font-medium shrink-0"
                  >
                    Resend link
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Email
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={user.email || ''}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between pt-2">
                <button
                  type="submit"
                  disabled={savingProfile || !user.emailVerified}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingProfile ? 'Saving...' : 'Save Preferences'}
                </button>
                <button
                  type="button"
                  onClick={() => logoutUser()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
