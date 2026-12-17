import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, getOptionalFirebaseIdToken, handleFirestoreError, OperationType } from './firebase';
import { safeFetchJson } from './apiClient';

export interface VoicePreferences {
  voiceInputEnabled: boolean;
  voiceOutputEnabled: boolean;
  voiceLanguage: string; // 'auto' | 'en-IN' | 'en-US' | 'ta-IN' | 'hi-IN' | 'te-IN' | 'ml-IN'
  voiceName: string;
  speechRate: number;
  autoReadResponses: boolean;
  preferNaturalServerVoice: boolean;
}

export const DEFAULT_VOICE_PREFS: VoicePreferences = {
  voiceInputEnabled: true,
  voiceOutputEnabled: false,
  voiceLanguage: 'auto',
  voiceName: '',
  speechRate: 1.0,
  autoReadResponses: true,
  preferNaturalServerVoice: false,
};

const LOCAL_VOICE_PREFS_KEY = 'madhu_voice_prefs_v1';

export const VOICE_LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Auto Detect (Multi-language)' },
  { value: 'en-IN', label: 'English (India)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'ta-IN', label: 'Tamil (தமிழ்)' },
  { value: 'hi-IN', label: 'Hindi (हिन्दी)' },
  { value: 'te-IN', label: 'Telugu (తెలుగు)' },
  { value: 'ml-IN', label: 'Malayalam (മലയാളം)' },
];

export function loadLocalVoicePreferences(): VoicePreferences {
  try {
    const raw = localStorage.getItem(LOCAL_VOICE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_PREFS };
    const parsed = JSON.parse(raw) as Partial<VoicePreferences>;
    return {
      ...DEFAULT_VOICE_PREFS,
      ...parsed,
      speechRate:
        typeof parsed.speechRate === 'number' && parsed.speechRate >= 0.5 && parsed.speechRate <= 2.0
          ? parsed.speechRate
          : 1.0,
    };
  } catch {
    return { ...DEFAULT_VOICE_PREFS };
  }
}

export function saveLocalVoicePreferences(prefs: VoicePreferences): void {
  try {
    localStorage.setItem(LOCAL_VOICE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export async function loadVoicePreferencesFromCloud(): Promise<VoicePreferences> {
  const local = loadLocalVoicePreferences();
  const user = auth?.currentUser;
  if (!user || !user.emailVerified || !db) return local;

  const docPath = `userPreferences/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'userPreferences', user.uid));
    if (snap.exists()) {
      const data = snap.data() as Partial<VoicePreferences>;
      const merged: VoicePreferences = {
        ...DEFAULT_VOICE_PREFS,
        ...data,
        speechRate:
          typeof data.speechRate === 'number' && data.speechRate >= 0.5 && data.speechRate <= 2.0
            ? data.speechRate
            : 1.0,
      };
      saveLocalVoicePreferences(merged);
      return merged;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('permission')) {
      handleFirestoreError(err, OperationType.GET, docPath);
    }
  }
  return local;
}

export async function saveVoicePreferences(
  prefs: VoicePreferences
): Promise<{ syncedToCloud: boolean; message: string }> {
  saveLocalVoicePreferences(prefs);
  const user = auth?.currentUser;
  if (!user) {
    return {
      syncedToCloud: false,
      message: 'Saved in this browser. Sign in to sync voice preferences to Firestore.',
    };
  }
  if (!user.emailVerified) {
    return {
      syncedToCloud: false,
      message: 'Saved locally. Verify your email address to sync preferences to Firestore.',
    };
  }

  // Try direct Firestore client write first (protected by firestore.rules)
  if (db) {
    const docPath = `userPreferences/${user.uid}`;
    try {
      await setDoc(
        doc(db, 'userPreferences', user.uid),
        {
          uid: user.uid,
          voiceInputEnabled: prefs.voiceInputEnabled,
          voiceOutputEnabled: prefs.voiceOutputEnabled,
          voiceLanguage: prefs.voiceLanguage.slice(0, 32),
          voiceName: prefs.voiceName.slice(0, 120),
          speechRate: prefs.speechRate,
          autoReadResponses: prefs.autoReadResponses,
          preferNaturalServerVoice: prefs.preferNaturalServerVoice,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      return {
        syncedToCloud: true,
        message: 'Voice preferences saved to Firestore.',
      };
    } catch (err) {
      // Fallback to verified backend Admin route if configured
      const token = await getOptionalFirebaseIdToken();
      if (token) {
        try {
          const res = await safeFetchJson<{ savedToFirestore: boolean }>('/api/voice/preferences', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(prefs),
          });
          if (res.savedToFirestore) {
            return { syncedToCloud: true, message: 'Voice preferences saved to Firestore.' };
          }
        } catch {
          // fall through to structured Firestore error report
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.WRITE, docPath);
      }
    }
  }

  return {
    syncedToCloud: false,
    message: 'Saved in this browser.',
  };
}

/**
 * Cleans Markdown, URLs, HTML comments, citations, and formatting artifacts
 * before reading a response aloud.
 */
export function sanitizeTextForSpeech(markdown: string): string {
  if (!markdown) return '';
  let text = markdown;
  // Remove internal TASK comment markers
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  // Summarize fenced code blocks briefly instead of reading syntax aloud
  text = text.replace(/```[\s\S]*?```/g, ' Code snippet shown on screen. ');
  // Strip inline code backticks while keeping label
  text = text.replace(/`([^`]+)`/g, '$1');
  // Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1');
  // Remove raw URLs
  text = text.replace(/https?:\/\/[^\s)]+/gi, '');
  // Remove numeric citation brackets like [1], [2, 3]
  text = text.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, '');
  // Convert Markdown table pipes cleanly into readable pauses
  text = text
    .split('\n')
    .filter((line) => !/^\s*\|?\s*[:\-| ]+\s*$/.test(line))
    .map((line) => line.replace(/\|/g, ', ').replace(/^#+\s+/, ''))
    .join('\n');
  // Remove remaining Markdown emphasis/bullets
  text = text.replace(/[*_~>#]+/g, ' ');
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

/**
 * Splits cleaned text into balanced natural sentences/chunks (<= 220 chars)
 * so Chromium/Android SpeechSynthesis never cuts off long answers.
 */
export function splitIntoSpeakableSentences(markdown: string): string[] {
  const clean = sanitizeTextForSpeech(markdown);
  if (!clean) return [];

  // Split on English/Indic sentence terminators (. ! ? ।) followed by space or end
  const rawSegments = clean
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const chunks: string[] = [];
  for (const seg of rawSegments) {
    if (seg.length <= 220) {
      chunks.push(seg);
      continue;
    }
    // Further split very long sentences by comma/semicolon or word boundary
    const words = seg.split(' ');
    let current = '';
    for (const w of words) {
      if ((current + ' ' + w).trim().length > 200) {
        if (current.trim()) chunks.push(current.trim());
        current = w;
      } else {
        current = (current + ' ' + w).trim();
      }
    }
    if (current.trim()) chunks.push(current.trim());
  }

  return chunks;
}

export function detectSpeechLangFromText(text: string, fallback = 'en-IN'): string {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0D00-\u0D7F]/.test(text)) return 'ml-IN';
  return fallback === 'auto' ? 'en-IN' : fallback;
}

export function listBrowserVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices();
}

export type VoicePlaybackStatus = 'idle' | 'playing' | 'paused';

export interface VoicePlaybackState {
  messageId: string | null;
  status: VoicePlaybackStatus;
  sentences: string[];
  activeSentenceIndex: number;
  error: string | null;
}

/**
 * Reliable, non-truncating voice playback controller supporting:
 * - Play, Pause, Resume, Replay, Stop
 * - Live active sentence index for UI highlighting
 * - Progressive appendSentences() while response is streaming!
 * - Optional Gemini server neural TTS or instant browser SpeechSynthesis
 */
export class MadhuVoiceSpeaker {
  private state: VoicePlaybackState = {
    messageId: null,
    status: 'idle',
    sentences: [],
    activeSentenceIndex: -1,
    error: null,
  };
  private prefs: VoicePreferences = DEFAULT_VOICE_PREFS;
  private onStateChange: (state: VoicePlaybackState) => void;
  private sessionSeq = 0;
  private activeAudio: HTMLAudioElement | null = null;
  private resumeTicker: number | null = null;
  private streamDone = true;

  constructor(onStateChange: (state: VoicePlaybackState) => void) {
    this.onStateChange = onStateChange;
  }

  private emit() {
    this.onStateChange({ ...this.state });
  }

  private clearWatchdog() {
    if (this.resumeTicker !== null) {
      window.clearInterval(this.resumeTicker);
      this.resumeTicker = null;
    }
  }

  public stop(): void {
    this.sessionSeq += 1;
    this.clearWatchdog();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this.activeAudio) {
      this.activeAudio.pause();
      this.activeAudio.src = '';
      this.activeAudio = null;
    }
    this.streamDone = true;
    this.state = {
      messageId: null,
      status: 'idle',
      sentences: [],
      activeSentenceIndex: -1,
      error: null,
    };
    this.emit();
  }

  public pause(): void {
    if (this.state.status !== 'playing') return;
    if (this.activeAudio) {
      this.activeAudio.pause();
    } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.pause();
    }
    this.state.status = 'paused';
    this.emit();
  }

  public resume(): void {
    if (this.state.status !== 'paused') return;
    if (this.activeAudio) {
      void this.activeAudio.play();
    } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.resume();
    }
    this.state.status = 'playing';
    this.emit();
  }

  public startMessage(
    messageId: string,
    markdownText: string,
    prefs: VoicePreferences,
    streamingMode = false
  ): void {
    this.stop();
    const mySeq = this.sessionSeq;
    this.prefs = prefs;
    this.streamDone = !streamingMode;
    const sentences = splitIntoSpeakableSentences(markdownText);
    this.state = {
      messageId,
      status: sentences.length > 0 ? 'playing' : streamingMode ? 'playing' : 'idle',
      sentences,
      activeSentenceIndex: sentences.length > 0 ? 0 : -1,
      error: null,
    };
    this.emit();

    if (sentences.length > 0) {
      void this.speakIndex(0, mySeq);
    }
  }

  public appendStreamingSentences(messageId: string, newSentences: string[]): void {
    if (this.state.messageId !== messageId || newSentences.length === 0) return;
    const wasWaiting = this.state.activeSentenceIndex === -1 || this.state.activeSentenceIndex >= this.state.sentences.length;
    const startIdx = this.state.sentences.length;
    this.state.sentences = [...this.state.sentences, ...newSentences];
    this.emit();

    if (wasWaiting && this.state.status === 'playing') {
      void this.speakIndex(startIdx, this.sessionSeq);
    }
  }

  public finishStreaming(messageId: string): void {
    if (this.state.messageId !== messageId) return;
    this.streamDone = true;
    if (this.state.activeSentenceIndex >= this.state.sentences.length || this.state.sentences.length === 0) {
      this.stop();
    }
  }

  private async speakIndex(idx: number, seq: number): Promise<void> {
    if (seq !== this.sessionSeq) return;
    if (idx >= this.state.sentences.length) {
      if (this.streamDone) {
        this.stop();
      } else {
        // Still streaming: wait for appendStreamingSentences() to advance
        this.state.activeSentenceIndex = idx;
        this.emit();
      }
      return;
    }

    this.state.activeSentenceIndex = idx;
    this.state.status = 'playing';
    this.emit();

    const sentence = this.state.sentences[idx];
    const resolvedLang = detectSpeechLangFromText(sentence, this.prefs.voiceLanguage);

    // Optional server neural Gemini TTS
    if (this.prefs.preferNaturalServerVoice && sentence.length <= 450) {
      try {
        const res = await safeFetchJson<{
          available: boolean;
          audioBase64Wav?: string;
        }>('/api/voice/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: sentence,
            language: resolvedLang,
            voice: 'Kore',
          }),
        });
        if (seq !== this.sessionSeq) return;
        if (res.available && res.audioBase64Wav) {
          await this.playWavAudio(`data:audio/wav;base64,${res.audioBase64Wav}`, seq);
          if (seq === this.sessionSeq && this.state.status === 'playing') {
            void this.speakIndex(idx + 1, seq);
          }
          return;
        }
      } catch {
        // Fall through cleanly to browser SpeechSynthesis
      }
    }

    // Browser Web Speech Synthesis (instantaneous, zero quota)
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.state.error = 'Speech synthesis is not supported in this browser.';
      this.state.status = 'idle';
      this.emit();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.lang = resolvedLang;
    utterance.rate = Math.min(2.0, Math.max(0.5, this.prefs.speechRate || 1.0));

    const voices = window.speechSynthesis.getVoices();
    const chosenVoice =
      (this.prefs.voiceName && voices.find((v) => v.name === this.prefs.voiceName)) ||
      voices.find((v) => v.lang.toLowerCase() === resolvedLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(resolvedLang.slice(0, 2).toLowerCase()));
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }

    // Chromium SpeechSynthesis pause/stall watchdog for long responses
    this.clearWatchdog();
    this.resumeTicker = window.setInterval(() => {
      if (this.state.status === 'playing' && window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    }, 9000);

    utterance.onend = () => {
      this.clearWatchdog();
      if (seq !== this.sessionSeq) return;
      void this.speakIndex(idx + 1, seq);
    };
    utterance.onerror = () => {
      this.clearWatchdog();
      if (seq !== this.sessionSeq) return;
      void this.speakIndex(idx + 1, seq);
    };

    window.speechSynthesis.speak(utterance);
  }

  private playWavAudio(dataUri: string, seq: number): Promise<void> {
    return new Promise((resolve) => {
      if (seq !== this.sessionSeq) {
        resolve();
        return;
      }
      const audio = new Audio(dataUri);
      audio.playbackRate = Math.min(2.0, Math.max(0.5, this.prefs.speechRate || 1.0));
      this.activeAudio = audio;
      audio.onended = () => {
        if (this.activeAudio === audio) this.activeAudio = null;
        resolve();
      };
      audio.onerror = () => {
        if (this.activeAudio === audio) this.activeAudio = null;
        resolve();
      };
      void audio.play().catch(() => {
        if (this.activeAudio === audio) this.activeAudio = null;
        resolve();
      });
    });
  }
}

export async function transcribeAudioBlobOnServer(
  blob: Blob,
  languageHint = 'auto'
): Promise<{ transcript: string; detectedLanguage: string; modelUsed: string }> {
  const fd = new FormData();
  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('wav') ? 'wav' : 'webm';
  fd.append('audio', blob, `voice_recording.${ext}`);
  fd.append('languageHint', languageHint);
  return safeFetchJson<{ transcript: string; detectedLanguage: string; modelUsed: string }>(
    '/api/voice/transcribe',
    {
      method: 'POST',
      body: fd,
    }
  );
}
