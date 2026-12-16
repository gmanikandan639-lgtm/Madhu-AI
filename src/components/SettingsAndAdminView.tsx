import React, { useEffect, useState } from 'react';
import {
  Sun,
  Moon,
  Save,
  RefreshCw,
  LogOut,
  CheckCircle2,
  AlertCircle,
  Database,
} from 'lucide-react';
import type { AppConfigRecord } from '../services/workspaceStore';
import {
  fetchAdminMetricsApi,
  updateAdminRateConfigApi,
  type UsageInfo,
} from '../services/apiClient';

interface SettingsViewProps {
  mode: 'settings' | 'admin';
  theme: 'dark' | 'light';
  onToggleTheme: (t: 'dark' | 'light') => void;
  preferredLanguage: string;
  onChangeLanguage: (lang: string) => void;
  usage: UsageInfo | null;
  appConfig: AppConfigRecord;
  onConfigUpdated: (cfg: AppConfigRecord) => void;
  onLogout: () => void;
}

export const SettingsAndAdminView: React.FC<SettingsViewProps> = ({
  mode,
  theme,
  onToggleTheme,
  preferredLanguage,
  onChangeLanguage,
  usage,
  appConfig,
  onConfigUpdated,
  onLogout,
}) => {
  const [msg, setMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [dailyFreeLimit, setDailyFreeLimit] = useState(appConfig.dailyFreeLimit);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(appConfig.maxFileSizeMb);
  const [allowImageGen, setAllowImageGen] = useState(appConfig.allowImageGen);
  const [maintenanceMode, setMaintenanceMode] = useState(appConfig.maintenanceMode);
  const [burstPerMinute, setBurstPerMinute] = useState(30);
  const [savingConfig, setSavingConfig] = useState(false);

  const [serverMetrics, setServerMetrics] = useState<{
    totalServerRequests: number;
    totalFilesProcessed: number;
    totalErrors: number;
    adminSdkConfigured: boolean;
    firebaseProjectId: string;
    firebaseDatabaseId: string;
  } | null>(null);
  const [loadingAdmin, setLoadingAdmin] = useState(false);

  useEffect(() => {
    setDailyFreeLimit(appConfig.dailyFreeLimit);
    setMaxFileSizeMb(appConfig.maxFileSizeMb);
    setAllowImageGen(appConfig.allowImageGen);
    setMaintenanceMode(appConfig.maintenanceMode);
  }, [appConfig]);

  useEffect(() => {
    setMsg(null);
    setErrorMsg(null);
  }, [mode]);

  const loadAdminData = async () => {
    setLoadingAdmin(true);
    setErrorMsg(null);
    try {
      const metricsRes = await fetchAdminMetricsApi();
      setServerMetrics(metricsRes);
      if (metricsRes.rateConfig) {
        setBurstPerMinute(metricsRes.rateConfig.burstPerMinute || 30);
      }
      if (metricsRes.settings) {
        setDailyFreeLimit(metricsRes.settings.dailyFreeLimit);
        setMaxFileSizeMb(metricsRes.settings.maxFileSizeMb);
        setAllowImageGen(metricsRes.settings.allowImageGen);
        setMaintenanceMode(metricsRes.settings.maintenanceMode);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load admin metrics.');
    } finally {
      setLoadingAdmin(false);
    }
  };

  useEffect(() => {
    if (mode === 'admin') {
      void loadAdminData();
    }
  }, [mode]);

  const handleSaveAdminConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErrorMsg(null);
    setSavingConfig(true);
    try {
      const res = await updateAdminRateConfigApi({
        userDailyLimit: Number(dailyFreeLimit),
        guestHourlyLimit: 0,
        burstPerMinute: Number(burstPerMinute),
        maxFileSizeMb: Number(maxFileSizeMb),
        allowImageGen,
        maintenanceMode,
      });
      onConfigUpdated({
        dailyFreeLimit: res.settings.dailyFreeLimit,
        maxFileSizeMb: res.settings.maxFileSizeMb,
        allowImageGen: res.settings.allowImageGen,
        maintenanceMode: res.settings.maintenanceMode,
        updatedBy: res.settings.updatedBy,
      });
      setMsg('Application settings and policies updated.');
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  if (mode === 'admin') {
    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Admin Console
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Monitor workspace usage metrics, storage health, and Madhu AI configuration policies.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAdminData()}
              disabled={loadingAdmin}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAdmin ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {msg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{msg}</span>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Access Mode</div>
              <div className="text-lg font-bold text-indigo-600 dark:text-indigo-400 mt-1">
                Admin Only
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Total AI Requests</div>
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
              <div className="text-xs text-slate-500 dark:text-slate-400">Server Errors</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalErrors ?? 0}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 flex items-start gap-3">
            <Database className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                Workspace Persistence ({serverMetrics?.firebaseProjectId || 'madhu-ai-23221'})
              </div>
              <p>
                {serverMetrics?.adminSdkConfigured
                  ? `Firebase Admin SDK connected to database "${serverMetrics.firebaseDatabaseId}". Settings, chats, and documents sync to Firestore on the server.`
                  : 'Running with local browser workspace cache. Add a valid FIREBASE_SERVICE_ACCOUNT_JSON secret to enable cloud Firestore Admin SDK sync.'}
              </p>
            </div>
          </div>

          <form
            onSubmit={handleSaveAdminConfig}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Application Settings &amp; Limits
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Daily Request Cap
                </label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={dailyFreeLimit}
                  onChange={(e) => setDailyFreeLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Burst Guard / Minute
                </label>
                <input
                  type="number"
                  min={2}
                  max={120}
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
                Allow AI Image Generation
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={maintenanceMode}
                  onChange={(e) => setMaintenanceMode(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Maintenance Mode Banner
              </label>
            </div>

            <button
              type="submit"
              disabled={savingConfig}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {savingConfig ? 'Saving...' : 'Save Application Settings'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const used = usage?.dailyUsed ?? 0;

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Settings &amp; Preferences
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Configure theme, preferred output language, and review your Madhu AI workspace usage.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Access Mode (Administrator Workspace)
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {used} requests today · Unlimited
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Full access enabled across writing, translation, Excel formulas, reports, PDF Studio, and saved documents. Maximum upload size: {appConfig.maxFileSizeMb} MB.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Appearance &amp; Language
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

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">
              Administrator Session
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Lock workspace and clear the current administrator session token.
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};
