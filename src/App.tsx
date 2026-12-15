import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { Menu, Moon, Sun, UserCheck, LogIn, AlertTriangle } from 'lucide-react';
import { ADMIN_EMAIL, auth, testFirestoreConnection } from './services/firebase';
import {
  createChatSession,
  DEFAULT_APP_CONFIG,
  deleteChatSession,
  deleteSavedFile,
  ensureUserProfile,
  fetchAppConfig,
  incrementUserUsageStats,
  listSavedFiles,
  listUserChats,
  loadChatMessages,
  makeSafeId,
  saveChatMessage,
  saveFileRecord,
  updateChatSession,
  updateMessageFeedback,
  updateUserPreferences,
  type AppConfigRecord,
  type ChatSessionRecord,
  type SavedFileRecord,
  type UserProfileRecord,
} from './services/firestoreService';
import { fetchServerUsage, sendChatRequest, type UsageInfo } from './services/apiClient';
import type { GeneratedArtifactSpec } from './services/documentGenerator';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthModal } from './components/AuthModal';
import { Sidebar, type WorkspaceSection } from './components/Sidebar';
import { ChatWorkspace, type UiChatMessage } from './components/ChatWorkspace';
import { PdfToolsView } from './components/PdfToolsView';
import { ImageCreatorView } from './components/ImageCreatorView';
import { SavedFilesView } from './components/SavedFilesView';
import { SettingsAndAdminView } from './components/SettingsAndAdminView';

function MainApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<UserProfileRecord | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('madhu_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [preferredLanguage, setPreferredLanguage] = useState('Auto');
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [chats, setChats] = useState<ChatSessionRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [savedFiles, setSavedFiles] = useState<SavedFileRecord[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfigRecord>(DEFAULT_APP_CONFIG);
  const [usage, setUsage] = useState<UsageInfo | null>(null);

  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const isVerifiedSignedIn = Boolean(user && user.emailVerified);
  const isAdmin = Boolean(user && user.emailVerified && user.email === ADMIN_EMAIL);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('madhu_theme', theme);
  }, [theme]);

  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setUser(fbUser);
      setAuthReady(true);

      if (fbUser && fbUser.emailVerified) {
        try {
          const [prof, cfg, userChats, userFiles] = await Promise.all([
            ensureUserProfile(fbUser),
            fetchAppConfig(),
            listUserChats(fbUser.uid),
            listSavedFiles(fbUser.uid),
          ]);
          if (prof) {
            setProfile(prof);
            setPreferredLanguage(prof.preferredLanguage || 'Auto');
            if (prof.theme === 'light' || prof.theme === 'dark') {
              setTheme(prof.theme);
            }
          }
          setAppConfig(cfg);
          setChats(userChats);
          setSavedFiles(userFiles);
          const u = await fetchServerUsage(cfg.dailyFreeLimit);
          setUsage(u);
        } catch (err) {
          console.error(err);
        }
      } else {
        setProfile(null);
        setChats([]);
        setSavedFiles([]);
        try {
          const u = await fetchServerUsage();
          setUsage(u);
        } catch {
          // ignore
        }
      }
    });
    return unsub;
  }, []);

  const handleToggleTheme = async (next: 'dark' | 'light') => {
    setTheme(next);
    if (user && user.emailVerified) {
      try {
        await updateUserPreferences(user.uid, { theme: next });
      } catch {
        // ignore
      }
    }
  };

  const handleChangeLanguage = async (lang: string) => {
    setPreferredLanguage(lang);
    if (user && user.emailVerified) {
      try {
        await updateUserPreferences(user.uid, { preferredLanguage: lang });
      } catch {
        // ignore
      }
    }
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
    if (!user || !user.emailVerified) return;
    try {
      const loaded = await loadChatMessages(chatId, user.uid);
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

  const handleDeleteChat = async (chatId: string) => {
    if (!user || !user.emailVerified) return;
    try {
      await deleteChatSession(chatId);
      setChats((prev) => prev.filter((c) => c.id !== chatId));
      if (activeChatId === chatId) {
        setActiveChatId(null);
        setMessages([]);
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to delete chat.');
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
      if (appConfig.maintenanceMode && !isAdmin) {
        setChatError('Madhu is temporarily in maintenance mode. Please try again shortly.');
        return;
      }

      setChatError(null);
      setLoading(true);
      const controller = new AbortController();
      abortRef.current = controller;

      // Determine conversation slice if editing or regenerating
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

        // Persist to Firestore if user is signed in & email-verified
        if (user && user.emailVerified) {
          let currentCid = activeChatId;
          if (!currentCid) {
            currentCid = makeSafeId('chat');
            await createChatSession({
              id: currentCid,
              userId: user.uid,
              title: res.suggestedTitle || userMsg.content.slice(0, 60),
              category: res.taskType,
            });
            setActiveChatId(currentCid);
            setChats((prev) => [
              {
                id: currentCid!,
                userId: user.uid,
                title: res.suggestedTitle || userMsg.content.slice(0, 60),
                category: res.taskType,
                isSaved: false,
                messageCount: 2,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
              ...prev,
            ]);
          } else {
            await updateChatSession(currentCid, {
              messageCount: nextMessages.length,
            });
          }

          if (!isContinue && params.actionType !== 'regenerate') {
            await saveChatMessage({
              id: userMsg.id,
              chatId: currentCid,
              userId: user.uid,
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
            userId: user.uid,
            role: 'assistant',
            content: assistantMsg.content,
            taskType: assistantMsg.taskType,
            taskLabel: assistantMsg.taskLabel,
            feedback: 'none',
            artifactType: assistantMsg.artifactType,
            artifactName: assistantMsg.artifactName,
            artifactData: artifactJson,
          });

          await incrementUserUsageStats(user.uid, user.email || '', params.files.length);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setChatError(err instanceof Error ? err.message : 'Unable to reach Madhu.');
        }
      } finally {
        setLoading(false);
        abortRef.current = null;
      }
    },
    [activeChatId, appConfig, isAdmin, messages, preferredLanguage, user]
  );

  const handleFeedback = async (messageId: string, rating: 'up' | 'down') => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedback: rating } : m))
    );
    if (user && user.emailVerified && activeChatId) {
      try {
        await updateMessageFeedback(activeChatId, messageId, user.uid, rating);
      } catch {
        // non-blocking
      }
    }
  };

  const handleToggleSaveChat = async () => {
    if (!user || !user.emailVerified) {
      setAuthModalOpen(true);
      return;
    }
    if (!activeChatId) return;
    const current = chats.find((c) => c.id === activeChatId);
    const nextSaved = !current?.isSaved;
    await updateChatSession(activeChatId, { isSaved: nextSaved });
    setChats((prev) =>
      prev.map((c) => (c.id === activeChatId ? { ...c, isSaved: nextSaved } : c))
    );
  };

  const handleSaveArtifactToFiles = async (artifact: GeneratedArtifactSpec, summary: string) => {
    if (!user || !user.emailVerified) {
      setAuthModalOpen(true);
      return;
    }
    const id = makeSafeId('file');
    const payloadJson = JSON.stringify(artifact);
    const record: SavedFileRecord = {
      id,
      userId: user.uid,
      name: artifact.filename,
      fileType: artifact.type,
      source: 'generated',
      summary: summary.slice(0, 400),
      sizeBytes: payloadJson.length,
      payloadJson,
      createdAtMs: Date.now(),
    };
    await saveFileRecord(record);
    setSavedFiles((prev) => [record, ...prev]);
  };

  const handleDeleteSavedFile = async (id: string) => {
    await deleteSavedFile(id);
    setSavedFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const activeChatSaved = Boolean(chats.find((c) => c.id === activeChatId)?.isSaved);

  const sectionTitleMap: Record<WorkspaceSection, string> = {
    chat: 'Assistant',
    writing: 'Writing Studio',
    excel: 'Excel Expert',
    reports: 'Reports',
    pdf_tools: 'PDF Tools',
    image_creator: 'Image Creator',
    saved_files: 'Saved Files',
    settings: 'Settings',
    admin: 'Admin Dashboard',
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
        onDeleteChat={handleDeleteChat}
        isAdmin={isAdmin}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Bar */}
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800/80 bg-white/80 dark:bg-[#090E1D]/90 backdrop-blur flex items-center justify-between gap-4">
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

          <div className="flex items-center gap-3 shrink-0">
            {usage && (
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className="hidden sm:inline-flex items-center text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 tabular-nums whitespace-nowrap"
              >
                {usage.unlimited
                  ? `${usage.dailyUsed} requests today · Unlimited`
                  : `${usage.dailyUsed} / ${usage.dailyLimit} guest requests`}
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

            {authReady && (
              user ? (
                <button
                  type="button"
                  onClick={() => setActiveSection('settings')}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap"
                >
                  <UserCheck className="w-3.5 h-3.5 text-indigo-500" />
                  <span className="max-w-[120px] truncate">
                    {profile?.displayName || user.displayName || user.email?.split('@')[0]}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign In
                </button>
              )
            )}
          </div>
        </header>

        {appConfig.maintenanceMode && (
          <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Scheduled maintenance mode is active. Some AI features may be paused.</span>
          </div>
        )}

        {/* Active Workspace Viewport */}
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
              if (user && user.emailVerified) {
                const id = makeSafeId('pdf');
                const rec: SavedFileRecord = {
                  id,
                  userId: user.uid,
                  name,
                  fileType: 'pdf',
                  source: 'pdf_edited',
                  summary,
                  sizeBytes: bytes,
                  createdAtMs: Date.now(),
                };
                await saveFileRecord(rec);
                setSavedFiles((prev) => [rec, ...prev]);
              }
            }}
          />
        )}

        {activeSection === 'image_creator' && (
          <ImageCreatorView allowImageGen={appConfig.allowImageGen} />
        )}

        {activeSection === 'saved_files' && (
          <SavedFilesView
            files={savedFiles}
            isSignedIn={isVerifiedSignedIn}
            onOpenAuth={() => setAuthModalOpen(true)}
            onDeleteFile={handleDeleteSavedFile}
          />
        )}

        {(activeSection === 'settings' || activeSection === 'admin') && (
          <SettingsAndAdminView
            mode={activeSection}
            user={user}
            profile={profile}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            preferredLanguage={preferredLanguage}
            onChangeLanguage={handleChangeLanguage}
            usage={usage}
            appConfig={appConfig}
            onConfigUpdated={setAppConfig}
            onOpenAuth={() => setAuthModalOpen(true)}
            isAdmin={isAdmin}
          />
        )}

        <footer className="shrink-0 px-4 sm:px-6 py-1.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#090E1D]/90 flex items-center justify-end">
          <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
            Created by Manikandan Ganesan
          </span>
        </footer>
      </div>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={() => {
          setChatError(null);
        }}
      />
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
