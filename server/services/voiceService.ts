import { GoogleGenAI } from '@google/genai';
import { FieldValue } from 'firebase-admin/firestore';
import { classifyGeminiError, GeminiServiceError } from '../gemini.ts';
import { getAdminFirestore } from '../firebaseAdmin.ts';

let cachedAudioAi: GoogleGenAI | null = null;
let cachedAudioKey: string | undefined;

function getAudioAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured on the server.', {
      category: 'CONFIG_ERROR',
      httpStatus: 500,
      retryable: false,
    });
  }
  if (!cachedAudioAi || cachedAudioKey !== apiKey) {
    // v1beta required for gemini-3.5-transcribe and gemini-3.8-flash-lite-tts
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 18000,
        retryOptions: { attempts: 1 },
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAudioKey = apiKey;
  }
  return cachedAudioAi;
}

export interface VoicePreferencesRecord {
  uid: string;
  voiceInputEnabled: boolean;
  voiceOutputEnabled: boolean;
  voiceLanguage: string;
  voiceName: string;
  speechRate: number;
  autoReadResponses: boolean;
  preferNaturalServerVoice: boolean;
  updatedAtIso?: string;
}

export const DEFAULT_VOICE_PREFERENCES: Omit<VoicePreferencesRecord, 'uid'> = {
  voiceInputEnabled: true,
  voiceOutputEnabled: false,
  voiceLanguage: 'auto',
  voiceName: '',
  speechRate: 1.0,
  autoReadResponses: true,
  preferNaturalServerVoice: false,
};

export function sanitizeVoicePreferencesInput(
  uid: string,
  raw: Record<string, unknown>
): VoicePreferencesRecord {
  const rateNum = Number(raw.speechRate);
  const speechRate = Number.isFinite(rateNum)
    ? Math.min(2.0, Math.max(0.5, Math.round(rateNum * 20) / 20))
    : 1.0;

  return {
    uid: uid.slice(0, 128),
    voiceInputEnabled: typeof raw.voiceInputEnabled === 'boolean' ? raw.voiceInputEnabled : true,
    voiceOutputEnabled: typeof raw.voiceOutputEnabled === 'boolean' ? raw.voiceOutputEnabled : false,
    voiceLanguage:
      typeof raw.voiceLanguage === 'string' && raw.voiceLanguage.trim().length >= 2
        ? raw.voiceLanguage.trim().slice(0, 32)
        : 'auto',
    voiceName: typeof raw.voiceName === 'string' ? raw.voiceName.trim().slice(0, 120) : '',
    speechRate,
    autoReadResponses: typeof raw.autoReadResponses === 'boolean' ? raw.autoReadResponses : true,
    preferNaturalServerVoice:
      typeof raw.preferNaturalServerVoice === 'boolean' ? raw.preferNaturalServerVoice : false,
  };
}

export async function loadVoicePreferencesFromServer(uid: string): Promise<VoicePreferencesRecord | null> {
  const db = getAdminFirestore();
  if (!db) return null;
  const snap = await db.collection('userPreferences').doc(uid).get();
  if (!snap.exists) return null;
  const data = snap.data() as Record<string, unknown>;
  return sanitizeVoicePreferencesInput(uid, data);
}

export async function saveVoicePreferencesToServer(
  uid: string,
  raw: Record<string, unknown>
): Promise<{ savedToFirestore: boolean; preferences: VoicePreferencesRecord }> {
  const clean = sanitizeVoicePreferencesInput(uid, raw);
  const db = getAdminFirestore();
  if (!db) {
    return { savedToFirestore: false, preferences: clean };
  }
  await db
    .collection('userPreferences')
    .doc(uid)
    .set(
      {
        ...clean,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  return {
    savedToFirestore: true,
    preferences: { ...clean, updatedAtIso: new Date().toISOString() },
  };
}

export async function transcribeAudioWithGemini(params: {
  audioBuffer: Buffer;
  mimeType: string;
  languageHint?: string;
}): Promise<{ transcript: string; detectedLanguage: string; modelUsed: string }> {
  const audioAi = getAudioAiClient();
  const base64Audio = params.audioBuffer.toString('base64');

  const safeMime =
    params.mimeType && params.mimeType.startsWith('audio/')
      ? params.mimeType.split(';')[0].trim()
      : 'audio/webm';

  const languageNote =
    params.languageHint && params.languageHint !== 'auto'
      ? `The speaker likely speaks ${params.languageHint} or mixed ${params.languageHint}/English.`
      : 'Automatically detect the spoken language (supports Tamil, English, Hindi, Telugu, Malayalam, and mixed-language speech).';

  try {
    const interaction = await audioAi.interactions.create(
      {
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: base64Audio,
            mime_type: safeMime,
          },
          {
            type: 'text',
            text: `Transcribe the spoken audio accurately into clean editable text. ${languageNote} Preserve the natural script or mixed words accurately without adding commentary or timestamps.`,
          },
        ],
        store: false,
      },
      { maxRetries: 0, timeout: 14000 }
    );

    const transcript = (interaction.output_text || '').trim();
    const detectedLanguage = /[\u0B80-\u0BFF]/.test(transcript)
      ? 'ta-IN'
      : /[\u0900-\u097F]/.test(transcript)
        ? 'hi-IN'
        : /[\u0C00-\u0C7F]/.test(transcript)
          ? 'te-IN'
          : /[\u0D00-\u0D7F]/.test(transcript)
            ? 'ml-IN'
            : params.languageHint && params.languageHint !== 'auto'
              ? params.languageHint
              : 'en-IN';

    return {
      transcript,
      detectedLanguage,
      modelUsed: 'gemini-3.5-transcribe',
    };
  } catch (err) {
    const classified = classifyGeminiError(err);
    throw new GeminiServiceError(classified.cleanMessage, {
      category: classified.category,
      httpStatus: classified.httpStatus,
      retryable: classified.retryable,
      upstreamStatus: classified.upstreamStatus,
    });
  }
}

export async function synthesizeSpeechWithGemini(params: {
  text: string;
  language?: string;
  voice?: string;
}): Promise<{
  available: boolean;
  audioBase64Wav?: string;
  mimeType?: string;
  modelUsed: string;
  message?: string;
}> {
  const cleanText = params.text.trim().slice(0, 1200);
  if (!cleanText) {
    return {
      available: false,
      modelUsed: 'gemini-3.8-flash-lite-tts',
      message: 'No speakable text provided.',
    };
  }

  const allowedVoices = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
  const selectedVoice = allowedVoices.has(params.voice || '') ? params.voice! : 'Kore';
  const speechLanguage =
    params.language && params.language !== 'auto' ? params.language.slice(0, 16) : 'en-US';

  try {
    const audioAi = getAudioAiClient();
    const interaction = await audioAi.interactions.create(
      {
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: cleanText,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Warm, articulate, natural assistant voice',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: speechLanguage,
              voice: selectedVoice,
            },
          ],
        },
        store: false,
      },
      { maxRetries: 0, timeout: 14000 }
    );

    const audio = interaction.output_audio;
    if (audio?.data) {
      return {
        available: true,
        audioBase64Wav: audio.data,
        mimeType: 'audio/wav',
        modelUsed: 'gemini-3.8-flash-lite-tts',
      };
    }

    return {
      available: false,
      modelUsed: 'gemini-3.8-flash-lite-tts',
      message: 'Voice model returned no audio bytes; using browser voice fallback.',
    };
  } catch (err) {
    const classified = classifyGeminiError(err);
    return {
      available: false,
      modelUsed: 'gemini-3.8-flash-lite-tts',
      message: classified.cleanMessage || 'Server TTS temporarily busy; using browser speech.',
    };
  }
}
