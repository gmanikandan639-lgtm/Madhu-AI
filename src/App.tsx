import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import {
  Menu,
  Moon,
  Sun,
  AlertTriangle,
  ShieldCheck,
  LogOut,
} from 'lucide-react';
import {
  createChatSession,
  DEFAULT_APP_CONFIG,
  deleteChatSession,
  deleteSavedFile,
  listSavedFiles,
  listWorkspaceChats,
  loadChatMessages,
  makeSafeId,
  saveChatMessage,
  saveFileRecord,
  updateChatSession,
  updateMessageFeedback,
  type AppConfigRecord,
  type ChatSessionRecord,
  type SavedFileRecord,
} from './services/workspaceStore';
import {
  fetchHealthApi,
  fetchServerUsage,
  sendChatRequest,
  setAdminSessionToken,
  setOnUnauthorizedHandler,
  type AdminLoginResponse,
  type UsageInfo,
} from './services/apiClient';
import type { GeneratedArtifactSpec } from './services/documentGenerator';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthScreen } from './components/AuthScreen';
import { Sidebar, type WorkspaceSection } from './components/Sidebar';
import { ChatWorkspace, type UiChatMessage } from './components/ChatWorkspace';
import { PdfToolsView } from './components/PdfToolsView';
import { ImageCreatorView } from './components/ImageCreatorView';
import { SavedFilesView } from './components/SavedFilesView';
import { SettingsAndAdminView } from './components/SettingsAndAdminView';

function MainApp() {
  const [authReady, setAuthReady] = useState(false);
  const [adminAuthenticated, setAdminAuthenticated] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [envKeyConfigured, setEnvKeyConfigured] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('madhu_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [preferredLanguage, setPreferredLanguage] = useState(() => {
    return localStorage.getItem('madhu_lang') || 'Auto';
  });
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [chats, setChats] = useState<ChatSessionRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [savedFiles, setSavedFiles] = useState<SavedFileRecord[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfigRecord>(DEFAULT_APP_CONFIG);
  const [usage, setUsage] = useState<UsageInfo | null>(null);

  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('madhu_theme', theme);
  }, [theme]);

  const clearWorkspaceState = useCallback(() => {
    setAdminSessionToken(null);
    setAdminAuthenticated(false);
    setChats([]);
    setActiveChatId(null);
    setMessages([]);
    setSavedFiles([]);
    setUsage(null);
    setActiveSection('chat');
    setChatError(null);
  }, []);

  const refreshHealthStatus = useCallback(async () => {
    try {
      const health = await fetchHealthApi();
      setSetupRequired(Boolean(health.adminAuthStatus?.setupRequired));
      setEnvKeyConfigured(Boolean(health.adminAuthStatus?.envKeyConfigured));
      setAppConfig((prev) => ({
        ...prev,
        maintenanceMode: Boolean(health.maintenanceMode),
      }));
    } catch (err) {
      setAuthNotice(err instanceof Error ? err.message : 'Unable to reach Madhu backend.');
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      clearWorkspaceState();
      setAuthNotice('Administrator session expired. Please sign in again.');
      void refreshHealthStatus();
    });
    void refreshHealthStatus();
    return () => setOnUnauthorizedHandler(null);
  }, [clearWorkspaceState, refreshHealthStatus]);

  const handleAuthenticated = useCallback(async (session: AdminLoginResponse) => {
    setAuthNotice(null);
    setSetupRequired(false);
    setAdminAuthenticated(true);
    setUsage(session.usage);
    setAppConfig({
      dailyFreeLimit: session.settings.dailyFreeLimit,
      maxFileSizeMb: session.settings.maxFileSizeMb,
      allowImageGen: session.settings.allowImageGen,
      maintenanceMode: session.settings.maintenanceMode,
      updatedBy: session.settings.updatedBy,
    });

    const [loadedChats, loadedFiles, latestUsage] = await Promise.all([
      listWorkspaceChats(),
      listSavedFiles(),
      fetchServerUsage().catch(() => session.usage),
    ]);
    setChats(loadedChats);
    setSavedFiles(loadedFiles);
    setUsage(latestUsage);
  }, []);

  const handleLogout = () => {
    try {
      abortRef.current?.abort();
    } catch {
      // ignore
    }
    clearWorkspaceState();
    void refreshHealthStatus();
  };

  const handleToggleTheme = (next: 'dark' | 'light') => {
    setTheme(next);
  };

  const handleChangeLanguage = (lang: string) => {
    setPreferredLanguage(lang);
    localStorage.setItem('madhu_lang', lang);
  };

  const handleNewChat = () => {
    setActiveSection('chat');
    setActiveChatId(null);
    setMessages([]);
    setChatError(null);
  };

  const handleSelectChat = async (chatId: string) => {
    setActiveSection('chat');
    setActiveChatId(chatId);
    setChatError(null);
    try {
      const loaded = await loadChatMessages(chatId);
      setMessages(
        loaded.map((m) => {
          let parsedArtifact: GeneratedArtifactSpec | undefined;
          if (m.artifactData && m.artifactType !== 'none') {
            try {
              parsedArtifact = JSON.parse(m.artifactData) as GeneratedArtifactSpec;
            } catch {
              parsedArtifact = undefined;
            }
          }
          return {
            id: m.id,
            role: m.role,
            content: m.content,
            taskType: m.taskType,
            taskLabel: m.taskLabel,
            feedback: m.feedback,
            artifactType: m.artifactType,
            artifactName: m.artifactName,
            artifact: parsedArtifact,
            createdAtMs: m.createdAtMs,
          };
        })
      );
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to load chat messages.');
    }
  };

  const handleRenameChat = async (chatId: string, newTitle: string) => {
    const clean = newTitle.trim().slice(0, 160);
    if (!clean) return;
    await updateChatSession(chatId, { title: clean });
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, title: clean, updatedAtMs: Date.now() } : c))
    );
  };

  const handleDeleteChat = async (chatId: string) => {
    await deleteChatSession(chatId);
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeChatId === chatId) {
      setActiveChatId(null);
      setMessages([]);
    }
  };

  const handleSendMessage = useCallback(
    async (params: {
      prompt: string;
      files: File[];
      mode: string;
      actionType?: 'normal' | 'continue' | 'regenerate';
      editIndex?: number;
    }) => {
      if (!adminAuthenticated) {
        setChatError('Administrator sign-in is required.');
        return;
      }

      setChatError(null);
      setLoading(true);
      const controller = new AbortController();
      abortRef.current = controller;

      let baseMessages = [...messages];
      if (typeof params.editIndex === 'number') {
        baseMessages = baseMessages.slice(0, params.editIndex);
      } else if (params.actionType === 'regenerate' && baseMessages.length > 0) {
        if (baseMessages[baseMessages.length - 1].role === 'assistant') {
          baseMessages = baseMessages.slice(0, -1);
        }
      }

      const isContinue = params.actionType === 'continue';
      const userMsgId = makeSafeId('msg');
      const userMsg: UiChatMessage = {
        id: userMsgId,
        role: 'user',
        content: params.prompt || (params.files[0] ? `Analyze ${params.files[0].name}` : ''),
        taskType: 'user',
        taskLabel: 'Prompt',
        feedback: 'none',
        artifactType: 'none',
        attachments: params.files.map((f) => ({
          filename: f.name,
          summaryInfo: `${(f.size / 1024).toFixed(0)} KB`,
        })),
        createdAtMs: Date.now(),
      };

      const workingMessages =
        isContinue || params.actionType === 'regenerate' ? baseMessages : [...baseMessages, userMsg];
      setMessages(workingMessages);

      try {
        const historyPayload = workingMessages.slice(-10).map((m) => ({
          role: m.role,
          content: m.content,
        }));

        const res = await sendChatRequest({
          prompt: userMsg.content,
          history: historyPayload,
          files: params.files,
          mode: params.mode,
          preferredLanguage,
          actionType: params.actionType,
          dailyLimit: appConfig.dailyFreeLimit,
          signal: controller.signal,
        });

        setUsage(res.usage);

        const assistantMsgId = makeSafeId('msg');
        const assistantMsg: UiChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: res.replyMarkdown,
          taskType: res.taskType,
          taskLabel: res.taskLabel,
          feedback: 'none',
          artifactType: res.artifact ? res.artifact.type : 'none',
          artifactName: res.artifact ? res.artifact.filename : undefined,
          artifact: res.artifact,
          createdAtMs: Date.now(),
        };

        let nextMessages: UiChatMessage[];
        if (isContinue && workingMessages[workingMessages.length - 1]?.role === 'assistant') {
          const prev = workingMessages[workingMessages.length - 1];
          const mergedContent = `${prev.content}\n\n${res.replyMarkdown}`;
          nextMessages = [
            ...workingMessages.slice(0, -1),
            { ...prev, content: mergedContent },
          ];
        } else {
          nextMessages = [...workingMessages, assistantMsg];
        }
        setMessages(nextMessages);

        let currentCid = activeChatId;
        if (!currentCid) {
          currentCid = makeSafeId('chat');
          const created = await createChatSession({
            id: currentCid,
            title: res.suggestedTitle || userMsg.content.slice(0, 60),
            category: res.taskType,
          });
          setActiveChatId(currentCid);
          setChats((prev) => [{ ...created, messageCount: nextMessages.length }, ...prev]);
        } else {
          await updateChatSession(currentCid, {
            messageCount: nextMessages.length,
          });
        }

        if (!isContinue && params.actionType !== 'regenerate') {
          await saveChatMessage({
            id: userMsg.id,
            chatId: currentCid,
            role: 'user',
            content: userMsg.content,
            taskType: 'user',
            taskLabel: 'Prompt',
            feedback: 'none',
            artifactType: 'none',
          });
        }

        const artifactJson = res.artifact ? JSON.stringify(res.artifact) : undefined;
        await saveChatMessage({
          id: assistantMsg.id,
          chatId: currentCid,
          role: 'assistant',
          content: assistantMsg.content,
          taskType: assistantMsg.taskType,
          taskLabel: assistantMsg.taskLabel,
          feedback: 'none',
          artifactType: assistantMsg.artifactType,
          artifactName: assistantMsg.artifactName,
          artifactData: artifactJson,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setChatError(err instanceof Error ? err.message : 'Unable to reach Madhu.');
        }
      } finally {
        setLoading(false);
        abortRef.current = null;
      }
    },
    [activeChatId, adminAuthenticated, appConfig.dailyFreeLimit, messages, preferredLanguage]
  );

  const handleFeedback = async (messageId: string, rating: 'up' | 'down') => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedback: rating } : m))
    );
    if (activeChatId) {
      await updateMessageFeedback(activeChatId, messageId, rating);
    }
  };

  const handleToggleSaveChat = async () => {
    if (!activeChatId) return;
    const current = chats.find((c) => c.id === activeChatId);
    const nextSaved = !current?.isSaved;
    await updateChatSession(activeChatId, { isSaved: nextSaved });
    setChats((prev) =>
      prev.map((c) => (c.id === activeChatId ? { ...c, isSaved: nextSaved } : c))
    );
  };

  const handleSaveArtifactToFiles = async (artifact: GeneratedArtifactSpec, summary: string) => {
    const id = makeSafeId('file');
    const payloadJson = JSON.stringify(artifact);
    const record = await saveFileRecord({
      id,
      name: artifact.filename,
      fileType: artifact.type,
      source: 'generated',
      summary: summary.slice(0, 400),
      sizeBytes: payloadJson.length,
      payloadJson,
    });
    setSavedFiles((prev) => [record, ...prev]);
  };

  const handleDeleteSavedFile = async (id: string) => {
    await deleteSavedFile(id);
    setSavedFiles((prev) => prev.filter((f) => f.id !== id));
  };

  if (!authReady) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100 gap-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white font-bold text-lg animate-pulse">
          M
        </div>
        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
          Initializing Madhu Admin Workspace...
        </div>
      </div>
    );
  }

  if (!adminAuthenticated) {
    return (
      <AuthScreen
        theme={theme}
        onToggleTheme={handleToggleTheme}
        setupRequired={setupRequired}
        envKeyConfigured={envKeyConfigured}
        externalNotice={authNotice}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const activeChatSaved = Boolean(chats.find((c) => c.id === activeChatId)?.isSaved);

  const sectionTitleMap: Record<WorkspaceSection, string> = {
    chat: 'Assistant',
    writing: 'Writing Studio',
    excel: 'Excel Expert',
    reports: 'Reports',
    pdf_tools: 'PDF Tools',
    image_creator: 'Image Creator',
    saved_files: 'Saved Documents',
    settings: 'Settings',
    admin: 'Admin Console',
  };

  const chatPreset: 'chat' | 'writing' | 'excel' | 'reports' =
    activeSection === 'writing' || activeSection === 'excel' || activeSection === 'reports'
      ? activeSection
      : 'chat';

  const isChatMode =
    activeSection === 'chat' ||
    activeSection === 'writing' ||
    activeSection === 'excel' ||
    activeSection === 'reports';

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={(sec) => {
          setActiveSection(sec);
          if (sec === 'writing' || sec === 'excel' || sec === 'reports') {
            setActiveChatId(null);
            setMessages([]);
          }
        }}
        onNewChat={handleNewChat}
        chats={chats}
        activeChatId={activeChatId}
        onSelectChat={handleSelectChat}
        onRenameChat={handleRenameChat}
        onDeleteChat={handleDeleteChat}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full">
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800/80 bg-white/80 dark:bg-[#090E1D]/90 backdrop-blur flex items-center justify-between gap-4 relative z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm font-medium truncate">
              <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                Madhu
              </span>
              <span className="text-slate-400" aria-hidden="true">
                /
              </span>
              <span className="text-slate-500 dark:text-slate-400 truncate">
                {sectionTitleMap[activeSection]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {usage && (
              <button
                type="button"
                onClick={() => setActiveSection('admin')}
                className="hidden sm:inline-flex items-center text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 tabular-nums whitespace-nowrap"
              >
                {usage.dailyUsed} requests today · Admin
              </button>
            )}

            <button
              type="button"
              onClick={() => handleToggleTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle color theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('admin')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-indigo-600 dark:text-indigo-300 whitespace-nowrap transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Admin
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium text-red-600 dark:text-red-400 whitespace-nowrap transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </header>

        {appConfig.maintenanceMode && (
          <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Maintenance banner is enabled in Admin Console.</span>
          </div>
        )}

        {isChatMode && (
          <ChatWorkspace
            messages={messages}
            loading={loading}
            error={chatError}
            activePreset={chatPreset}
            preferredLanguage={preferredLanguage}
            isSavedChat={activeChatSaved}
            onSendMessage={handleSendMessage}
            onCancelGeneration={() => {
              abortRef.current?.abort();
              setLoading(false);
            }}
            onFeedback={handleFeedback}
            onToggleSaveChat={handleToggleSaveChat}
            onNavigateSection={setActiveSection}
            onSaveArtifactToFiles={handleSaveArtifactToFiles}
          />
        )}

        {activeSection === 'pdf_tools' && (
          <PdfToolsView
            onFileProcessed={async (name, summary, bytes) => {
              const id = makeSafeId('pdf');
              const rec = await saveFileRecord({
                id,
                name,
                fileType: 'pdf',
                source: 'pdf_edited',
                summary,
                sizeBytes: bytes,
              });
              setSavedFiles((prev) => [rec, ...prev]);
            }}
          />
        )}

        {activeSection === 'image_creator' && (
          <ImageCreatorView allowImageGen={appConfig.allowImageGen} />
        )}

        {activeSection === 'saved_files' && (
          <SavedFilesView files={savedFiles} onDeleteFile={handleDeleteSavedFile} />
        )}

        {(activeSection === 'settings' || activeSection === 'admin') && (
          <SettingsAndAdminView
            mode={activeSection}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            preferredLanguage={preferredLanguage}
            onChangeLanguage={handleChangeLanguage}
            usage={usage}
            appConfig={appConfig}
            onConfigUpdated={setAppConfig}
            onLogout={handleLogout}
          />
        )}

        <footer className="shrink-0 px-4 sm:px-6 py-1.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#090E1D]/90 flex items-center justify-end">
          <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
            Created by Manikandan Ganesan
          </span>
        </footer>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
      <SpeedInsights />
    </ErrorBoundary>
  );
}
