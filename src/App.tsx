import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { SpeedInsights } from '@vercel/speed-insights/react';
import {
  Menu,
  Moon,
  Sun,
  AlertTriangle,
  ChevronDown,
  User as UserIcon,
  Settings,
  MessageSquare,
  FolderOpen,
  ShieldCheck,
  LogOut,
  MailCheck,
} from 'lucide-react';
import {
  auth,
  FIREBASE_PROJECT_ID,
  logoutUser,
  refreshCurrentUser,
  resendVerificationEmail,
  testFirestoreConnection,
} from './services/firebase';
import {
  createChatSession,
  DEFAULT_APP_CONFIG,
  deleteChatSession,
  deleteSavedFile,
  ensureUserProfile,
  listSavedFiles,
  listUserChats,
  loadChatMessages,
  makeSafeId,
  saveChatMessage,
  saveFileRecord,
  updateChatSession,
  updateMessageFeedback,
  updateUserProfileDetails,
  type AppConfigRecord,
  type ChatSessionRecord,
  type SavedFileRecord,
  type UserProfileRecord,
} from './services/firestoreService';
import {
  fetchHealthPolicyApi,
  fetchServerUsage,
  sendChatRequest,
  syncAuthSessionApi,
  type ManagedUserRecord,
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
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);

  const [profile, setProfile] = useState<UserProfileRecord | null>(null);
  const [serverUser, setServerUser] = useState<ManagedUserRecord | null>(null);
  const [serverIsAdmin, setServerIsAdmin] = useState(false);
  const [setupStatus, setSetupStatus] = useState<{ adminClaimed: boolean; envKeyConfigured: boolean }>({
    adminClaimed: false,
    envKeyConfigured: false,
  });
  const [blockedReason, setBlockedReason] = useState<'unverified' | 'deactivated' | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('madhu_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [preferredLanguage, setPreferredLanguage] = useState('Auto');
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  const [chats, setChats] = useState<ChatSessionRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [savedFiles, setSavedFiles] = useState<SavedFileRecord[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfigRecord>(DEFAULT_APP_CONFIG);
  const [usage, setUsage] = useState<UsageInfo | null>(null);

  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [verificationBannerNotice, setVerificationBannerNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('madhu_theme', theme);
  }, [theme]);

  useEffect(() => {
    const handleClickOutside = (ev: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(ev.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const clearWorkspaceState = useCallback(() => {
    setProfile(null);
    setServerUser(null);
    setServerIsAdmin(false);
    setBlockedReason(null);
    setChats([]);
    setActiveChatId(null);
    setMessages([]);
    setSavedFiles([]);
    setUsage(null);
    setActiveSection('chat');
    setChatError(null);
    setProfileMenuOpen(false);
  }, []);

  const hydrateAuthenticatedSession = useCallback(
    async (fbUser: User) => {
      setSessionLoading(true);
      setAuthNotice(null);
      try {
        const [prof, sessionRes] = await Promise.all([
          ensureUserProfile(fbUser),
          syncAuthSessionApi({
            fullName: fbUser.displayName || undefined,
            photoURL: fbUser.photoURL || undefined,
          }),
        ]);

        if (prof) {
          setProfile(prof);
          setPreferredLanguage(prof.preferredLanguage || 'Auto');
          if (prof.theme === 'light' || prof.theme === 'dark') {
            setTheme(prof.theme);
          }
        }

        setServerUser(sessionRes.user);
        setServerIsAdmin(Boolean(sessionRes.isAdmin));
        setSetupStatus(sessionRes.setupStatus);
        setAppConfig({
          dailyFreeLimit: sessionRes.settings.dailyFreeLimit,
          maxFileSizeMb: sessionRes.settings.maxFileSizeMb,
          allowImageGen: sessionRes.settings.allowImageGen,
          maintenanceMode: sessionRes.settings.maintenanceMode,
          requireEmailVerification: sessionRes.settings.requireEmailVerification,
          updatedBy: sessionRes.settings.updatedBy,
        });

        if (
          sessionRes.user.accountStatus === 'deactivated' ||
          prof?.accountStatus === 'deactivated'
        ) {
          setBlockedReason('deactivated');
          return;
        }

        if (sessionRes.settings.requireEmailVerification && !fbUser.emailVerified) {
          setBlockedReason('unverified');
          return;
        }

        setBlockedReason(null);

        const [userChats, userFiles, serverUsage] = await Promise.all([
          listUserChats(fbUser.uid),
          listSavedFiles(fbUser.uid),
          fetchServerUsage(),
        ]);
        setChats(userChats);
        setSavedFiles(userFiles);
        setUsage(serverUsage);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to initialize user session.';
        if (msg.toLowerCase().includes('deactivated')) {
          setBlockedReason('deactivated');
        } else if (
          msg.toLowerCase().includes('the client is offline') ||
          msg.toLowerCase().includes('permission denied on the service')
        ) {
          setAuthNotice(
            `Cloud Firestore is not reachable for Firebase project "${FIREBASE_PROJECT_ID}". Ensure Cloud Firestore API is enabled, the (default) database is created, and Firestore rules are published in Firebase Console.`
          );
        } else {
          setAuthNotice(msg);
        }
      } finally {
        setSessionLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void testFirestoreConnection().then((ok) => {
      if (!ok) {
        setAuthNotice((prev) =>
          prev ||
          `Cloud Firestore is not reachable for Firebase project "${FIREBASE_PROJECT_ID}". Enable Cloud Firestore API and create the (default) database in Firebase Console, then refresh.`
        );
      }
    });
    void fetchHealthPolicyApi()
      .then((health) => {
        setAppConfig((prev) => ({
          ...prev,
          requireEmailVerification: Boolean(health.requireEmailVerification),
        }));
      })
      .catch(() => {
        // non-blocking
      });

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setUser(fbUser);
      if (fbUser && !fbUser.isAnonymous) {
        await hydrateAuthenticatedSession(fbUser);
        setAuthReady(true);
      } else {
        clearWorkspaceState();
        setAuthReady(true);
      }
    });
    return unsub;
  }, [clearWorkspaceState, hydrateAuthenticatedSession]);

  const handleLogout = async () => {
    try {
      abortRef.current?.abort();
    } catch {
      // ignore
    }
    clearWorkspaceState();
    await logoutUser();
  };

  const handleToggleTheme = async (next: 'dark' | 'light') => {
    setTheme(next);
    if (user && !blockedReason) {
      try {
        await updateUserProfileDetails(user.uid, { theme: next });
      } catch {
        // ignore
      }
    }
  };

  const handleChangeLanguage = async (lang: string) => {
    setPreferredLanguage(lang);
    if (user && !blockedReason) {
      try {
        await updateUserProfileDetails(user.uid, { preferredLanguage: lang });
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
    if (!user) return;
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

  const handleRenameChat = async (chatId: string, newTitle: string) => {
    if (!user) return;
    const clean = newTitle.trim().slice(0, 160);
    if (!clean) return;
    try {
      await updateChatSession(user.uid, chatId, { title: clean });
      setChats((prev) =>
        prev.map((c) => (c.id === chatId ? { ...c, title: clean, updatedAtMs: Date.now() } : c))
      );
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to rename chat.');
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    if (!user) return;
    try {
      await deleteChatSession(user.uid, chatId);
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
      if (!user) {
        setChatError('Please sign in to chat with Madhu AI.');
        return;
      }

      if (appConfig.maintenanceMode && !serverIsAdmin) {
        setChatError('Madhu is temporarily in maintenance mode. Please try again shortly.');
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

        // Persist to user's private Firestore subcollections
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
          await updateChatSession(user.uid, currentCid, {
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
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setChatError(err instanceof Error ? err.message : 'Unable to reach Madhu.');
        }
      } finally {
        setLoading(false);
        abortRef.current = null;
      }
    },
    [activeChatId, appConfig, messages, preferredLanguage, serverIsAdmin, user]
  );

  const handleFeedback = async (messageId: string, rating: 'up' | 'down') => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedback: rating } : m))
    );
    if (user && activeChatId) {
      try {
        await updateMessageFeedback(activeChatId, messageId, user.uid, rating);
      } catch {
        // non-blocking
      }
    }
  };

  const handleToggleSaveChat = async () => {
    if (!user || !activeChatId) return;
    const current = chats.find((c) => c.id === activeChatId);
    const nextSaved = !current?.isSaved;
    await updateChatSession(user.uid, activeChatId, { isSaved: nextSaved });
    setChats((prev) =>
      prev.map((c) => (c.id === activeChatId ? { ...c, isSaved: nextSaved } : c))
    );
  };

  const handleSaveArtifactToFiles = async (artifact: GeneratedArtifactSpec, summary: string) => {
    if (!user) return;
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
    if (!user) return;
    await deleteSavedFile(user.uid, id);
    setSavedFiles((prev) => prev.filter((f) => f.id !== id));
  };

  // Show loading screen while verifying initial Firebase auth state
  if (!authReady || (user && sessionLoading && !profile && !blockedReason)) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-[#070B16] text-slate-900 dark:text-slate-100 gap-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white font-bold text-lg animate-pulse">
          M
        </div>
        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
          Securing your Madhu AI session...
        </div>
      </div>
    );
  }

  // Mandatory Authentication & Account Status Gate (no guest access)
  if (!user || user.isAnonymous || blockedReason || (!profile && authNotice)) {
    return (
      <AuthScreen
        theme={theme}
        onToggleTheme={handleToggleTheme}
        pendingUser={user}
        blockedReason={blockedReason}
        externalNotice={authNotice}
        onAuthenticated={async () => {
          if (auth.currentUser) {
            await hydrateAuthenticatedSession(auth.currentUser);
          }
        }}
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
    profile: 'My Profile',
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

  const displayFullName =
    profile?.fullName || serverUser?.fullName || user.displayName || user.email?.split('@')[0] || 'User';
  const avatarUrl = profile?.photoURL || serverUser?.photoURL || user.photoURL || '';
  const initialLetter = displayFullName.trim().charAt(0).toUpperCase() || 'M';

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
        isAdmin={serverIsAdmin}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Bar */}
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

          <div className="flex items-center gap-3 shrink-0">
            {usage && (
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className="hidden sm:inline-flex items-center text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 tabular-nums whitespace-nowrap"
              >
                {usage.dailyUsed} requests today · Unlimited
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleToggleTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle color theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {/* User Profile Dropdown */}
            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                onClick={() => setProfileMenuOpen((prev) => !prev)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap transition-colors"
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={displayFullName}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-md object-cover border border-slate-300 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-6 h-6 rounded-md bg-indigo-600 flex items-center justify-center text-white text-[11px] font-bold">
                    {initialLetter}
                  </div>
                )}
                <span className="max-w-[120px] truncate">{displayFullName}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {profileMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-56 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] shadow-xl py-1.5 z-50"
                >
                  <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {displayFullName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {user.email}
                    </div>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveSection('profile');
                      setProfileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                    My Profile
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveSection('settings');
                      setProfileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <Settings className="w-3.5 h-3.5 text-slate-400" />
                    Settings
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveSection('chat');
                      setProfileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                    Chat History ({chats.length})
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveSection('saved_files');
                      setProfileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                    Saved Documents ({savedFiles.length})
                  </button>

                  {serverIsAdmin && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActiveSection('admin');
                        setProfileMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs text-indigo-600 dark:text-indigo-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Admin Dashboard
                    </button>
                  )}

                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-left"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {appConfig.maintenanceMode && (
          <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Scheduled maintenance mode is active. Some AI features may be paused.</span>
          </div>
        )}

        {!user.emailVerified && !appConfig.requireEmailVerification && (
          <div className="px-4 py-1.5 bg-indigo-500/10 border-b border-indigo-500/20 text-xs text-indigo-700 dark:text-indigo-200 flex flex-wrap items-center justify-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <MailCheck className="w-3.5 h-3.5 shrink-0" />
              {verificationBannerNotice || `Please verify your email (${user.email}) for full account recovery protection.`}
            </span>
            <button
              type="button"
              onClick={() =>
                resendVerificationEmail()
                  .then(() => setVerificationBannerNotice('Verification link sent to your inbox.'))
                  .catch((e) =>
                    setVerificationBannerNotice(e instanceof Error ? e.message : 'Unable to send link.')
                  )
              }
              className="underline font-medium"
            >
              Resend Link
            </button>
            <button
              type="button"
              onClick={() =>
                refreshCurrentUser().then((updated) => {
                  if (updated) void hydrateAuthenticatedSession(updated);
                })
              }
              className="underline font-medium"
            >
              Refresh Status
            </button>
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
            }}
          />
        )}

        {activeSection === 'image_creator' && (
          <ImageCreatorView allowImageGen={appConfig.allowImageGen} />
        )}

        {activeSection === 'saved_files' && (
          <SavedFilesView files={savedFiles} onDeleteFile={handleDeleteSavedFile} />
        )}

        {(activeSection === 'profile' ||
          activeSection === 'settings' ||
          activeSection === 'admin') && (
          <SettingsAndAdminView
            mode={activeSection}
            user={user}
            profile={profile}
            serverUser={serverUser}
            setupStatus={setupStatus}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            preferredLanguage={preferredLanguage}
            onChangeLanguage={handleChangeLanguage}
            usage={usage}
            appConfig={appConfig}
            onConfigUpdated={setAppConfig}
            onSessionRefresh={async () => {
              if (auth.currentUser) {
                await hydrateAuthenticatedSession(auth.currentUser);
              }
            }}
            onLogout={handleLogout}
            isAdmin={serverIsAdmin}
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
