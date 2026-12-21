import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Send,
  Paperclip,
  Image as ImageIcon,
  Mic,
  MicOff,
  Square,
  Copy,
  Check,
  RotateCcw,
  Pencil,
  FastForward,
  ThumbsUp,
  ThumbsDown,
  Bookmark,
  Download,
  Languages,
  X,
  FileText,
  FileEdit,
  Sparkles,
  Table2,
  Code2,
  BookOpen,
  Lightbulb,
  PenLine,
  CloudSun,
  Landmark,
  AlertCircle,
  AlertTriangle,
  Volume2,
  VolumeX,
  Play,
  Pause,
  SlidersHorizontal,
} from 'lucide-react';
import {
  downloadDocx,
  downloadPdfFromMarkdown,
  downloadPptx,
  downloadTxt,
  downloadXlsx,
  type GeneratedArtifactSpec,
} from '../services/documentGenerator';
import { compressImageFile } from '../services/imageCompression';
import {
  translateResponseApi,
  type GeneratedImagePayload,
  type GroundingPayload,
  type LiveDataBundle,
  type ModelExecutionMeta,
  type ResponseTimingMeta,
  type UsageInfo,
} from '../services/apiClient';
import {
  transcribeAudioBlobOnServer,
  type VoicePlaybackState,
  type VoicePreferences,
} from '../services/voiceService';
import { GroundingFooterView, LiveCardsBundleView } from './LiveCards';
import type { WorkspaceSection } from './Sidebar';

export interface UiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  taskType: string;
  taskLabel: string;
  feedback: 'none' | 'up' | 'down';
  artifactType: 'none' | 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'txt' | 'image';
  artifactName?: string;
  artifact?: GeneratedArtifactSpec;
  generatedImage?: GeneratedImagePayload;
  toolNotice?: string;
  clarificationRequested?: boolean;
  modelMeta?: ModelExecutionMeta;
  grounding?: GroundingPayload;
  liveData?: LiveDataBundle;
  timing?: ResponseTimingMeta;
  attachments?: Array<{ filename: string; summaryInfo: string }>;
  createdAtMs: number;
}

export interface ChatErrorState {
  message: string;
  errorCode?: string;
  errorCategory?: string;
  retryable: boolean;
  canRetry: boolean;
}

interface ChatWorkspaceProps {
  messages: UiChatMessage[];
  loading: boolean;
  streamingStage: string | null;
  streamingMessageId: string | null;
  error: ChatErrorState | null;
  activePreset: 'chat' | 'writing' | 'excel' | 'reports';
  preferredLanguage: string;
  isSavedChat: boolean;
  clearInputSignal: number;
  usage: UsageInfo | null;
  voicePrefs: VoicePreferences;
  playbackState: VoicePlaybackState;
  onToggleVoiceMode: () => void;
  onSpeakMessage: (msgId: string, text: string) => void;
  onPauseSpeech: () => void;
  onResumeSpeech: () => void;
  onStopSpeech: () => void;
  onSendMessage: (params: {
    prompt: string;
    files: File[];
    mode: string;
    actionType?: 'normal' | 'continue' | 'regenerate';
    editIndex?: number;
  }) => Promise<boolean>;
  onRetryLastRequest: () => Promise<void>;
  onDismissError: () => void;
  onCancelGeneration: () => void;
  onFeedback: (messageId: string, rating: 'up' | 'down') => void;
  onToggleSaveChat: () => void;
  onNavigateSection: (section: WorkspaceSection) => void;
  onSaveArtifactToFiles: (artifact: GeneratedArtifactSpec, summary: string) => Promise<void>;
}

const EMBLEM_SRC = '/src/assets/images/madhu_assistant_emblem_1797312776288.jpg';

const SHORTCUTS: Array<{
  title: string;
  subtitle: string;
  prompt: string;
  icon: React.ReactNode;
  actionSection?: WorkspaceSection;
}> = [
  {
    title: 'Writing & Correction',
    subtitle: 'Fix grammar, rewrite emails & WhatsApp replies',
    prompt: 'Correct and polish this into a professional email: "Hi sir i am sending the monthly report today evening please check and tell me if any changes needed."',
    icon: <PenLine className="w-4 h-4 text-indigo-500" />,
  },
  {
    title: 'Language Translation',
    subtitle: 'Tamil, Hindi, Telugu, Malayalam & English',
    prompt: 'Translate the following into natural, polite Tamil and provide both formal and conversational versions: "Please share the updated invoice before 5 PM today."',
    icon: <Languages className="w-4 h-4 text-violet-500" />,
  },
  {
    title: 'Excel Expert',
    subtitle: 'Formulas, XLOOKUP, TAT & error debugging',
    prompt: 'Give me an Excel formula to calculate Turnaround Time (TAT) in hours between Start DateTime in A2 and End DateTime in B2, excluding weekends, with sample data and expected output.',
    icon: <Table2 className="w-4 h-4 text-indigo-500" />,
  },
  {
    title: 'Problem Solver',
    subtitle: 'Root cause analysis & step-by-step solutions',
    prompt: 'I have a problem with my website login failing intermittently after deployment. Analyze possible root causes, diagnostic steps, and prevention risks.',
    icon: <Lightbulb className="w-4 h-4 text-indigo-500" />,
  },
  {
    title: 'Coding Assistant',
    subtitle: 'HTML, React, TypeScript, Python & SQL',
    prompt: 'Write a clean, parameterized SQL query and TypeScript helper to paginate orders by created_at without missing rows.',
    icon: <Code2 className="w-4 h-4 text-violet-500" />,
  },
  {
    title: 'Weather & Forecast',
    subtitle: 'Live temperature, rain probability & advisories',
    prompt: 'What is the weather in Chennai now?',
    icon: <CloudSun className="w-4 h-4 text-violet-500" />,
  },
  {
    title: 'RBI Latest News',
    subtitle: 'Official RBI press releases & notifications',
    prompt: '',
    icon: <Landmark className="w-4 h-4 text-indigo-500" />,
    actionSection: 'rbi_news',
  },
];

const PRESET_BANNERS: Record<
  'writing' | 'excel' | 'reports',
  { title: string; subtitle: string; starters: string[] }
> = {
  writing: {
    title: 'Writing & Communication Studio',
    subtitle: 'Grammar correction, tone rewriting, WhatsApp & email drafts, resumes, and cover letters.',
    starters: [
      'Rewrite this message politely for a client on WhatsApp: "Payment is delayed since 5 days send today."',
      'Create a downloadable Word (.docx) cover letter for a Senior Operations Analyst role.',
      'Proofread and tighten this executive paragraph while preserving the original meaning.',
    ],
  },
  excel: {
    title: 'Excel Expert & Workbook Generator',
    subtitle: 'Formulas (XLOOKUP, SUMIF, INDEX MATCH, FILTER), troubleshooting, spreadsheet analysis, and real XLSX export.',
    starters: [
      'Create a downloadable Excel (.xlsx) monthly expense tracker with SUMIF and variance formulas.',
      'Explain why my VLOOKUP returns #N/A and show how XLOOKUP fixes it with sample data.',
      'Write a dynamic FILTER + UNIQUE formula to extract active regional accounts.',
    ],
  },
  reports: {
    title: 'Business Report & Presentation Builder',
    subtitle: 'Structured monthly reports, meeting minutes, executive summaries, DOCX & PPTX exports.',
    starters: [
      'Prepare a structured monthly sales performance report with KPI tables and next steps.',
      'Convert messy meeting notes into formal Meeting Minutes with owners and deadlines.',
      'Create a downloadable Word (.docx) project proposal for a cloud migration.',
    ],
  },
};

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  messages,
  loading,
  streamingStage,
  streamingMessageId,
  error,
  activePreset,
  preferredLanguage,
  isSavedChat,
  clearInputSignal,
  usage,
  voicePrefs,
  playbackState,
  onToggleVoiceMode,
  onSpeakMessage,
  onPauseSpeech,
  onResumeSpeech,
  onStopSpeech,
  onSendMessage,
  onRetryLastRequest,
  onDismissError,
  onCancelGeneration,
  onFeedback,
  onToggleSaveChat,
  onNavigateSection,
  onSaveArtifactToFiles,
}) => {
  const isUnlimited = Boolean(usage?.unlimited || usage?.isAdmin || usage?.limitEnabled === false);
  const dailyLimit = usage?.dailyLimit ?? 15;
  const dailyUsed = usage?.dailyUsed ?? 0;
  const remainingDaily = usage?.remainingDaily ?? Math.max(0, dailyLimit - dailyUsed);
  const isVisitorBlocked = Boolean(usage?.blocked && !isUnlimited);
  const isQuotaExceeded = !isUnlimited && (isVisitorBlocked || remainingDaily <= 0);
  const isQuotaWarning = !isUnlimited && !isQuotaExceeded && remainingDaily > 0 && remainingDaily <= 3;
  const LIMIT_REACHED_MESSAGE =
    dailyLimit === 15
      ? 'You have reached your daily AI usage limit of 15 requests. Your usage will reset at midnight. Please come back tomorrow.'
      : `You have reached your daily AI usage limit of ${dailyLimit} requests. Your usage will reset at midnight. Please come back tomorrow.`;
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [listening, setListening] = useState(false);
  const [transcribingAudio, setTranscribingAudio] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState<string | null>(null);
  const [detectedVoiceLang, setDetectedVoiceLang] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [translatedOverrides, setTranslatedOverrides] = useState<Record<string, { lang: string; text: string }>>({});
  const [emblemError, setEmblemError] = useState(false);
  const [savingFileId, setSavingFileId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const mediaRecorderRef = useRef<{ stop: () => void; stream: MediaStream } | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, loading]);

  useEffect(() => {
    if (clearInputSignal > 0) {
      setInput('');
      setFiles([]);
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  }, [clearInputSignal]);

  const handleAttachFiles = async (selected: FileList | null) => {
    if (!selected) return;
    const next: File[] = [...files];
    for (const rawFile of Array.from(selected)) {
      if (next.length >= 3) break;
      if (rawFile.size > 10 * 1024 * 1024) {
        setVoiceError(`"${rawFile.name}" exceeds the 10 MB upload limit.`);
        continue;
      }
      const processed = rawFile.type.startsWith('image/')
        ? await compressImageFile(rawFile)
        : rawFile;
      next.push(processed);
    }
    setFiles(next);
  };

  const startAudioClipRecorder = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('Microphone recording is not supported in this browser. Please type your message.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaRecorderRef.current = null;
        setListening(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 400) {
          setVoiceError('No clear speech captured. Please hold or speak a bit longer.');
          return;
        }
        setTranscribingAudio(true);
        try {
          const res = await transcribeAudioBlobOnServer(blob, voicePrefs.voiceLanguage);
          if (res.transcript) {
            setVoiceDraft((prev) => (prev ? `${prev} ${res.transcript}` : res.transcript));
            setDetectedVoiceLang(res.detectedLanguage);
          } else {
            setVoiceError('Could not recognize speech clearly. Please try again.');
          }
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : 'Unable to transcribe audio right now.');
        } finally {
          setTranscribingAudio(false);
        }
      };
      mediaRecorderRef.current = { stop: () => recorder.stop(), stream };
      setListening(true);
      recorder.start();
    } catch (err) {
      setListening(false);
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setVoiceError('Microphone permission denied. Allow microphone access in your browser settings.');
      } else {
        setVoiceError('Unable to access your microphone. Please check device permissions.');
      }
    }
  };

  const handleVoiceToggle = async (preferSmartAudio = false) => {
    setVoiceError(null);
    if (!voicePrefs.voiceInputEnabled) {
      setVoiceError('Voice input is currently turned off in Settings.');
      return;
    }

    if (listening) {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.stop();
      }
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (e: { error?: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (e: { error?: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
    };

    const SpeechCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
    // Use MediaRecorder -> Gemini STT for multi-language auto-detection or browsers lacking SpeechRecognition
    if (preferSmartAudio || !SpeechCtor) {
      await startAudioClipRecorder();
      return;
    }

    const preferredSpeechLang =
      voicePrefs.voiceLanguage && voicePrefs.voiceLanguage !== 'auto'
        ? voicePrefs.voiceLanguage
        : typeof navigator !== 'undefined' && navigator.language
          ? navigator.language
          : 'en-IN';

    const recognition = new SpeechCtor();
    recognition.lang = preferredSpeechLang;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const piece = event.results[i]?.[0]?.transcript || '';
        if (piece) parts.push(piece);
      }
      const transcript = parts.join(' ').trim();
      if (transcript) {
        setVoiceDraft(transcript);
        setDetectedVoiceLang(preferredSpeechLang);
      }
    };
    recognition.onerror = (ev) => {
      setListening(false);
      if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
        setVoiceError('Microphone permission denied. Please enable mic access in browser settings.');
      } else {
        setVoiceError('Could not capture voice cleanly. You can also try Multi-Lang Audio Record.');
      }
    };
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const handleSubmitVoiceDraft = async () => {
    const clean = (voiceDraft || '').trim();
    if (!clean || loading) return;
    setVoiceDraft(null);
    setDetectedVoiceLang(null);
    await onSendMessage({
      prompt: clean,
      files: [...files],
      mode: activePreset === 'chat' ? 'auto' : activePreset === 'reports' ? 'report' : activePreset,
      actionType: 'normal',
    });
    setFiles([]);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (loading || submitLockRef.current || isQuotaExceeded) return;
    if (!input.trim() && files.length === 0) return;

    const currentPrompt = input.trim();
    const currentFiles = [...files];
    submitLockRef.current = true;
    setVoiceError(null);

    try {
      const ok = await onSendMessage({
        prompt: currentPrompt,
        files: currentFiles,
        mode: activePreset === 'chat' ? 'auto' : activePreset === 'reports' ? 'report' : activePreset,
        actionType: 'normal',
      });
      if (ok) {
        setInput('');
        setFiles([]);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleTranslateMessage = async (msgId: string, content: string, targetLanguage: string) => {
    if (!targetLanguage) return;
    setTranslatingId(msgId);
    setVoiceError(null);
    try {
      const res = await translateResponseApi({
        text: content,
        targetLanguage,
        tone: 'professional',
      });
      setTranslatedOverrides((prev) => ({
        ...prev,
        [msgId]: { lang: targetLanguage, text: res.translated },
      }));
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Unable to translate this response right now.');
    } finally {
      setTranslatingId(null);
    }
  };

  const renderComposer = () => (
    <form
      onSubmit={handleSubmit}
      className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] shadow-sm focus-within:border-indigo-500 dark:focus-within:border-indigo-500 transition-colors"
    >
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {files.map((f, idx) => (
            <div
              key={`${f.name}-${idx}`}
              className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700"
            >
              <FileText className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="truncate max-w-[180px]">{f.name}</span>
              <span className="text-slate-400 tabular-nums">{(f.size / 1024).toFixed(0)} KB</span>
              <button
                type="button"
                onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                aria-label={`Remove ${f.name}`}
                className="text-slate-400 hover:text-red-500"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {voiceDraft !== null && (
        <div className="mx-3 mt-3 p-3 rounded-xl border border-indigo-300 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-indigo-700 dark:text-indigo-300">
              Recognized Speech (Editable){detectedVoiceLang ? ` · ${detectedVoiceLang}` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                setVoiceDraft(null);
                setDetectedVoiceLang(null);
              }}
              className="text-slate-500 hover:text-red-500"
            >
              Cancel
            </button>
          </div>
          <textarea
            rows={2}
            value={voiceDraft}
            onChange={(e) => setVoiceDraft(e.target.value)}
            className="w-full rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none"
          />
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                const draft = voiceDraft.trim();
                if (draft) setInput((prev) => (prev ? `${prev} ${draft}` : draft));
                setVoiceDraft(null);
                setDetectedVoiceLang(null);
                textareaRef.current?.focus();
              }}
              className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800"
            >
              Move to Prompt Box
            </button>
            <button
              type="button"
              disabled={loading || !voiceDraft.trim()}
              onClick={() => void handleSubmitVoiceDraft()}
              className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-semibold"
            >
              Submit Speech
            </button>
          </div>
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={messages.length === 0 ? 3 : 2}
        value={input}
        readOnly={loading}
        disabled={isQuotaExceeded}
        onChange={(e) => {
          setInput(e.target.value);
          e.target.style.height = 'auto';
          e.target.style.height = `${Math.min(e.target.scrollHeight, 220)}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void handleSubmit();
          }
        }}
        placeholder={
          isQuotaExceeded
            ? LIMIT_REACHED_MESSAGE
            : 'Ask Madhu anything — writing, Tamil translation, Excel, coding, weather, or RBI Latest News...'
        }
        className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm sm:text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1">
        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.docx,.xlsx,.xls,.csv,.txt"
            onChange={(e) => handleAttachFiles(e.target.files)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Upload document (PDF, DOCX, XLSX, CSV, TXT)"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Paperclip className="w-4 h-4" />
            <span className="hidden sm:inline">File</span>
          </button>

          <input
            ref={imageInputRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp"
            onChange={(e) => handleAttachFiles(e.target.files)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            title="Upload image"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <ImageIcon className="w-4 h-4" />
            <span className="hidden sm:inline">Image</span>
          </button>

          {voicePrefs.voiceInputEnabled && (
            <>
              <button
                type="button"
                disabled={transcribingAudio}
                onClick={() => void handleVoiceToggle(false)}
                title="Voice dictation"
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  listening
                    ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span className="hidden sm:inline">
                  {transcribingAudio ? 'Transcribing...' : listening ? 'Stop Mic' : 'Voice'}
                </span>
              </button>

              {!listening && (
                <button
                  type="button"
                  disabled={transcribingAudio}
                  onClick={() => void handleVoiceToggle(true)}
                  title="Record multi-language / mixed speech audio clip"
                  className="hidden md:inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  Auto-Detect Audio
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onToggleVoiceMode}
            title="Toggle automatic Voice Read-Aloud mode"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              voicePrefs.voiceOutputEnabled
                ? 'bg-indigo-600/15 text-indigo-600 dark:text-indigo-300'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {voicePrefs.voiceOutputEnabled ? (
              <Volume2 className="w-4 h-4" />
            ) : (
              <VolumeX className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">
              {voicePrefs.voiceOutputEnabled ? 'Voice On' : 'Text Mode'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigateSection('settings')}
            title="Voice language, speed & voice selection settings"
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {preferredLanguage !== 'Auto' && (
            <span className="hidden md:inline text-xs text-slate-500 dark:text-slate-400">
              Output: {preferredLanguage}
            </span>
          )}
          {loading ? (
            <button
              type="button"
              onClick={onCancelGeneration}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={isQuotaExceeded || (!input.trim() && files.length === 0)}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-indigo-600 text-white text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          )}
        </div>
      </div>

      {/* Daily AI Usage Indicator */}
      {usage && (
        <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          {isUnlimited ? (
            <span className="font-medium text-emerald-600 dark:text-emerald-400">
              {usage.isAdmin ? 'Administrator Access · Unlimited AI Requests' : 'Daily AI Limit Disabled'}
            </span>
          ) : (
            <>
              <span className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                Daily AI Usage · Used: {dailyUsed} / {dailyLimit} · Remaining: {remainingDaily} requests
              </span>
              <span>Resets midnight {usage.resetTimezone || 'Asia/Kolkata'}</span>
            </>
          )}
        </div>
      )}

      {isQuotaWarning && (
        <div className="mx-3 mb-2.5 flex items-start gap-2 rounded-lg border border-amber-300/70 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>
            Only {remainingDaily} AI {remainingDaily === 1 ? 'request' : 'requests'} remaining today. Your usage resets at midnight ({usage?.resetTimezone || 'Asia/Kolkata'}).
          </span>
        </div>
      )}

      {isQuotaExceeded && (
        <div className="mx-3 mb-2.5 flex items-start gap-2 rounded-lg border border-red-300/70 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2.5 text-xs font-medium text-red-800 dark:text-red-200">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
          <span>
            {isVisitorBlocked
              ? 'Your access has been temporarily suspended by an administrator. Please try again later.'
              : LIMIT_REACHED_MESSAGE}
          </span>
        </div>
      )}

      {voiceError && (
        <div className="px-4 pb-2.5 text-xs text-amber-600 dark:text-amber-400">{voiceError}</div>
      )}
    </form>
  );

  if (messages.length === 0) {
    const presetInfo = activePreset !== 'chat' ? PRESET_BANNERS[activePreset] : null;
    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-8">
        <div className="max-w-4xl mx-auto space-y-8">
          {/* Welcome Header */}
          <div className="text-center space-y-3 pt-4">
            <div className="inline-flex items-center justify-center">
              {!emblemError ? (
                <img
                  src={EMBLEM_SRC}
                  alt="Madhu assistant emblem"
                  referrerPolicy="no-referrer"
                  onError={() => setEmblemError(true)}
                  className="w-16 h-16 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shadow-lg"
                />
              ) : (
                <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white text-2xl font-bold">
                  M
                </div>
              )}
            </div>
            <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              {presetInfo ? presetInfo.title : "Hello! I'm Madhu. How can I help you today?"}
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 max-w-2xl mx-auto">
              {presetInfo
                ? presetInfo.subtitle
                : 'One Assistant. Every Solution. Ask naturally—Madhu automatically selects the right capability without switching tools.'}
            </p>
          </div>

          {/* Primary Composer */}
          {renderComposer()}

          {error && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3">
              <span className="flex-1 min-w-[200px]">
                {error.errorCategory && (
                  <strong className="font-semibold mr-1.5">{error.errorCategory}:</strong>
                )}
                {error.message}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {error.canRetry && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void onRetryLastRequest()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                  className="p-1 rounded-md text-amber-700 dark:text-amber-300 hover:bg-amber-200/50 dark:hover:bg-amber-900/50"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Contextual Starters or Tool Shortcuts */}
          {presetInfo ? (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Quick Starters
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {presetInfo.starters.map((starter, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      setInput(starter);
                      textareaRef.current?.focus();
                    }}
                    className="p-4 text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] hover:border-indigo-400 dark:hover:border-indigo-600 transition-colors"
                  >
                    <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                      {starter}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Capabilities & Quick Shortcuts
                </h2>
                <span className="text-xs text-slate-400">Auto-detected from your prompt</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {SHORTCUTS.map((sc) => (
                  <button
                    key={sc.title}
                    type="button"
                    onClick={() => {
                      if (sc.actionSection) {
                        onNavigateSection(sc.actionSection);
                      } else {
                        setInput(sc.prompt);
                        textareaRef.current?.focus();
                      }
                    }}
                    className="p-4 text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] hover:border-indigo-400 dark:hover:border-indigo-600 transition-colors flex flex-col gap-2"
                  >
                    <div className="flex items-center gap-2">
                      {sc.icon}
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {sc.title}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {sc.subtitle}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Active Conversation Stream
  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const override = translatedOverrides[msg.id];
            const displayedText = override ? override.text : msg.content;
            const isLastAssistant =
              !isUser && idx === messages.length - 1;

            return (
              <div key={msg.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                {isUser ? (
                  <div className="max-w-[85%] space-y-2">
                    {editingIndex === idx ? (
                      <div className="w-full min-w-[280px] sm:min-w-[440px] rounded-xl border border-indigo-500 bg-white dark:bg-[#0F172A] p-3 space-y-2">
                        <textarea
                          rows={3}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 focus:outline-none resize-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingIndex(null)}
                            className="px-3 py-1 text-xs rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const trimmed = editValue.trim();
                              setEditingIndex(null);
                              if (trimmed) {
                                await onSendMessage({
                                  prompt: trimmed,
                                  files: [],
                                  mode: 'auto',
                                  editIndex: idx,
                                });
                              }
                            }}
                            className="px-3 py-1 text-xs rounded-lg bg-indigo-600 text-white font-medium"
                          >
                            Save & Resubmit
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="group relative rounded-2xl rounded-tr-sm bg-indigo-600 text-white px-4 py-3 text-sm leading-relaxed shadow-sm">
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mb-2">
                            {msg.attachments.map((att, aIdx) => (
                              <span
                                key={aIdx}
                                className="inline-flex items-center gap-1 text-[11px] bg-indigo-700/70 px-2 py-0.5 rounded"
                              >
                                <FileText className="w-3 h-3" />
                                {att.filename}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="whitespace-pre-wrap">{msg.content}</div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingIndex(idx);
                            setEditValue(msg.content);
                          }}
                          title="Edit prompt"
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 absolute -left-8 top-2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-opacity"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="w-full space-y-2.5">
                    {/* Clean unboxed metadata line (Zero-Pill Rule) */}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                        Madhu
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Auto-routed: {msg.taskLabel}</span>
                      {msg.modelMeta?.fallbackUsed && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Backup model: {msg.modelMeta.modelUsed}</span>
                        </>
                      )}
                      {msg.timing && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {msg.timing.cacheHit
                              ? `Cached ${(msg.timing.totalMs / 1000).toFixed(2)}s`
                              : `${(msg.timing.ttftMs / 1000).toFixed(2)}s first token`}
                          </span>
                        </>
                      )}
                      {override && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Translated to {override.lang}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {new Date(msg.createdAtMs).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {/* Tool or API unavailability notice */}
                    {msg.toolNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{msg.toolNotice}</span>
                      </div>
                    )}

                    {/* Inline Generated AI Image */}
                    {msg.generatedImage?.dataUrl && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-3 space-y-2.5">
                        <img
                          src={msg.generatedImage.dataUrl}
                          alt={msg.generatedImage.prompt}
                          referrerPolicy="no-referrer"
                          className="max-h-[420px] rounded-lg border border-slate-200 dark:border-slate-700 object-contain"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>Ratio {msg.generatedImage.aspectRatio}</span>
                          <a
                            href={msg.generatedImage.dataUrl}
                            download={`Madhu_Image_${msg.createdAtMs}.png`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition-colors"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download PNG
                          </a>
                        </div>
                      </div>
                    )}

                    {/* Live Structured Data Cards (Cricket Scorecard, Weather, FX) */}
                    {msg.liveData && (
                      <LiveCardsBundleView
                        liveData={msg.liveData}
                        promptHint={
                          idx > 0 && messages[idx - 1]?.role === 'user'
                            ? messages[idx - 1].content
                            : undefined
                        }
                      />
                    )}

                    {/* Response Surface */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-5 py-4 text-sm sm:text-[15px] text-slate-800 dark:text-slate-100 leading-relaxed prose prose-slate dark:prose-invert max-w-none prose-pre:bg-slate-900 prose-pre:text-slate-100 prose-table:text-xs sm:prose-table:text-sm">
                      {displayedText ? (
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{displayedText}</ReactMarkdown>
                      ) : (
                        <div className="space-y-2">
                          <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                            {streamingStage || 'Madhu is thinking...'}
                          </div>
                          <div className="h-3 w-3/4 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                          <div className="h-3 w-1/2 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                        </div>
                      )}
                    </div>

                    {/* Live Voice Sentence Highlight Banner */}
                    {playbackState.messageId === msg.id &&
                      playbackState.status !== 'idle' &&
                      playbackState.activeSentenceIndex >= 0 &&
                      playbackState.sentences[playbackState.activeSentenceIndex] && (
                        <div className="rounded-lg border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/80 dark:bg-indigo-950/30 px-3.5 py-2 text-xs text-slate-800 dark:text-slate-200 space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                            <span>
                              Now Reading · Sentence {playbackState.activeSentenceIndex + 1} of{' '}
                              {playbackState.sentences.length}
                            </span>
                            <span>{playbackState.status === 'paused' ? 'Paused' : 'Speaking'}</span>
                          </div>
                          <p className="font-medium text-slate-900 dark:text-white leading-relaxed">
                            {playbackState.sentences[playbackState.activeSentenceIndex]}
                          </p>
                        </div>
                      )}

                    {/* Grounding Sources, Timestamps & Google Search Suggestions */}
                    {msg.grounding && <GroundingFooterView grounding={msg.grounding} />}

                    {/* Real Generated Artifact Downloads (shown ONLY when genuinely generated) */}
                    {(msg.artifact || msg.taskType === 'pdf_tools' || msg.taskType === 'image_creator') && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {msg.artifact?.type === 'docx' && (
                          <button
                            type="button"
                            onClick={() => downloadDocx(msg.artifact as Parameters<typeof downloadDocx>[0])}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download DOCX ({msg.artifact.filename})
                          </button>
                        )}
                        {msg.artifact?.type === 'xlsx' && (
                          <button
                            type="button"
                            onClick={() => downloadXlsx(msg.artifact as Parameters<typeof downloadXlsx>[0])}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download XLSX ({msg.artifact.filename})
                          </button>
                        )}
                        {msg.artifact?.type === 'pptx' && (
                          <button
                            type="button"
                            onClick={() => downloadPptx(msg.artifact as Parameters<typeof downloadPptx>[0])}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download PPTX ({msg.artifact.filename})
                          </button>
                        )}
                        {msg.artifact?.type === 'pdf' && (
                          <button
                            type="button"
                            onClick={() => {
                              const pdfArt = msg.artifact as Extract<GeneratedArtifactSpec, { type: 'pdf' }>;
                              void downloadPdfFromMarkdown(
                                pdfArt.title,
                                pdfArt.contentMarkdown,
                                pdfArt.filename
                              );
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download PDF ({msg.artifact.filename})
                          </button>
                        )}
                        {msg.artifact && (
                          <button
                            type="button"
                            disabled={savingFileId === msg.id}
                            onClick={async () => {
                              if (!msg.artifact) return;
                              setSavingFileId(msg.id);
                              await onSaveArtifactToFiles(msg.artifact, displayedText.slice(0, 400));
                              setSavingFileId(null);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                          >
                            <Bookmark className="w-3.5 h-3.5" />
                            {savingFileId === msg.id ? 'Saving...' : 'Save to Files'}
                          </button>
                        )}
                        {msg.taskType === 'pdf_tools' && (
                          <button
                            type="button"
                            onClick={() => onNavigateSection('pdf_tools')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <FileEdit className="w-3.5 h-3.5" />
                            Open PDF Tools Studio
                          </button>
                        )}
                        {msg.taskType === 'image_creator' && (
                          <button
                            type="button"
                            onClick={() => onNavigateSection('image_creator')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            Open Image Creator
                          </button>
                        )}
                      </div>
                    )}

                    {/* Response Action Toolbar */}
                    {displayedText && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                        {/* Voice Playback Controls (Play / Pause / Resume / Replay / Stop) */}
                        {playbackState.messageId === msg.id && playbackState.status !== 'idle' ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                playbackState.status === 'playing' ? onPauseSpeech() : onResumeSpeech()
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-600/12 text-indigo-600 dark:text-indigo-300 font-medium transition-colors whitespace-nowrap"
                            >
                              {playbackState.status === 'playing' ? (
                                <Pause className="w-3.5 h-3.5" />
                              ) : (
                                <Play className="w-3.5 h-3.5" />
                              )}
                              {playbackState.status === 'playing' ? 'Pause' : 'Resume'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onSpeakMessage(msg.id, displayedText)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Replay
                            </button>
                            <button
                              type="button"
                              onClick={onStopSpeech}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-red-500 hover:bg-red-500/10 transition-colors whitespace-nowrap"
                            >
                              <Square className="w-3 h-3 fill-current" />
                              Stop
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onSpeakMessage(msg.id, displayedText)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            Listen
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleCopy(msg.id, displayedText)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                        >
                          {copiedId === msg.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedId === msg.id ? 'Copied' : 'Copy'}
                        </button>

                      {isLastAssistant && (
                        <>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => {
                              const prevUser = [...messages]
                                .slice(0, idx)
                                .reverse()
                                .find((m) => m.role === 'user');
                              if (prevUser) {
                                onSendMessage({
                                  prompt: prevUser.content,
                                  files: [],
                                  mode: 'auto',
                                  actionType: 'regenerate',
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Regenerate
                          </button>

                          <button
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              onSendMessage({
                                prompt: 'Continue your previous response seamlessly.',
                                files: [],
                                mode: 'auto',
                                actionType: 'continue',
                              })
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                          >
                            <FastForward className="w-3.5 h-3.5" />
                            Continue
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => onFeedback(msg.id, 'up')}
                        aria-label="Helpful"
                        className={`p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors ${
                          msg.feedback === 'up' ? 'text-emerald-500' : ''
                        }`}
                      >
                        <ThumbsUp className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onFeedback(msg.id, 'down')}
                        aria-label="Not helpful"
                        className={`p-1.5 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors ${
                          msg.feedback === 'down' ? 'text-red-500' : ''
                        }`}
                      >
                        <ThumbsDown className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          downloadPdfFromMarkdown(
                            msg.taskLabel || 'Madhu Response',
                            displayedText,
                            `Madhu_${msg.taskType || 'response'}.pdf`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        PDF
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          downloadTxt(displayedText, `Madhu_${msg.taskType || 'response'}.txt`)
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        TXT
                      </button>

                      <div className="inline-flex items-center gap-1">
                        <Languages className="w-3.5 h-3.5 text-slate-400" />
                        <select
                          aria-label="Translate response"
                          disabled={translatingId === msg.id}
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) {
                              handleTranslateMessage(msg.id, msg.content, e.target.value);
                            }
                          }}
                          className="bg-transparent text-xs text-slate-600 dark:text-slate-300 focus:outline-none cursor-pointer"
                        >
                          <option value="" disabled>
                            {translatingId === msg.id ? 'Translating...' : 'Convert language'}
                          </option>
                          <option value="Tamil">Tamil</option>
                          <option value="English">English</option>
                          <option value="Hindi">Hindi</option>
                          <option value="Telugu">Telugu</option>
                          <option value="Malayalam">Malayalam</option>
                          <option value="Spanish">Spanish</option>
                          <option value="French">French</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={onToggleSaveChat}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap ${
                          isSavedChat ? 'text-indigo-500 font-medium' : ''
                        }`}
                      >
                        <Bookmark className="w-3.5 h-3.5" />
                        {isSavedChat ? 'Saved' : 'Save'}
                      </button>
                    </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {loading && !streamingMessageId && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-5 py-4 space-y-2">
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                {streamingStage || 'Madhu is thinking...'}
              </div>
              <div className="h-3 w-3/4 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="h-3 w-1/2 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3">
              <span className="flex-1 min-w-[200px]">
                {error.errorCategory && (
                  <strong className="font-semibold mr-1.5">{error.errorCategory}:</strong>
                )}
                {error.message}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {error.canRetry && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void onRetryLastRequest()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                  className="p-1 rounded-md text-amber-700 dark:text-amber-300 hover:bg-amber-200/50 dark:hover:bg-amber-900/50"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Bottom Sticky Composer */}
      <div className="border-t border-slate-200 dark:border-slate-800/80 bg-slate-50/90 dark:bg-[#070B16]/95 backdrop-blur px-4 sm:px-8 py-3">
        <div className="max-w-3xl mx-auto">{renderComposer()}</div>
      </div>
    </div>
  );
};
