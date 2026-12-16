import React, { useState } from 'react';
import {
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  ShieldCheck,
  KeyRound,
  Moon,
  Sun,
} from 'lucide-react';
import {
  adminLoginApi,
  adminSetupPasscodeApi,
  type AdminLoginResponse,
} from '../services/apiClient';

interface AuthScreenProps {
  theme: 'dark' | 'light';
  onToggleTheme: (next: 'dark' | 'light') => void;
  setupRequired: boolean;
  envKeyConfigured: boolean;
  externalNotice?: string | null;
  onAuthenticated: (session: AdminLoginResponse) => Promise<void> | void;
}

const EMBLEM_SRC = '/src/assets/images/madhu_assistant_emblem_1797312776288.jpg';

export const AuthScreen: React.FC<AuthScreenProps> = ({
  theme,
  onToggleTheme,
  setupRequired,
  envKeyConfigured,
  externalNotice,
  onAuthenticated,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [showConfirmPasscode, setShowConfirmPasscode] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('Please enter the administrator access key.');
      return;
    }

    if (setupRequired) {
      if (trimmed.length < 8) {
        setError('Administrator passcode must be at least 8 characters long.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Passcode and Confirm Passcode do not match.');
        return;
      }
    }

    setLoading(true);
    try {
      const session = setupRequired
        ? await adminSetupPasscodeApi(trimmed)
        : await adminLoginApi(trimmed);
      setPasscode('');
      setConfirmPasscode('');
      await onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify administrator access.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-screen flex flex-col bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100">
      <header className="px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          {!imgFailed ? (
            <img
              src={EMBLEM_SRC}
              alt="Madhu AI emblem"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-8 h-8 rounded-lg object-cover border border-slate-300 dark:border-slate-700"
            />
          ) : (
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white font-bold text-sm">
              M
            </div>
          )}
          <span className="text-xs font-semibold tracking-wider uppercase text-slate-600 dark:text-slate-300">
            Madhu AI
          </span>
        </div>

        <button
          type="button"
          onClick={() => onToggleTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle color theme"
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-6">
        <div className="w-full max-w-[420px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] shadow-2xl overflow-hidden">
          <div className="px-6 pt-7 pb-5 border-b border-slate-200 dark:border-slate-800 text-center space-y-2.5">
            {!imgFailed ? (
              <img
                src={EMBLEM_SRC}
                alt="Madhu AI"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-14 h-14 mx-auto rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shadow-md"
              />
            ) : (
              <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white font-bold text-xl shadow-md">
                M
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                MADHU AI
              </h1>
              <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-indigo-600 dark:text-indigo-400">
                Administrator Access Only
              </p>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {setupRequired
                ? 'Set an initial administrator passcode to lock and enter the Madhu AI workspace.'
                : 'Enter your server-verified administrator access key to unlock the workspace.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            {(error || externalNotice) && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error || externalNotice}</span>
              </div>
            )}

            {setupRequired && !envKeyConfigured && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900 text-xs text-indigo-800 dark:text-indigo-200 leading-relaxed">
                <KeyRound className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  First-run admin claim is active. Configuring{' '}
                  <code className="font-mono">ADMIN_SETUP_KEY</code> in AI Studio Secrets or Vercel
                  Environment Variables overrides this passcode automatically.
                </span>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                {setupRequired ? 'Create Administrator Passcode' : 'Administrator Access Key'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPasscode ? 'text' : 'password'}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder={setupRequired ? 'Minimum 8 characters' : 'Enter administrator key'}
                  autoComplete={setupRequired ? 'new-password' : 'current-password'}
                  required
                  minLength={setupRequired ? 8 : 1}
                  className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((prev) => !prev)}
                  aria-label={showPasscode ? 'Hide access key' : 'Show access key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {setupRequired && (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Confirm Administrator Passcode
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showConfirmPasscode ? 'text' : 'password'}
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    placeholder="Re-enter administrator passcode"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPasscode((prev) => !prev)}
                    aria-label={showConfirmPasscode ? 'Hide confirm passcode' : 'Show confirm passcode'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showConfirmPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading
                ? 'Verifying...'
                : setupRequired
                  ? 'Set Admin Passcode & Enter'
                  : 'Sign In as Administrator'}
            </button>
          </form>
        </div>
      </main>

      <footer className="px-6 py-3 flex items-center justify-end">
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Created by Manikandan Ganesan
        </span>
      </footer>
    </div>
  );
};
