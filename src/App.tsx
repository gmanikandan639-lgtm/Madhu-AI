import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { Menu, Moon, Sun, Volume2, VolumeX } from 'lucide-react';
import {
  clearAllWorkspaceData,
  createChatSession,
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
  type ChatSessionRecord,
  type SavedFileRecord,
} from './services/workspaceStore';
import {
  ApiRequestError,
  fetchHealthApi,
  fetchServerUsage,
  getErrorCategoryLabel,
  sendChatRequest,
  sendChatStreamRequest,
  type ChatApiResponse,
  type GroundingPayload,
  type LiveDataBundle,
  type UsageInfo,
} from './services/apiClient';
import {
  ensureAnonymousVisitorSession,
  isAnonymousUser,
  isVerifiedAdminUser,
  subscribeToAuth,
} from './services/firebase';
import {
  loadLocalVoicePreferences,
  loadVoicePreferencesFromCloud,
  MadhuVoiceSpeaker,
  saveVoicePreferences,
  splitIntoSpeakableSentences,
  type VoicePlaybackState,
  type VoicePreferences,
} from './services/voiceService';
import type { GeneratedArtifactSpec } from './services/documentGenerator';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Sidebar, type WorkspaceSection } from './components/Sidebar';
import {
  ChatWorkspace,
  type ChatErrorState,
  type UiChatMessage,
} from './components/ChatWorkspace';
import { PdfToolsView } from './components/PdfToolsView';
import { ImageCreatorView } from './components/ImageCreatorView';
import { SavedFilesView } from './components/SavedFilesView';
import { DailyDiscoveriesView } from './components/DailyDiscoveriesView';
import { RbiLatestNewsView } from './components/RbiLatestNewsView';
import { AdminPortalView } from './components/AdminPortalView';
import { SuggestionsFeedbackView } from './components/SuggestionsFeedbackView';
import { SettingsAndAdminView } from './components/SettingsAndAdminView';

interface SendMessageParams {
  prompt: string;
  files: File[];
  mode: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
  editIndex?: number;
}

interface AuthUserSummary {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
  isAdmin: boolean;
}

function MainApp() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('madhu_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [preferredLanguage, setPreferredLanguage] = useState(() => {
    return localStorage.getItem('madhu_lang') || 'Auto';
  });
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/');
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [chats, setChats] = useState<ChatSessionRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [savedFiles, setSavedFiles] = useState<SavedFileRecord[]>([]);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(10);
  const [usage, setUsage] = useState<UsageInfo | null>(null);

  const [authUser, setAuthUser] = useState<AuthUserSummary | null>(null);
  const [voicePrefs, setVoicePrefs] = useState<VoicePreferences>(() =>
    loadLocalVoicePreferences()
  );
  const [playbackState, setPlaybackState] = useState<VoicePlaybackState>({
    messageId: null,
    status: 'idle',
    sentences: [],
    activeSentenceIndex: -1,
    error: null,
  });

  const [loading, setLoading] = useState(false);
  const [streamingStage, setStreamingStage] = useState<string | null>(null);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [chatError, setChatError] = useState<ChatErrorState | null>(null);
  const [clearInputSignal, setClearInputSignal] = useState(0);
  const [pendingTopicPrompt, setPendingTopicPrompt] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const lastFailedParamsRef = useRef<SendMessageParams | null>(null);
  const voiceSpeakerRef = useRef<MadhuVoiceSpeaker | null>(null);
  const voicePrefsRef = useRef<VoicePreferences>(voicePrefs);

  useEffect(() => {
    voicePrefsRef.current = voicePrefs;
  }, [voicePrefs]);

  useEffect(() => {
    const speaker = new MadhuVoiceSpeaker((next) => setPlaybackState(next));
    voiceSpeakerRef.current = speaker;
    return () => {
      speaker.stop();
      voiceSpeakerRef.current = null;
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('madhu_theme', theme);
  }, [theme]);

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const isInspectCombo =
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && (key === 'i' || key === 'j' || key === 'c')) ||
        (e.metaKey && e.altKey && (key === 'i' || key === 'j' || key === 'c')) ||
        ((e.ctrlKey || e.metaKey) && key === 'u');

      if (isInspectCombo) {
        e.preventDefault();
      }
    };

    document.addEventListener('contextmenu', handleContextMenu, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('contextmenu', handleContextMenu, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  const refreshUsage = useCallback(async () => {
    try {
      const u = await fetchServerUsage();
      setUsage(u);
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setIsAdminRoute(
        window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/')
      );
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openAdminPortal = useCallback(() => {
    const target = authUser?.isAdmin ? '/admin' : '/admin/login';
    if (typeof window !== 'undefined' && window.location.pathname !== target) {
      window.history.pushState({}, '', target);
    }
    setIsAdminRoute(true);
  }, [authUser?.isAdmin]);

  const handleAdminRouteSync = useCallback((target: '/admin' | '/admin/login') => {
    if (typeof window !== 'undefined' && window.location.pathname !== target) {
      window.history.replaceState({}, '', target);
    }
  }, []);

  const closeAdminPortal = useCallback(() => {
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) {
      window.history.pushState({}, '', '/');
    }
    setIsAdminRoute(false);
    void refreshUsage();
  }, [refreshUsage]);

  useEffect(() => {
    const unsubscribe = subscribeToAuth((user) => {
      if (user && !isAnonymousUser(user)) {
        setAuthUser({
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          emailVerified: user.emailVerified,
          isAdmin: isVerifiedAdminUser(user),
        });
        void loadVoicePreferencesFromCloud().then((merged) => {
          setVoicePrefs(merged);
        });
      } else {
        setAuthUser(null);
      }
      void refreshUsage();
    });
    return unsubscribe;
  }, [refreshUsage]);

  useEffect(() => {
    let active = true;
    void (async () => {
      // Silently establish background anonymous visitor session for public users (no login UI)
      if (!isAdminRoute) {
        await ensureAnonymousVisitorSession();
      }
      const [loadedChats, loadedFiles] = await Promise.all([
        listWorkspaceChats(),
        listSavedFiles(),
      ]);
      if (!active) return;
      setChats(loadedChats);
      setSavedFiles(loadedFiles);
      await refreshUsage();
    })();

    void fetchHealthApi()
      .then((health) => {
        if (active && health.maxFileSizeMb) {
          setMaxFileSizeMb(health.maxFileSizeMb);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [isAdminRoute, refreshUsage]);

  const handleToggleTheme = (next: 'dark' | 'light') => {
    setTheme(next);
  };

  const handleChangeLanguage = (lang: string) => {
    setPreferredLanguage(lang);
    localStorage.setItem('madhu_lang', lang);
  };

  const handleUpdateVoicePrefs = useCallback((next: VoicePreferences) => {
    setVoicePrefs(next);
    if (!next.voiceOutputEnabled) {
      voiceSpeakerRef.current?.stop();
    }
    void saveVoicePreferences(next);
  }, []);

  const handleToggleVoiceMode = useCallback(() => {
    const nextEnabled = !voicePrefsRef.current.voiceOutputEnabled;
    const updated: VoicePreferences = {
      ...voicePrefsRef.current,
      voiceOutputEnabled: nextEnabled,
      autoReadResponses: true,
    };
    setVoicePrefs(updated);
    if (!nextEnabled) {
      voiceSpeakerRef.current?.stop();
    }
    void saveVoicePreferences(updated);
  }, []);

  const handleSpeakMessage = useCallback((msgId: string, text: string) => {
    voiceSpeakerRef.current?.startMessage(msgId, text, voicePrefsRef.current, false);
  }, []);

  const handlePauseSpeech = useCallback(() => {
    voiceSpeakerRef.current?.pause();
  }, []);

  const handleResumeSpeech = useCallback(() => {
    voiceSpeakerRef.current?.resume();
  }, []);

  const handleStopSpeech = useCallback(() => {
    voiceSpeakerRef.current?.stop();
  }, []);

  const handleClearLocalData = () => {
    voiceSpeakerRef.current?.stop();
    clearAllWorkspaceData();
    setChats([]);
    setActiveChatId(null);
    setMessages([]);
    setSavedFiles([]);
    setChatError(null);
    lastFailedParamsRef.current = null;
  };

  const handleNewChat = () => {
    voiceSpeakerRef.current?.stop();
    setActiveSection('chat');
    setActiveChatId(null);
    setMessages([]);
    setChatError(null);
    lastFailedParamsRef.current = null;
  };

  const handleSelectChat = async (chatId: string) => {
    voiceSpeakerRef.current?.stop();
    setActiveSection('chat');
    setActiveChatId(chatId);
    setChatError(null);
    lastFailedParamsRef.current = null;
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
          let parsedGrounding: GroundingPayload | undefined;
          if (m.groundingJson) {
            try {
              parsedGrounding = JSON.parse(m.groundingJson) as GroundingPayload;
            } catch {
              parsedGrounding = undefined;
            }
          }
          let parsedLiveData: LiveDataBundle | undefined;
          if (m.liveDataJson) {
            try {
              parsedLiveData = JSON.parse(m.liveDataJson) as LiveDataBundle;
            } catch {
              parsedLiveData = undefined;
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
            toolNotice: m.toolNotice,
            grounding: parsedGrounding,
            liveData: parsedLiveData,
            createdAtMs: m.createdAtMs,
          };
        })
      );
    } catch (err) {
      setChatError({
        message: err instanceof Error ? err.message : 'Unable to load chat messages.',
        retryable: false,
        canRetry: false,
      });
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
    async (params: SendMessageParams): Promise<boolean> => {
      if (inFlightRef.current) {
        return false;
      }
      inFlightRef.current = true;
      setChatError(null);
      setLoading(true);
      setStreamingStage('Routing your request...');
      setStreamingMessageId(null);
      voiceSpeakerRef.current?.stop();

      const controller = new AbortController();
      abortRef.current = controller;

      const previousMessagesSnapshot = [...messages];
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

      const continuePrevMsg =
        isContinue && workingMessages[workingMessages.length - 1]?.role === 'assistant'
          ? workingMessages[workingMessages.length - 1]
          : null;
      const assistantMsgId = continuePrevMsg ? continuePrevMsg.id : makeSafeId('msg');
      const continuePrefix = continuePrevMsg ? `${continuePrevMsg.content}\n\n` : '';

      let streamedText = '';
      let streamBubbleMounted = false;
      let progressiveVoiceStarted = false;
      let spokenSentenceCount = 0;

      try {
        const historyPayload = workingMessages.slice(-10).map((m) => ({
          role: m.role,
          content: m.content,
        }));

        const requestIdempotencyKey = makeSafeId('req');
        let res: ChatApiResponse;
        try {
          res = await sendChatStreamRequest({
            prompt: userMsg.content,
            history: historyPayload,
            files: params.files,
            mode: params.mode,
            preferredLanguage,
            actionType: params.actionType,
            idempotencyKey: requestIdempotencyKey,
            signal: controller.signal,
            onStatus: (stage) => {
              setStreamingStage(stage);
            },
            onChunk: (delta) => {
              streamedText += delta;
              if (!streamBubbleMounted) {
                streamBubbleMounted = true;
                setStreamingMessageId(assistantMsgId);
              }

              setMessages(() => {
                if (continuePrevMsg) {
                  return [
                    ...workingMessages.slice(0, -1),
                    {
                      ...continuePrevMsg,
                      content: `${continuePrefix}${streamedText}`,
                    },
                  ];
                }
                const draftAssistant: UiChatMessage = {
                  id: assistantMsgId,
                  role: 'assistant',
                  content: streamedText,
                  taskType: params.mode || 'chat',
                  taskLabel: 'Streaming',
                  feedback: 'none',
                  artifactType: 'none',
                  createdAtMs: Date.now(),
                };
                return [...workingMessages, draftAssistant];
              });

              const currentVoice = voicePrefsRef.current;
              if (
                currentVoice.voiceOutputEnabled &&
                currentVoice.autoReadResponses &&
                !isContinue
              ) {
                const segs = splitIntoSpeakableSentences(streamedText);
                const endsCleanly = /[.!?।\n]\s*$/.test(streamedText);
                const readyCount = endsCleanly ? segs.length : Math.max(0, segs.length - 1);
                if (readyCount > spokenSentenceCount) {
                  const newlyCompleted = segs.slice(spokenSentenceCount, readyCount);
                  spokenSentenceCount = readyCount;
                  if (!progressiveVoiceStarted) {
                    progressiveVoiceStarted = true;
                    voiceSpeakerRef.current?.startMessage(
                      assistantMsgId,
                      newlyCompleted.join(' '),
                      currentVoice,
                      true
                    );
                  } else {
                    voiceSpeakerRef.current?.appendStreamingSentences(
                      assistantMsgId,
                      newlyCompleted
                    );
                  }
                }
              }
            },
          });
        } catch (streamErr) {
          const isAbort = (streamErr as Error).name === 'AbortError';
          const isApiErr = streamErr instanceof ApiRequestError;
          const isNonRetryableGate =
            isApiErr &&
            (streamErr.status === 400 ||
              streamErr.status === 401 ||
              streamErr.status === 403 ||
              (streamErr.status === 429 &&
                (streamErr.errorCode === 'PUBLIC_QUOTA_EXCEEDED' ||
                  streamErr.errorCode === 'DUPLICATE_REQUEST')));

          // Automatically fall back ONCE to standard non-streaming request if streaming failed before sending content
          if (!isAbort && !streamBubbleMounted && !isNonRetryableGate) {
            setStreamingStage('Switching to standard response mode...');
            res = await sendChatRequest({
              prompt: userMsg.content,
              history: historyPayload,
              files: params.files,
              mode: params.mode,
              preferredLanguage,
              actionType: params.actionType,
              isStreamFallback: true,
              idempotencyKey: requestIdempotencyKey,
              signal: controller.signal,
            });
          } else {
            throw streamErr;
          }
        }

        setUsage(res.usage);
        lastFailedParamsRef.current = null;

        const assistantMsg: UiChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: res.replyMarkdown,
          taskType: res.taskType,
          taskLabel: res.taskLabel,
          feedback: 'none',
          artifactType: res.artifact ? res.artifact.type : res.generatedImage ? 'image' : 'none',
          artifactName: res.artifact ? res.artifact.filename : undefined,
          artifact: res.artifact,
          generatedImage: res.generatedImage,
          toolNotice: res.toolNotice,
          clarificationRequested: res.clarificationRequested,
          modelMeta: res.modelMeta,
          grounding: res.grounding,
          liveData: res.liveData,
          timing: res.timing,
          createdAtMs: Date.now(),
        };

        let nextMessages: UiChatMessage[];
        if (continuePrevMsg) {
          const mergedContent = `${continuePrefix}${res.replyMarkdown}`;
          nextMessages = [
            ...workingMessages.slice(0, -1),
            {
              ...continuePrevMsg,
              content: mergedContent,
              modelMeta: res.modelMeta ?? continuePrevMsg.modelMeta,
              grounding: res.grounding ?? continuePrevMsg.grounding,
              liveData: res.liveData ?? continuePrevMsg.liveData,
              toolNotice: res.toolNotice ?? continuePrevMsg.toolNotice,
              timing: res.timing ?? continuePrevMsg.timing,
            },
          ];
        } else {
          nextMessages = [...workingMessages, assistantMsg];
        }
        setMessages(nextMessages);

        // Finalize or start voice read-aloud if Voice Mode is enabled
        const finalVoice = voicePrefsRef.current;
        if (finalVoice.voiceOutputEnabled && finalVoice.autoReadResponses && res.replyMarkdown) {
          if (progressiveVoiceStarted && !isContinue) {
            const finalSegs = splitIntoSpeakableSentences(res.replyMarkdown);
            if (finalSegs.length > spokenSentenceCount) {
              voiceSpeakerRef.current?.appendStreamingSentences(
                assistantMsgId,
                finalSegs.slice(spokenSentenceCount)
              );
            }
            voiceSpeakerRef.current?.finishStreaming(assistantMsgId);
          } else {
            voiceSpeakerRef.current?.startMessage(
              assistantMsgId,
              res.replyMarkdown,
              finalVoice,
              false
            );
          }
        }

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
        const groundingJson = res.grounding ? JSON.stringify(res.grounding) : undefined;
        const liveDataJson = res.liveData ? JSON.stringify(res.liveData) : undefined;
        await saveChatMessage({
          id: assistantMsg.id,
          chatId: currentCid,
          role: 'assistant',
          content: continuePrevMsg ? `${continuePrefix}${res.replyMarkdown}` : assistantMsg.content,
          taskType: assistantMsg.taskType,
          taskLabel: assistantMsg.taskLabel,
          feedback: 'none',
          artifactType: assistantMsg.artifactType,
          artifactName: assistantMsg.artifactName,
          artifactData: artifactJson,
          groundingJson,
          liveDataJson,
          toolNotice: res.toolNotice,
        });

        setClearInputSignal((n) => n + 1);
        return true;
      } catch (err) {
        if (progressiveVoiceStarted) {
          voiceSpeakerRef.current?.stop();
        }
        if (streamBubbleMounted && streamedText.trim().length > 0 && !continuePrevMsg) {
          // Preserve partial streamed text on screen instead of blanking chat; retry replaces this failed turn cleanly
          setMessages([
            ...workingMessages,
            {
              id: assistantMsgId,
              role: 'assistant',
              content: streamedText,
              taskType: params.mode || 'chat',
              taskLabel: 'Interrupted Stream',
              feedback: 'none',
              artifactType: 'none',
              toolNotice: 'Streaming was interrupted before completion. Click Retry below to complete this answer.',
              createdAtMs: Date.now(),
            },
          ]);
          lastFailedParamsRef.current =
            params.actionType === 'regenerate'
              ? { ...params, actionType: 'regenerate' }
              : {
                  ...params,
                  actionType: 'normal',
                  editIndex: baseMessages.length,
                };
        } else {
          setMessages(previousMessagesSnapshot);
          lastFailedParamsRef.current = params;
        }

        if ((err as Error).name !== 'AbortError') {
          const isApiErr = err instanceof ApiRequestError;
          const errorCode = isApiErr ? err.errorCode : 'UNKNOWN';
          setChatError({
            message:
              err instanceof Error
                ? err.message
                : 'The AI model is temporarily busy. Please try again in a few seconds.',
            errorCode,
            errorCategory: getErrorCategoryLabel(errorCode),
            retryable: isApiErr ? err.retryable : true,
            canRetry: isApiErr ? err.retryable : true,
          });
          if (isApiErr && (err.errorCode === 'PUBLIC_QUOTA_EXCEEDED' || err.errorCode === 'VISITOR_BLOCKED')) {
            void refreshUsage();
          }
        }
        return false;
      } finally {
        setLoading(false);
        setStreamingStage(null);
        setStreamingMessageId(null);
        abortRef.current = null;
        inFlightRef.current = false;
      }
    },
    [activeChatId, messages, preferredLanguage]
  );

  useEffect(() => {
    if (
      activeSection === 'chat' &&
      pendingTopicPrompt &&
      messages.length === 0 &&
      !activeChatId &&
      !inFlightRef.current
    ) {
      const promptToRun = pendingTopicPrompt;
      setPendingTopicPrompt(null);
      void handleSendMessage({
        prompt: promptToRun,
        files: [],
        mode: 'auto',
        actionType: 'normal',
      });
    }
  }, [activeChatId, activeSection, handleSendMessage, messages.length, pendingTopicPrompt]);

  const handleRetryLastRequest = useCallback(async () => {
    const failed = lastFailedParamsRef.current;
    if (!failed || inFlightRef.current) return;
    await handleSendMessage(failed);
  }, [handleSendMessage]);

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

  const activeChatSaved = Boolean(chats.find((c) => c.id === activeChatId)?.isSaved);

  const sectionTitleMap: Record<WorkspaceSection, string> = {
    chat: 'Assistant',
    daily_discoveries: 'Daily Discoveries',
    rbi_news: 'RBI Latest News',
    writing: 'Writing Studio',
    excel: 'Excel Expert',
    reports: 'Reports',
    pdf_tools: 'PDF Tools',
    image_creator: 'Image Creator',
    saved_files: 'Saved Documents',
    suggestions: 'Suggestions',
    settings: 'Settings',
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

  if (isAdminRoute) {
    return (
      <AdminPortalView
        onBackToApp={closeAdminPortal}
        onRouteChange={handleAdminRouteSync}
        onAuthChanged={() => {
          void refreshUsage();
        }}
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex madhu-cyber-canvas text-neutral-900 dark:text-neutral-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={(sec) => {
          setActiveSection(sec);
          if (sec === 'writing' || sec === 'excel' || sec === 'reports') {
            setActiveChatId(null);
            setMessages([]);
            setChatError(null);
            lastFailedParamsRef.current = null;
          }
        }}
        onOpenAdminPortal={openAdminPortal}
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
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-neutral-200 dark:border-white/10 madhu-glass flex items-center justify-between gap-4 relative z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/10"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm font-medium truncate">
              <span
                className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(34,197,94,0.85)] shrink-0"
                aria-hidden="true"
              />
              <span className="font-bold tracking-tight text-neutral-900 dark:text-white whitespace-nowrap font-display">
                Madhu
              </span>
              <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">
                /
              </span>
              <span className="text-neutral-500 dark:text-neutral-400 truncate">
                {sectionTitleMap[activeSection]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {usage && (
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className={`hidden sm:inline-flex items-center text-xs tabular-nums whitespace-nowrap transition-colors ${
                  usage.unlimited || usage.isAdmin
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : usage.remainingDaily <= 0
                      ? 'text-red-600 dark:text-red-400 font-semibold'
                      : usage.remainingDaily <= 3
                        ? 'text-red-500 dark:text-red-300 font-medium'
                        : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                }`}
              >
                {usage.unlimited || usage.isAdmin
                  ? 'Unlimited (Admin)'
                  : `Used: ${usage.dailyUsed} / ${usage.dailyLimit} · Remaining: ${usage.remainingDaily}`}
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleVoiceMode}
              aria-label={voicePrefs.voiceOutputEnabled ? 'Disable voice mode' : 'Enable voice mode'}
              title={
                voicePrefs.voiceOutputEnabled
                  ? 'Voice Mode On (Auto-reads replies aloud)'
                  : 'Text Mode (Click to enable Voice Mode)'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                voicePrefs.voiceOutputEnabled
                  ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-neutral-200 dark:border-white/12 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5'
              }`}
            >
              {voicePrefs.voiceOutputEnabled ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
              <span className="hidden md:inline">
                {voicePrefs.voiceOutputEnabled ? 'Voice On' : 'Voice Off'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleToggleTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle color theme"
              className="p-2 rounded-lg border border-neutral-200 dark:border-white/12 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-red-400" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {isChatMode && (
          <ChatWorkspace
            messages={messages}
            loading={loading}
            streamingStage={streamingStage}
            streamingMessageId={streamingMessageId}
            error={chatError}
            activePreset={chatPreset}
            preferredLanguage={preferredLanguage}
            isSavedChat={activeChatSaved}
            clearInputSignal={clearInputSignal}
            usage={usage}
            voicePrefs={voicePrefs}
            playbackState={playbackState}
            onToggleVoiceMode={handleToggleVoiceMode}
            onSpeakMessage={handleSpeakMessage}
            onPauseSpeech={handlePauseSpeech}
            onResumeSpeech={handleResumeSpeech}
            onStopSpeech={handleStopSpeech}
            onSendMessage={handleSendMessage}
            onRetryLastRequest={handleRetryLastRequest}
            onDismissError={() => setChatError(null)}
            onCancelGeneration={() => {
              abortRef.current?.abort();
              voiceSpeakerRef.current?.stop();
              setLoading(false);
              setStreamingStage(null);
              setStreamingMessageId(null);
              inFlightRef.current = false;
            }}
            onFeedback={handleFeedback}
            onToggleSaveChat={handleToggleSaveChat}
            onNavigateSection={setActiveSection}
            onSaveArtifactToFiles={handleSaveArtifactToFiles}
          />
        )}

        {activeSection === 'daily_discoveries' && (
          <DailyDiscoveriesView
            isAdmin={Boolean(authUser?.isAdmin)}
            onAskAboutTopic={(topicPrompt) => {
              voiceSpeakerRef.current?.stop();
              setActiveChatId(null);
              setMessages([]);
              setChatError(null);
              lastFailedParamsRef.current = null;
              setPendingTopicPrompt(topicPrompt);
              setActiveSection('chat');
            }}
          />
        )}

        {activeSection === 'rbi_news' && (
          <RbiLatestNewsView
            onAskAboutNotice={(noticePrompt) => {
              voiceSpeakerRef.current?.stop();
              setActiveChatId(null);
              setMessages([]);
              setChatError(null);
              lastFailedParamsRef.current = null;
              setPendingTopicPrompt(noticePrompt);
              setActiveSection('chat');
            }}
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

        {activeSection === 'image_creator' && <ImageCreatorView allowImageGen={true} />}

        {activeSection === 'saved_files' && (
          <SavedFilesView files={savedFiles} onDeleteFile={handleDeleteSavedFile} />
        )}

        {activeSection === 'suggestions' && (
          <SuggestionsFeedbackView
            isAuthenticated={Boolean(authUser)}
            isVerifiedAdmin={Boolean(authUser?.isAdmin)}
            userEmail={authUser?.email ?? null}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsAndAdminView
            theme={theme}
            onToggleTheme={handleToggleTheme}
            preferredLanguage={preferredLanguage}
            onChangeLanguage={handleChangeLanguage}
            voicePrefs={voicePrefs}
            onUpdateVoicePrefs={handleUpdateVoicePrefs}
            usage={usage}
            maxFileSizeMb={maxFileSizeMb}
            onClearLocalData={handleClearLocalData}
            onOpenAdminPortal={openAdminPortal}
            authUser={authUser}
          />
        )}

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
