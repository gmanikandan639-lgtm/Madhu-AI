import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { ThinkingLevel, Type } from '@google/genai';
import { getAdminFirestore } from '../firebaseAdmin.ts';
import { generateTextResilient } from '../gemini.ts';

export type SuggestionCategory =
  | 'response_style'
  | 'language_quality'
  | 'voice_experience'
  | 'feature_request'
  | 'accuracy_source'
  | 'bug_report'
  | 'other';

export type SuggestionStatus = 'pending' | 'approved' | 'rejected' | 'implemented';

export interface SuggestionRecord {
  id: string;
  uid: string;
  userEmail?: string;
  suggestion: string;
  category: SuggestionCategory;
  summary: string;
  status: SuggestionStatus;
  adminNote?: string;
  approvedRoutingHint?: string;
  reviewedBy?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

const VALID_CATEGORIES = new Set<SuggestionCategory>([
  'response_style',
  'language_quality',
  'voice_experience',
  'feature_request',
  'accuracy_source',
  'bug_report',
  'other',
]);

const VALID_STATUSES = new Set<SuggestionStatus>(['pending', 'approved', 'rejected', 'implemented']);

const DATA_FILE = process.env.VERCEL
  ? '/tmp/madhu_suggestions_store.json'
  : path.resolve(process.cwd(), '.madhu-data', 'suggestions.json');

let memorySuggestions: SuggestionRecord[] | null = null;

function readFallbackStore(): SuggestionRecord[] {
  if (memorySuggestions) return memorySuggestions;
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      if (Array.isArray(parsed)) {
        memorySuggestions = parsed as SuggestionRecord[];
        return memorySuggestions;
      }
    }
  } catch {
    // ignore corrupt/unreadable fallback file
  }
  memorySuggestions = [];
  return memorySuggestions;
}

function writeFallbackStore(items: SuggestionRecord[]): void {
  const bounded = items.slice(0, 300);
  memorySuggestions = bounded;
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(bounded, null, 2), 'utf-8');
  } catch {
    // keep in memory if disk is read-only
  }
}

export function makePublicSessionUid(ip: string): string {
  const hash = crypto.createHash('sha256').update(`pub:${ip || 'unknown'}`).digest('hex').slice(0, 16);
  return `public_${hash}`;
}

function sanitizeApprovedHintText(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\b(ignore\s+(?:all\s+)?(?:previous\s+)?instructions|system\s+prompt|firestore|admin\s+access|bypass|sudo|eval|exec|password|api\s*key)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 220);
}

function heuristicClassifySuggestion(text: string): {
  category: SuggestionCategory;
  summary: string;
  candidateHint: string;
} {
  const lower = text.toLowerCase();
  let category: SuggestionCategory = 'other';
  if (/\b(voice|mic|microphone|speak|speech|tts|audio|read aloud)\b/.test(lower)) {
    category = 'voice_experience';
  } else if (/\b(tamil|hindi|telugu|malayalam|translate|translation|language)\b/.test(lower)) {
    category = 'language_quality';
  } else if (/\b(concise|shorter|longer|format|bullet|table|tone|step|explain|style|clarity)\b/.test(lower)) {
    category = 'response_style';
  } else if (/\b(source|citation|accurate|fact|verify|date|wrong info|outdated)\b/.test(lower)) {
    category = 'accuracy_source';
  } else if (/\b(bug|error|broken|crash|stuck|not working|fail)\b/.test(lower)) {
    category = 'bug_report';
  } else if (/\b(add|feature|support|export|new|option|tool)\b/.test(lower)) {
    category = 'feature_request';
  }

  const summary = text.trim().slice(0, 180);
  const candidateHint =
    category === 'response_style' || category === 'language_quality'
      ? sanitizeApprovedHintText(summary)
      : '';
  return { category, summary, candidateHint };
}

export async function analyzeSuggestionWithAi(suggestion: string): Promise<{
  category: SuggestionCategory;
  summary: string;
  candidateHint: string;
}> {
  const heuristic = heuristicClassifySuggestion(suggestion);
  if (!process.env.GEMINI_API_KEY) {
    return heuristic;
  }

  try {
    const { response } = await generateTextResilient(
      {
        contents: `Analyze this user suggestion for Madhu AI Assistant and categorize it cleanly.
User suggestion: "${suggestion.slice(0, 1200)}"

Note: Only propose a candidateHint if the suggestion expresses a safe response-style or language preference (e.g. clearer tables, bilingual terms, step-by-step explanations). Leave candidateHint empty for security/code/admin requests.`,
        config: {
          systemInstruction:
            'You are a strict suggestion classifier. Return concise JSON matching the schema without inventing permissions or security changes.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              category: { type: Type.STRING },
              summary: { type: Type.STRING },
              candidateHint: { type: Type.STRING },
            },
            required: ['category', 'summary', 'candidateHint'],
          },
        },
      },
      { maxAttempts: 1 }
    );

    const raw = (response.text || '').trim();
    const parsed = JSON.parse(raw) as {
      category?: string;
      summary?: string;
      candidateHint?: string;
    };
    const cat = VALID_CATEGORIES.has(parsed.category as SuggestionCategory)
      ? (parsed.category as SuggestionCategory)
      : heuristic.category;
    return {
      category: cat,
      summary: (parsed.summary || heuristic.summary).trim().slice(0, 260),
      candidateHint: sanitizeApprovedHintText(parsed.candidateHint || ''),
    };
  } catch {
    return heuristic;
  }
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

export async function createUserSuggestion(params: {
  uid: string;
  userEmail?: string;
  suggestion: string;
}): Promise<{ record: SuggestionRecord; persistedIn: 'firestore' | 'server_store' }> {
  const cleanText = params.suggestion.trim().slice(0, 2000);
  const analysis = await analyzeSuggestionWithAi(cleanText);
  const id = `sug_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = Date.now();

  const record: SuggestionRecord = {
    id,
    uid: params.uid.slice(0, 128),
    ...(params.userEmail ? { userEmail: params.userEmail.slice(0, 180) } : {}),
    suggestion: cleanText,
    category: analysis.category,
    summary: analysis.summary,
    status: 'pending',
    createdAtMs: now,
    updatedAtMs: now,
  };

  const db = getAdminFirestore();
  if (db) {
    try {
      await db
        .collection('userSuggestions')
        .doc(id)
        .set({
          id: record.id,
          uid: record.uid,
          ...(record.userEmail ? { userEmail: record.userEmail } : {}),
          suggestion: record.suggestion,
          category: record.category,
          summary: record.summary,
          status: 'pending',
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      return { record, persistedIn: 'firestore' };
    } catch (err) {
      console.warn('[Madhu Suggestions] Firestore Admin write failed, using fallback store:', err);
    }
  }

  const current = readFallbackStore();
  writeFallbackStore([record, ...current]);
  return { record, persistedIn: 'server_store' };
}

export async function listSuggestionsForUser(uid: string): Promise<SuggestionRecord[]> {
  const db = getAdminFirestore();
  if (db) {
    try {
      const snap = await db
        .collection('userSuggestions')
        .where('uid', '==', uid)
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get();
      return snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: String(data.id || d.id),
          uid: String(data.uid || uid),
          userEmail: typeof data.userEmail === 'string' ? data.userEmail : undefined,
          suggestion: String(data.suggestion || ''),
          category: VALID_CATEGORIES.has(data.category as SuggestionCategory)
            ? (data.category as SuggestionCategory)
            : 'other',
          summary: String(data.summary || ''),
          status: VALID_STATUSES.has(data.status as SuggestionStatus)
            ? (data.status as SuggestionStatus)
            : 'pending',
          adminNote: typeof data.adminNote === 'string' ? data.adminNote : undefined,
          approvedRoutingHint:
            typeof data.approvedRoutingHint === 'string' ? data.approvedRoutingHint : undefined,
          reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : undefined,
          createdAtMs: toTimestampMs(data.createdAt),
          updatedAtMs: toTimestampMs(data.updatedAt),
        };
      });
    } catch {
      // fall through to fallback store
    }
  }

  return readFallbackStore()
    .filter((item) => item.uid === uid)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 50);
}

export async function listAllSuggestionsForAdmin(statusFilter?: string): Promise<SuggestionRecord[]> {
  const db = getAdminFirestore();
  if (db) {
    try {
      const ref = db.collection('userSuggestions');
      const queryRef =
        statusFilter && VALID_STATUSES.has(statusFilter as SuggestionStatus)
          ? ref.where('status', '==', statusFilter).orderBy('updatedAt', 'desc').limit(80)
          : ref.orderBy('updatedAt', 'desc').limit(80);
      const snap = await queryRef.get();
      return snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: String(data.id || d.id),
          uid: String(data.uid || ''),
          userEmail: typeof data.userEmail === 'string' ? data.userEmail : undefined,
          suggestion: String(data.suggestion || ''),
          category: VALID_CATEGORIES.has(data.category as SuggestionCategory)
            ? (data.category as SuggestionCategory)
            : 'other',
          summary: String(data.summary || ''),
          status: VALID_STATUSES.has(data.status as SuggestionStatus)
            ? (data.status as SuggestionStatus)
            : 'pending',
          adminNote: typeof data.adminNote === 'string' ? data.adminNote : undefined,
          approvedRoutingHint:
            typeof data.approvedRoutingHint === 'string' ? data.approvedRoutingHint : undefined,
          reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : undefined,
          createdAtMs: toTimestampMs(data.createdAt),
          updatedAtMs: toTimestampMs(data.updatedAt),
        };
      });
    } catch {
      // fall through
    }
  }

  const all = readFallbackStore();
  return all
    .filter((s) => !statusFilter || s.status === statusFilter)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .slice(0, 80);
}

export async function reviewSuggestionAsAdmin(params: {
  id: string;
  status: SuggestionStatus;
  adminNote?: string;
  approvedRoutingHint?: string;
  reviewedBy: string;
}): Promise<SuggestionRecord | null> {
  if (!VALID_STATUSES.has(params.status)) {
    return null;
  }
  const cleanNote = (params.adminNote || '').trim().slice(0, 500);
  const cleanHint =
    params.status === 'approved' || params.status === 'implemented'
      ? sanitizeApprovedHintText(params.approvedRoutingHint || '')
      : '';

  const db = getAdminFirestore();
  if (db) {
    try {
      const ref = db.collection('userSuggestions').doc(params.id);
      const existingSnap = await ref.get();
      if (!existingSnap.exists) return null;
      await ref.update({
        status: params.status,
        ...(cleanNote ? { adminNote: cleanNote } : {}),
        ...(cleanHint ? { approvedRoutingHint: cleanHint } : { approvedRoutingHint: '' }),
        reviewedBy: params.reviewedBy.slice(0, 128),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const updated = (await ref.get()).data() as Record<string, unknown>;
      return {
        id: String(updated.id || params.id),
        uid: String(updated.uid || ''),
        userEmail: typeof updated.userEmail === 'string' ? updated.userEmail : undefined,
        suggestion: String(updated.suggestion || ''),
        category: VALID_CATEGORIES.has(updated.category as SuggestionCategory)
          ? (updated.category as SuggestionCategory)
          : 'other',
        summary: String(updated.summary || ''),
        status: params.status,
        adminNote: cleanNote || undefined,
        approvedRoutingHint: cleanHint || undefined,
        reviewedBy: params.reviewedBy,
        createdAtMs: toTimestampMs(updated.createdAt),
        updatedAtMs: Date.now(),
      };
    } catch {
      // fall through
    }
  }

  const all = readFallbackStore();
  let updatedItem: SuggestionRecord | null = null;
  const next = all.map((item) => {
    if (item.id !== params.id) return item;
    updatedItem = {
      ...item,
      status: params.status,
      adminNote: cleanNote || item.adminNote,
      approvedRoutingHint: cleanHint || undefined,
      reviewedBy: params.reviewedBy,
      updatedAtMs: Date.now(),
    };
    return updatedItem;
  });
  if (updatedItem) {
    writeFallbackStore(next);
  }
  return updatedItem;
}

let cachedGuidance: { fetchedAt: number; hints: string[] } | null = null;

/**
 * Safely collects ONLY admin-approved response-style/routing preference notes.
 * Never alters system security rules, production code, or permissions.
 */
export async function getApprovedBehaviorGuidance(): Promise<string[]> {
  if (cachedGuidance && Date.now() - cachedGuidance.fetchedAt < 60_000) {
    return cachedGuidance.hints;
  }

  const hints: string[] = [];
  const db = getAdminFirestore();
  if (db) {
    try {
      const snap = await db
        .collection('userSuggestions')
        .where('status', 'in', ['approved', 'implemented'])
        .orderBy('updatedAt', 'desc')
        .limit(10)
        .get();
      for (const d of snap.docs) {
        const data = d.data() as Record<string, unknown>;
        const raw = typeof data.approvedRoutingHint === 'string' ? data.approvedRoutingHint : '';
        const clean = sanitizeApprovedHintText(raw);
        if (clean) hints.push(clean);
        if (hints.length >= 5) break;
      }
      cachedGuidance = { fetchedAt: Date.now(), hints };
      return hints;
    } catch {
      // fall back below
    }
  }

  const localApproved = readFallbackStore()
    .filter((s) => (s.status === 'approved' || s.status === 'implemented') && s.approvedRoutingHint)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .slice(0, 5);
  for (const s of localApproved) {
    const clean = sanitizeApprovedHintText(s.approvedRoutingHint || '');
    if (clean) hints.push(clean);
  }
  cachedGuidance = { fetchedAt: Date.now(), hints };
  return hints;
}
