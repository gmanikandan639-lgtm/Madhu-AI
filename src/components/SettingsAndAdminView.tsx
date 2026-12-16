import React, { useState } from 'react';
import { Sun, Moon, Trash2, CheckCircle2 } from 'lucide-react';
import type { UsageInfo } from '../services/apiClient';

interface SettingsViewProps {
  theme: 'dark' | 'light';
  onToggleTheme: (t: 'dark' | 'light') => void;
  preferredLanguage: string;
  onChangeLanguage: (lang: string) => void;
  usage: UsageInfo | null;
  maxFileSizeMb: number;
  onClearLocalData: () => void;
}

export const SettingsAndAdminView: React.FC<SettingsViewProps> = ({
  theme,
  onToggleTheme,
  preferredLanguage,
  onChangeLanguage,
  usage,
  maxFileSizeMb,
  onClearLocalData,
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearedNotice, setClearedNotice] = useState(false);

  const used = usage?.dailyUsed ?? 0;
  const limit = usage?.dailyLimit ?? 120;

  const handleConfirmClear = () => {
    onClearLocalData();
    setConfirmClear(false);
    setClearedNotice(true);
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Settings &amp; Preferences
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Customize your theme, default language, and browser-local conversation storage.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Open Public Access
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {used} / {limit} requests today
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            All Madhu AI tools — Assistant, Writing Studio, Excel Expert, Reports, PDF Tools, and Creative Studio — are immediately available without sign-in. Maximum upload size: {maxFileSizeMb} MB per file.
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

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                Browser-Local History &amp; Privacy
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Your chats and saved documents are stored only in this browser and never shared with other visitors.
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
