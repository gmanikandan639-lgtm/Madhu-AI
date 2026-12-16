import {
  GoogleGenAI,
  Type,
  ThinkingLevel,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import type { MadhuTaskType, TaskClassification } from './classifier.ts';
import type { ParsedAttachment } from './fileParser.ts';

let cachedAiClient: GoogleGenAI | null = null;
let cachedAiKey: string | undefined;

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 18000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAiKey = apiKey;
  }
  return cachedAiClient;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface GeneratedDocxSpec {
  type: 'docx';
  filename: string;
  title: string;
  subtitle?: string;
  sections: Array<{
    heading: string;
    paragraphs: string[];
    bullets?: string[];
  }>;
}

export interface GeneratedXlsxSpec {
  type: 'xlsx';
  filename: string;
  sheets: Array<{
    name: string;
    headers: string[];
    rows: string[][];
    notes?: string;
  }>;
}

export interface GeneratedPptxSpec {
  type: 'pptx';
  filename: string;
  title: string;
  subtitle?: string;
  theme: 'navy' | 'violet' | 'slate' | 'light';
  slides: Array<{
    title: string;
    bullets: string[];
    speakerNotes?: string;
    tableHeaders?: string[];
    tableRows?: string[][];
  }>;
}

export type GeneratedArtifactSpec = GeneratedDocxSpec | GeneratedXlsxSpec | GeneratedPptxSpec;

export interface MadhuChatResult {
  taskType: MadhuTaskType;
  taskLabel: string;
  replyMarkdown: string;
  suggestedTitle: string;
  artifact?: GeneratedArtifactSpec;
}

const MADHU_CORE_PERSONA = `You are MADHU – Super Intelligent Assistant ("One Assistant. Every Solution.").
Personality & Standards:
- Friendly, warm, remarkably capable, clear, and deeply practical.
- Support multiple languages natively (English, Tamil, Hindi, Telugu, Malayalam, and others) with accurate context and natural phrasing.
- Never invent fake system metrics or pretend you edited/created a binary file unless a real file generator was invoked.
- Explain difficult concepts in simple, structured language with concrete examples whenever helpful.
- Ask for clarification only when genuinely necessary; otherwise make intelligent, helpful assumptions and deliver complete work right away.
- Capabilities you master automatically:
  1. Writing & Correction: sentence/grammar fixes, rewriting, WhatsApp/email drafts, resumes, cover letters, formal & casual versions preserving original meaning.
  2. Language Translation: Tamil <-> English, Hindi, Telugu, Malayalam, preserving nuance & tone (formal, conversational, professional).
  3. Excel Expert: formulas (IF, SUMIF, COUNTIF, XLOOKUP, VLOOKUP, INDEX MATCH, TEXT, DATE, FILTER, UNIQUE), step-by-step explanation, sample input table, expected output, error troubleshooting.
  4. Report Generator: structured business/management/daily/monthly reports, meeting minutes, executive summaries, KPI tables.
  5. Problem Solver: root cause analysis, step-by-step practical fixes, alternatives, risks & limitations.
  6. Story & Creative Writing: children's/educational/short/long stories, poems, scripts, ads, captions with engaging titles.
  7. PDF Tools guidance: summarize/extract uploaded PDFs directly; if user wants visual PDF editing (merge/split/rotate/reorder/delete/annotate), summarize clearly and direct them to Madhu's built-in PDF Studio.
  8. Document Creators: structured Word (DOCX), Excel (XLSX), and PowerPoint (PPTX) generation.
  9. File Analyzer: accurate analysis of uploaded PDF, DOCX, XLSX, CSV, TXT, and images.
  10. Coding Assistant: clean HTML, CSS, JavaScript, TypeScript, React, Python, SQL generation and debugging.`;

function buildContentsParts(
  prompt: string,
  history: ChatTurn[],
  attachments: ParsedAttachment[],
  preferredLanguage?: string
) {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

  if (history.length > 0) {
    const recent = history.slice(-10);
    const historyTranscript = recent
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Madhu'}: ${turn.content.slice(0, 3000)}`)
      .join('\n\n');
    parts.push({ text: `Previous conversation context:\n${historyTranscript}\n\n---` });
  }

  for (const att of attachments) {
    if (att.inlineBase64 && att.inlineMimeType) {
      parts.push({
        inlineData: {
          mimeType: att.inlineMimeType,
          data: att.inlineBase64,
        },
      });
      parts.push({ text: `[Attached file: ${att.filename} — ${att.summaryInfo}]` });
    } else if (att.extractedText) {
      parts.push({
        text: `[Attached file: ${att.filename} — ${att.summaryInfo}]\nContent:\n${att.extractedText}\n---`,
      });
    }
  }

  const langHint =
    preferredLanguage && preferredLanguage !== 'Auto'
      ? `\n(User's preferred default language when not otherwise specified: ${preferredLanguage})`
      : '';

  parts.push({ text: `User Request: ${prompt}${langHint}` });
  return { parts };
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.toLowerCase().includes('high demand') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('UND_ERR_HEADERS_TIMEOUT') ||
    msg.includes('HeadersTimeoutError') ||
    msg.includes('AbortError') ||
    msg.toLowerCase().includes('timed out') ||
    msg.toLowerCase().includes('timeout') ||
    msg.includes('fetch failed')
  );
}

function isQuotaOrRateError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429');
}

async function withGeminiRetry<T>(operation: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (!isTransientGeminiError(err) || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
  throw lastError;
}

async function generateTextResilient(
  request: Omit<GenerateContentParameters, 'model'>,
  primaryModel = 'gemini-4-hydrogen'
): Promise<GenerateContentResponse> {
  const ai = getAiClient();
  const startedAt = Date.now();
  try {
    return await ai.models.generateContent({
      ...request,
      model: primaryModel,
    });
  } catch (primaryErr) {
    const isTransient = isTransientGeminiError(primaryErr);
    const isQuota = isQuotaOrRateError(primaryErr);
    if (!isTransient && !isQuota) {
      throw primaryErr;
    }

    const elapsed = Date.now() - startedAt;
    if (isTransient && !isQuota && elapsed < 5000) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        return await ai.models.generateContent({
          ...request,
          model: primaryModel,
        });
      } catch (retryErr) {
        if (!isTransientGeminiError(retryErr) && !isQuotaOrRateError(retryErr)) {
          throw retryErr;
        }
      }
    }

    const fallbackConfig = request.config ? { ...request.config } : undefined;
    if (fallbackConfig && 'thinkingConfig' in fallbackConfig) {
      delete fallbackConfig.thinkingConfig;
    }
    return await withGeminiRetry(() =>
      ai.models.generateContent({
        ...request,
        model: 'gemini-3.5-flash-lite',
        config: fallbackConfig,
      })
    );
  }
}

export async function generateMadhuResponse(params: {
  prompt: string;
  history: ChatTurn[];
  attachments: ParsedAttachment[];
  classification: TaskClassification;
  preferredLanguage?: string;
  actionType?: 'normal' | 'continue' | 'regenerate';
}): Promise<MadhuChatResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.');
  }

  const { prompt, history, attachments, classification, preferredLanguage, actionType } = params;
  const contents = buildContentsParts(prompt, history, attachments, preferredLanguage);

  const parseGeminiJsonSafely = <T extends Record<string, unknown>>(raw: string | undefined): T | null => {
    if (!raw || typeof raw !== 'string') return null;
    let cleaned = raw.trim();
    const fenceMatch = cleaned.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }
    try {
      const obj = JSON.parse(cleaned);
      return obj && typeof obj === 'object' ? (obj as T) : null;
    } catch {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          const slice = cleaned.slice(firstBrace, lastBrace + 1);
          const obj = JSON.parse(slice);
          return obj && typeof obj === 'object' ? (obj as T) : null;
        } catch {
          return null;
        }
      }
      return null;
    }
  };

  // Structured Document Generation Mode (DOCX / XLSX / PPTX)
  if (classification.needsStructuredArtifact === 'docx') {
    const response = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable Word (.docx) document. Generate a thorough, professionally written document structure inside the JSON artifact AND provide a helpful summary in replyMarkdown.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['heading', 'paragraphs'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'title', 'sections'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      title?: string;
      subtitle?: string;
      sections?: GeneratedDocxSpec['sections'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      return {
        taskType: 'docx_creator',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 60) || 'Document Draft',
        replyMarkdown:
          rawText ||
          'I drafted your document content, though structured DOCX packaging was unavailable for this output. You can export this text as PDF or TXT below.',
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Document')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.docx$/i, '') + '.docx';

    return {
      taskType: 'docx_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: String(parsed.suggestedTitle || parsed.title || 'Word Document').slice(0, 120),
      replyMarkdown:
        parsed.replyMarkdown ||
        `I have prepared **${parsed.title || 'your document'}** as a formatted Word document ready for download.`,
      artifact: {
        type: 'docx',
        filename: safeFilename,
        title: String(parsed.title || 'Document'),
        subtitle: String(parsed.subtitle || ''),
        sections: parsed.sections,
      },
    };
  }

  if (classification.needsStructuredArtifact === 'xlsx') {
    const response = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable Excel (.xlsx) workbook. Create realistic, well-organized sheets with headers, rows (including valid Excel formulas starting with '=' where useful), and explain the workbook cleanly in replyMarkdown.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            sheets: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                  rows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  notes: { type: Type.STRING },
                },
                required: ['name', 'headers', 'rows'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'sheets'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      sheets?: GeneratedXlsxSpec['sheets'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.sheets) || parsed.sheets.length === 0) {
      return {
        taskType: 'excel',
        taskLabel: 'Excel Expert',
        suggestedTitle: prompt.slice(0, 60) || 'Excel Solution',
        replyMarkdown:
          rawText ||
          'Here is the Excel guidance for your request. Please try asking again if you need a downloadable .xlsx file.',
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Workbook')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.xlsx$/i, '') + '.xlsx';

    return {
      taskType: 'excel',
      taskLabel: 'Excel Workbook Creator',
      suggestedTitle: String(parsed.suggestedTitle || 'Excel Workbook').slice(0, 120),
      replyMarkdown: parsed.replyMarkdown || 'I have created your downloadable Excel workbook.',
      artifact: {
        type: 'xlsx',
        filename: safeFilename,
        sheets: parsed.sheets,
      },
    };
  }

  if (classification.needsStructuredArtifact === 'pptx') {
    const response = await generateTextResilient({
      contents,
      config: {
        systemInstruction: `${MADHU_CORE_PERSONA}
The user is requesting a downloadable PowerPoint (.pptx) presentation. Create 6–10 crisp, executive-ready slides with clear slide titles, concise impactful bullet points, optional comparison tables, and speaker notes.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedTitle: { type: Type.STRING },
            replyMarkdown: { type: Type.STRING },
            filename: { type: Type.STRING },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            theme: { type: Type.STRING },
            slides: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                  speakerNotes: { type: Type.STRING },
                  tableHeaders: { type: Type.ARRAY, items: { type: Type.STRING } },
                  tableRows: {
                    type: Type.ARRAY,
                    items: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                },
                required: ['title', 'bullets'],
              },
            },
          },
          required: ['suggestedTitle', 'replyMarkdown', 'filename', 'title', 'slides'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = parseGeminiJsonSafely<{
      suggestedTitle?: string;
      replyMarkdown?: string;
      filename?: string;
      title?: string;
      subtitle?: string;
      theme?: string;
      slides?: GeneratedPptxSpec['slides'];
    }>(rawText);

    if (!parsed || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
      return {
        taskType: 'pptx_creator',
        taskLabel: classification.taskLabel,
        suggestedTitle: prompt.slice(0, 60) || 'Presentation Outline',
        replyMarkdown:
          rawText ||
          'I prepared your presentation outline as text. Let me know if you want to regenerate it as a downloadable .pptx deck.',
      };
    }

    const safeFilename =
      String(parsed.filename || 'Madhu_Presentation')
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/\.pptx$/i, '') + '.pptx';
    const validTheme = (['navy', 'violet', 'slate', 'light'].includes(String(parsed.theme))
      ? parsed.theme
      : 'navy') as GeneratedPptxSpec['theme'];

    return {
      taskType: 'pptx_creator',
      taskLabel: classification.taskLabel,
      suggestedTitle: String(parsed.suggestedTitle || parsed.title || 'Presentation').slice(0, 120),
      replyMarkdown:
        parsed.replyMarkdown ||
        `I have built your presentation **${parsed.title || 'Deck'}** with ${parsed.slides.length} slides.`,
      artifact: {
        type: 'pptx',
        filename: safeFilename,
        title: String(parsed.title || 'Presentation'),
        subtitle: String(parsed.subtitle || 'Generated by Madhu Assistant'),
        theme: validTheme,
        slides: parsed.slides,
      },
    };
  }

  // Standard rich intelligence mode
  const taskDirective =
    actionType === 'continue'
      ? 'Continue seamlessly from where your previous answer stopped without repeating earlier text.'
      : `Detected primary intent: ${classification.taskLabel} (${classification.taskType}). Respond using your best capability for this task:
- For Excel: give exact formula in a code block, explain step by step, provide a Markdown sample input table and expected output.
- For Writing/Correction: show the polished/corrected version clearly first, then list brief notes on key improvements if helpful.
- For Translation: deliver an accurate, natural translation preserving context, and offer tone variants if useful.
- For Reports: use executive Markdown formatting with headings, key metrics table, findings, and recommendations.
- For Problem Solving: root causes, step-by-step fix, alternative approaches, and risks.
- For Coding: clean, runnable code blocks with clear explanation.
- For PDF editing requests (merge/split/rotate/delete/reorder/annotate): explain how to use Madhu's built-in **PDF Studio** tab in the sidebar to edit and download the real modified PDF.`;

  const response = await generateTextResilient({
    contents,
    config: {
      systemInstruction: `${MADHU_CORE_PERSONA}

${taskDirective}

On the very first line of your output, include ONLY a compact routing tag in this exact format:
<!--TASK:${classification.taskType}|${classification.taskLabel}|Short 3-6 word chat title-->
Then immediately provide your complete, well-formatted Markdown response on the following lines.`,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const rawText = (response.text ?? '').trim();
  let taskType = classification.taskType;
  let taskLabel = classification.taskLabel;
  let suggestedTitle = prompt.slice(0, 56).trim() || 'New Conversation';
  let replyMarkdown = rawText;

  const headerMatch = rawText.match(/^<!--TASK:([a-z_]+)\|([^|]+)\|([^>]+)-->\s*\n?/i);
  if (headerMatch) {
    taskType = (headerMatch[1] as MadhuTaskType) || taskType;
    taskLabel = headerMatch[2].trim() || taskLabel;
    suggestedTitle = headerMatch[3].trim().slice(0, 80) || suggestedTitle;
    replyMarkdown = rawText.slice(headerMatch[0].length).trim();
  }

  return {
    taskType,
    taskLabel,
    suggestedTitle,
    replyMarkdown: replyMarkdown || 'I processed your request, though no text output was returned. Please try rephrasing.',
  };
}

export async function translateTextWithMadhu(params: {
  text: string;
  targetLanguage: string;
  tone?: 'formal' | 'conversational' | 'professional';
}): Promise<string> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  const tone = params.tone || 'professional';
  const response = await generateTextResilient({
    contents: `Translate the following text into ${params.targetLanguage} using a ${tone} tone. Preserve all Markdown formatting, code blocks, and meaning accurately.\n\n---\n${params.text}`,
    config: {
      systemInstruction:
        'You are Madhu Translation Engine. Return only the translated content accurately, preserving Markdown structure.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
  return (response.text ?? '').trim();
}

export async function generateImageWithMadhu(params: {
  prompt: string;
  aspectRatio?: string;
}): Promise<{ available: boolean; imageDataUrl?: string; message: string; requiresPaidKey?: boolean }> {
  if (!process.env.GEMINI_API_KEY) {
    return {
      available: false,
      message: 'GEMINI_API_KEY is not configured on the server.',
    };
  }

  const allowedRatios = new Set(['1:1', '3:4', '4:3', '9:16', '16:9']);
  const ratio = allowedRatios.has(params.aspectRatio || '') ? params.aspectRatio! : '1:1';

  try {
    const ai = getAiClient();
    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-image',
        contents: {
          parts: [{ text: params.prompt }],
        },
        config: {
          imageConfig: {
            aspectRatio: ratio,
          },
        },
      })
    );

    for (const part of response.candidates?.[0]?.content?.parts ?? []) {
      if (part.thought) continue;
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType ?? 'image/png';
        return {
          available: true,
          imageDataUrl: `data:${mime};base64,${part.inlineData.data}`,
          message: 'Image generated successfully.',
        };
      }
    }

    return {
      available: false,
      message: 'The image model did not return image bytes for this prompt.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTierOrQuota =
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('403') ||
      msg.includes('429') ||
      msg.toLowerCase().includes('billing') ||
      msg.toLowerCase().includes('paid');
    return {
      available: false,
      requiresPaidKey: isTierOrQuota,
      message: isTierOrQuota
        ? 'Gemini image-generation models require a billing-enabled API key in Settings > Secrets. Free-tier text intelligence remains active, and you can export custom SVG/PNG creatives in the Image Studio below.'
        : `Image generation unavailable: ${msg}`,
    };
  }
}
