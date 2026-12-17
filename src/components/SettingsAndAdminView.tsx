import React, { useEffect, useState } from 'react';
import {
  Sun,
  Moon,
  Trash2,
  CheckCircle2,
  Volume2,
  Mic,
  LogIn,
  LogOut,
  Shield,
  Gauge,
} from 'lucide-react';
import {
  fetchPerformanceMetricsApi,
  type PerformanceMetricsSummary,
  type UsageInfo,
} from '../services/apiClient';
import {
  listBrowserVoices,
  saveVoicePreferences,
  VOICE_LANGUAGE_OPTIONS,
  type VoicePreferences,
} from '../services/voiceService';
import {
  FIREBASE_PROJECT_ID,
  registerWithEmailAccount,
  signInWithEmailAccount,
  signInWithGoogleAccount,
  signOutFirebase,
} from '../services/firebase';

interface SettingsViewProps {
  theme: 'dark' | 'light';
  onToggleTheme: (t: 'dark' | 'light') => void;
  preferredLanguage: string;
  onChangeLanguage: (lang: string) => void;
  voicePrefs: VoicePreferences;
  onUpdateVoicePrefs: (next: VoicePreferences) => void;
  usage: UsageInfo | null;
  maxFileSizeMb: number;
  onClearLocalData: () => void;
  authUser: {
    uid: string;
    email: string | null;
    displayName: string | null;
    emailVerified: boolean;
    isAdmin: boolean;
  } | null;
}

export const SettingsAndAdminView: React.FC<SettingsViewProps> = ({
  theme,
  onToggleTheme,
  preferredLanguage,
  onChangeLanguage,
  voicePrefs,
  onUpdateVoicePrefs,
  usage,
  maxFileSizeMb,
  onClearLocalData,
  authUser,
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearedNotice, setClearedNotice] = useState(false);

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceSaveMsg, setVoiceSaveMsg] = useState<string | null>(null);
  const [savingVoice, setSavingVoice] = useState(false);

  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [metrics, setMetrics] = useState<PerformanceMetricsSummary | null>(null);

  const used = usage?.dailyUsed ?? 0;
  const limit = usage?.dailyLimit ?? 120;

  useEffect(() => {
    const refreshVoices = () => setVoices(listBrowserVoices());
    refreshVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
    void fetchPerformanceMetricsApi()
      .then((m) => setMetrics(m))
      .catch(() => undefined);
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.onvoiceschanged = null;
      }
    };
  }, []);

  const handleConfirmClear = () => {
    onClearLocalData();
    setConfirmClear(false);
    setClearedNotice(true);
  };

  const handleSaveVoiceSettings = async () => {
    setSavingVoice(true);
    setVoiceSaveMsg(null);
    try {
      const res = await saveVoicePreferences(voicePrefs);
      setVoiceSaveMsg(res.message);
    } finally {
      setSavingVoice(false);
    }
  };

  const handleGoogleLogin = async () => {
    setAuthLoading(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      await signInWithGoogleAccount();
      setAuthNotice('Signed in successfully with Google.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (authMode === 'signup') {
        await registerWithEmailAccount(emailInput, passwordInput, nameInput);
        setAuthNotice('Account created. Check your email inbox for verification to unlock Firestore cloud sync.');
      } else {
        await signInWithEmailAccount(emailInput, passwordInput);
        setAuthNotice('Signed in successfully.');
      }
      setPasswordInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Settings, Voice &amp; Account
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Configure voice input/output preferences, appearance, response speed metrics, and optional Firebase cloud sync.
          </p>
        </div>

        {/* Public Access Summary */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Open Public Access · Project {FIREBASE_PROJECT_ID}
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {used} / {limit} requests today
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            All core AI tools are immediately available without login. Optional sign-in below syncs voice settings and suggestion history to Firestore and unlocks administrator review tools. Max upload: {maxFileSizeMb} MB per file.
          </p>
        </div>

        {/* Module 1: Voice Assistant Preferences */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Voice Assistant Preferences
              </h2>
            </div>
            <button
              type="button"
              disabled={savingVoice}
              onClick={() => void handleSaveVoiceSettings()}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
            >
              {savingVoice ? 'Saving...' : 'Save Voice Settings'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3 cursor-pointer">
              <div className="flex items-center gap-2">
                <Mic className="w-4 h-4 text-indigo-500 shrink-0" />
                <div>
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Voice Input (Mic)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Enable speech-to-text button
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={voicePrefs.voiceInputEnabled}
                onChange={(e) =>
                  onUpdateVoicePrefs({ ...voicePrefs, voiceInputEnabled: e.target.checked })
                }
                className="w-4 h-4 accent-indigo-600"
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3 cursor-pointer">
              <div className="flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-violet-500 shrink-0" />
                <div>
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Voice Output Mode
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Auto-read new AI replies aloud
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={voicePrefs.voiceOutputEnabled}
                onChange={(e) =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    voiceOutputEnabled: e.target.checked,
                    autoReadResponses: true,
                  })
                }
                className="w-4 h-4 accent-indigo-600"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Voice Language (Input &amp; Speech)
              </label>
              <select
                value={voicePrefs.voiceLanguage}
                onChange={(e) =>
                  onUpdateVoicePrefs({ ...voicePrefs, voiceLanguage: e.target.value })
                }
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
              >
                {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Browser Voice ({voices.length} available)
              </label>
              <select
                value={voicePrefs.voiceName}
                onChange={(e) =>
                  onUpdateVoicePrefs({ ...voicePrefs, voiceName: e.target.value })
                }
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
              >
                <option value="">System Default (Auto-Match Language)</option>
                {voices.map((v) => (
                  <option key={`${v.name}-${v.lang}`} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex-1 space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Speech Speed
                </span>
                <span className="font-mono text-indigo-600 dark:text-indigo-400 tabular-nums">
                  {voicePrefs.speechRate.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min="0.75"
                max="1.75"
                step="0.05"
                value={voicePrefs.speechRate}
                onChange={(e) =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    speechRate: Number(e.target.value),
                  })
                }
                className="w-full accent-indigo-600"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={voicePrefs.preferNaturalServerVoice}
                onChange={(e) =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    preferNaturalServerVoice: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-indigo-600"
              />
              Prefer Gemini Server Voice (with browser fallback)
            </label>
          </div>

          {voiceSaveMsg && (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{voiceSaveMsg}</span>
            </div>
          )}
        </div>

        {/* Appearance & Language */}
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

        {/* Optional Firebase Account & Admin Sign-In */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Account &amp; Administrator Sync (Optional)
              </h2>
            </div>
            {authUser?.isAdmin && (
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                Verified Admin
              </span>
            )}
          </div>

          {authUser ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-slate-900/70 p-3.5 border border-slate-200 dark:border-slate-800">
              <div className="text-xs space-y-0.5">
                <div className="font-semibold text-slate-900 dark:text-white">
                  {authUser.displayName || authUser.email}
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {authUser.email} · {authUser.emailVerified ? 'Verified' : 'Email Unverified'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void signOutFirebase()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={authLoading}
                  onClick={() => void handleGoogleLogin()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign in with Google
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode((m) => (m === 'signin' ? 'signup' : 'signin'))}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline px-2 py-1"
                >
                  {authMode === 'signin' ? 'Need an email account? Register' : 'Already registered? Sign in'}
                </button>
              </div>

              <form onSubmit={handleEmailAuth} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {authMode === 'signup' && (
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Display name"
                    className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                  />
                )}
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="Email address"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Password"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                />
                <button
                  type="submit"
                  disabled={authLoading}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200"
                >
                  {authMode === 'signin' ? 'Email Sign In' : 'Create Account'}
                </button>
              </form>
            </div>
          )}

          {authNotice && <p className="text-xs text-emerald-600 dark:text-emerald-400">{authNotice}</p>}
          {authError && <p className="text-xs text-amber-600 dark:text-amber-400">{authError}</p>}
        </div>

        {/* Response Speed & Model Telemetry */}
        {metrics && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Response Speed &amp; Model Telemetry
              </h2>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Avg First Token</div>
                <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {metrics.avgTtftMs !== null ? `${(metrics.avgTtftMs / 1000).toFixed(2)}s` : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Avg 1st Sentence</div>
                <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {metrics.avgFirstSentenceMs !== null
                    ? `${(metrics.avgFirstSentenceMs / 1000).toFixed(2)}s`
                    : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Avg Total Time</div>
                <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {metrics.avgTotalMs !== null ? `${(metrics.avgTotalMs / 1000).toFixed(2)}s` : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/70 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Cache Hits / Err %</div>
                <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {metrics.cacheHitCount} / {metrics.errorRatePct}%
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Local Storage Clear */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                Browser-Local History &amp; Privacy
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Your chats and saved documents are stored locally in this browser and never shared with other visitors.
              </div>
            </div>
            {!confirmClear ? (
              <button
                type="button"
                onClick={() => {
                  setClearedNotice(false);
                  setConfirmClear(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Local Data
              </button>
            ) : (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmClear}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium"
                >
                  Confirm Clear
                </button>
              </div>
            )}
          </div>

          {clearedNotice && (
            <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Local chat history and saved documents cleared from this browser.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
