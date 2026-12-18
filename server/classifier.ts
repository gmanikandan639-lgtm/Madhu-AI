export type MadhuTaskType =
  | 'writing'
  | 'translation'
  | 'excel'
  | 'report'
  | 'problem_solving'
  | 'creative'
  | 'pdf_tools'
  | 'pdf_creator'
  | 'docx_creator'
  | 'pptx_creator'
  | 'image_creator'
  | 'file_analyzer'
  | 'coding'
  | 'live_cricket'
  | 'live_weather'
  | 'live_finance'
  | 'live_news'
  | 'live_research'
  | 'general';

export interface ClassifierTurnContext {
  role: 'user' | 'assistant';
  content: string;
}

export interface TaskClassification {
  taskType: MadhuTaskType;
  taskLabel: string;
  needsStructuredArtifact: 'none' | 'docx' | 'xlsx' | 'pptx' | 'pdf';
  requiresLiveData: boolean;
  confidence: 'high' | 'medium' | 'low';
  missingInfoPrompt?: string;
}

export const TASK_LABELS: Record<MadhuTaskType, string> = {
  writing: 'Writing & Correction',
  translation: 'Language Translation',
  excel: 'Excel Expert',
  report: 'Report Generator',
  problem_solving: 'Problem Solver',
  creative: 'Story & Creative Writing',
  pdf_tools: 'PDF Studio',
  pdf_creator: 'PDF Document Creator',
  docx_creator: 'Word Document Creator',
  pptx_creator: 'PowerPoint Creator',
  image_creator: 'Image Creator',
  file_analyzer: 'File Analyzer',
  coding: 'Coding Assistant',
  live_cricket: 'Live Cricket Intelligence',
  live_weather: 'Live Weather Intelligence',
  live_finance: 'Live Finance & Banking',
  live_news: 'Live News & Updates',
  live_research: 'Live Web Research',
  general: 'General Intelligence',
};

function hasPriorSubstantiveTurn(history: ClassifierTurnContext[]): boolean {
  return history.some((t) => t.content.trim().length > 12);
}

function detectFollowUpContextTask(
  lower: string,
  history: ClassifierTurnContext[]
): TaskClassification | null {
  if (history.length === 0) return null;

  const recentText = history
    .slice(-4)
    .map((h) => h.content.toLowerCase())
    .join('\n');

  const refersToPrior =
    /\b(that|this|above|previous|it|same|them|those)\b/.test(lower) ||
    lower.split(/\s+/).length <= 8;

  if (!refersToPrior) return null;

  // Export/convert prior response into downloadable file
  if (/\b(pptx|powerpoint|slide|slides|deck|presentation)\b/.test(lower)) {
    return {
      taskType: 'pptx_creator',
      taskLabel: TASK_LABELS.pptx_creator,
      needsStructuredArtifact: 'pptx',
      requiresLiveData: false,
      confidence: 'high',
    };
  }
  if (/\b(docx|word\s*(?:doc|file|document)?)\b/.test(lower)) {
    return {
      taskType: 'docx_creator',
      taskLabel: TASK_LABELS.docx_creator,
      needsStructuredArtifact: 'docx',
      requiresLiveData: false,
      confidence: 'high',
    };
  }
  if (/\b(xlsx|excel|spreadsheet|workbook)\b/.test(lower)) {
    return {
      taskType: 'excel',
      taskLabel: TASK_LABELS.excel,
      needsStructuredArtifact: 'xlsx',
      requiresLiveData: false,
      confidence: 'high',
    };
  }
  if (/\b(pdf|downloadable\s+pdf|save\s+as\s+pdf|export\s+(?:to\s+|as\s+)?pdf)\b/.test(lower)) {
    return {
      taskType: 'pdf_creator',
      taskLabel: TASK_LABELS.pdf_creator,
      needsStructuredArtifact: 'pdf',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Follow-up translation on previous answer
  if (
    /\b(tamil|hindi|telugu|malayalam|english|spanish|french|kannada|arabic)\b/.test(lower) &&
    /\b(translate|convert|say|in|into|version|language|now)\b/.test(lower)
  ) {
    return {
      taskType: 'translation',
      taskLabel: TASK_LABELS.translation,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Follow-up on live weather thread (e.g. "what about Mumbai?" or "and tomorrow?")
  if (
    /(temperature|humidity|rain\s+chance|feels\s+like|open-meteo|weather|forecast)/.test(recentText) &&
    (/\b(tomorrow|weekend|tonight|what\s+about|how\s+about|and\s+in|now\s+check)\b/.test(lower) ||
      lower.split(/\s+/).length <= 5)
  ) {
    return {
      taskType: 'live_weather',
      taskLabel: TASK_LABELS.live_weather,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // Follow-up on live cricket thread (e.g. "who is bowling?" / "bowling figures?")
  if (
    /(cricket|odi|t20|wickets|overs|run\s+rate|cricinfo|batting|innings)/.test(recentText) &&
    /\b(score|batting|bowling|wicket|wickets|over|overs|run\s+rate|who|target|update|status)\b/.test(lower)
  ) {
    return {
      taskType: 'live_cricket',
      taskLabel: TASK_LABELS.live_cricket,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // Follow-up on live currency thread (e.g. "what about 250?" or "in EUR?")
  if (
    /(exchange\s+rate|converted|usd|inr|eur|gbp|aed)/.test(recentText) &&
    (/\b(usd|inr|eur|gbp|aed|sgd|sar|jpy|aud|cad)\b/.test(lower) || /\b\d+(?:\.\d+)?\b/.test(lower))
  ) {
    return {
      taskType: 'live_finance',
      taskLabel: TASK_LABELS.live_finance,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  return null;
}

function detectMissingEssentialInput(
  taskType: MadhuTaskType,
  prompt: string,
  hasFileAttachment: boolean,
  history: ClassifierTurnContext[]
): string | undefined {
  if (hasFileAttachment || hasPriorSubstantiveTurn(history)) {
    return undefined;
  }

  const cleaned = prompt.trim().toLowerCase().replace(/[?.!,]+$/g, '').trim();
  const wordCount = cleaned ? cleaned.split(/\s+/).length : 0;

  if (taskType === 'translation') {
    const bareTranslationOnly =
      wordCount <= 5 &&
      /^(please\s+)?(translate|convert|translation)(\s+(this|it|text|sentence|message))?(\s+(to|into)\s+[a-z]+)?$/.test(
        cleaned
      );
    if (bareTranslationOnly) {
      return 'I would be happy to translate for you. Could you share the **text you want translated** and the **target language** (for example: Tamil, English, Hindi, Telugu, or Malayalam)?';
    }
  }

  if (taskType === 'writing') {
    const bareWritingOnly =
      wordCount <= 5 &&
      /^(please\s+)?(correct|proofread|rewrite|rephrase|polish|draft|write)(\s+(this|it|my\s+email|my\s+letter|email|message|text))?$/.test(
        cleaned
      );
    if (bareWritingOnly) {
      return 'Please paste the **draft text or message** you want me to improve (or tell me the recipient and purpose for a new draft, and whether you prefer formal or casual tone).';
    }
  }

  if (taskType === 'pptx_creator') {
    const bareSlidesOnly =
      wordCount <= 5 &&
      /^(create|make|generate|build)(\s+a|\s+an)?\s*(powerpoint|pptx|presentation|slides|slide\s*deck)$/.test(
        cleaned
      );
    if (bareSlidesOnly) {
      return 'I can build a downloadable PowerPoint deck right away. What **topic or title** should the presentation cover (and roughly how many slides or audience do you prefer)?';
    }
  }

  if (taskType === 'docx_creator') {
    const bareDocxOnly =
      wordCount <= 5 &&
      /^(create|make|generate|write)(\s+a|\s+an)?\s*(word\s*(?:doc|document|file)|docx)$/.test(cleaned);
    if (bareDocxOnly) {
      return 'I can generate a downloadable Word document (.docx). What **document type and topic** do you need (for example: project proposal, leave application, cover letter, or report)?';
    }
  }

  if (taskType === 'coding') {
    const bareDebugOnly =
      wordCount <= 5 &&
      /^(fix|debug|solve|check)(\s+(this|my))?\s*(code|bug|error|issue|script)$/.test(cleaned);
    if (bareDebugOnly) {
      return 'Please paste the **code snippet or error message** (and mention what language/framework you are using) so I can pinpoint the bug and provide a working fix.';
    }
  }

  if (taskType === 'image_creator') {
    const bareImageOnly =
      wordCount <= 4 &&
      /^(create|generate|make|draw)(\s+a|\s+an)?\s*(image|picture|poster|banner|logo|illustration)$/.test(
        cleaned
      );
    if (bareImageOnly) {
      return 'Sure! Please describe **what should appear in the image** (subject, style, colors, or text on a poster/logo) so I can create it for you.';
    }
  }

  return undefined;
}

export function classifyPrompt(
  prompt: string,
  hasFileAttachment: boolean,
  fileExtension?: string,
  requestedMode?: string,
  history: ClassifierTurnContext[] = []
): TaskClassification {
  const lower = prompt.toLowerCase();

  if (requestedMode && requestedMode !== 'auto') {
    const modeMap: Record<string, MadhuTaskType> = {
      writing: 'writing',
      translation: 'translation',
      excel: 'excel',
      report: 'report',
      problem_solving: 'problem_solving',
      creative: 'creative',
      pdf_tools: 'pdf_tools',
      pdf_creator: 'pdf_creator',
      docx_creator: 'docx_creator',
      pptx_creator: 'pptx_creator',
      image_creator: 'image_creator',
      file_analyzer: 'file_analyzer',
      coding: 'coding',
      live_cricket: 'live_cricket',
      live_weather: 'live_weather',
      live_finance: 'live_finance',
      live_news: 'live_news',
      live_research: 'live_research',
    };
    const mapped = modeMap[requestedMode];
    if (mapped) {
      return {
        taskType: mapped,
        taskLabel: TASK_LABELS[mapped],
        needsStructuredArtifact:
          mapped === 'docx_creator'
            ? 'docx'
            : mapped === 'pptx_creator'
              ? 'pptx'
              : mapped === 'pdf_creator'
                ? 'pdf'
                : mapped === 'excel' &&
                    /\b(create|generate|build|make|download|export)\b.*\b(excel|xlsx|spreadsheet|workbook|sheet)\b/.test(
                      lower
                    )
                  ? 'xlsx'
                  : 'none',
        requiresLiveData: mapped.startsWith('live_'),
        confidence: 'high',
        missingInfoPrompt: detectMissingEssentialInput(mapped, prompt, hasFileAttachment, history),
      };
    }
  }

  // Context-aware follow-up routing (before falling back to standalone rules)
  const followUp = detectFollowUpContextTask(lower, history);
  if (followUp) {
    return followUp;
  }

  // Explicit downloadable PowerPoint presentation request
  if (
    (/\b(powerpoint|pptx|slide\s*deck|pitch\s+deck|presentation\s+slides|create\s+slides|make\s+slides|generate\s+slides|slides?\s+about|slides?\s+on)\b/.test(
      lower
    ) ||
      (/\b(create|make|generate|build|prepare|export)\b/.test(lower) && /\bppt\b|\bdeck\b/.test(lower))) &&
    !/\b(explain|what\s+is)\b/.test(lower)
  ) {
    return {
      taskType: 'pptx_creator',
      taskLabel: TASK_LABELS.pptx_creator,
      needsStructuredArtifact: 'pptx',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('pptx_creator', prompt, hasFileAttachment, history),
    };
  }

  // Explicit downloadable Word document request
  if (
    /\b(docx|word\s+doc(?:ument)?|word\s+file|downloadable\s+(?:letter|resume|proposal|report|document)|(?:create|generate|export|save|make)\s+(?:a\s+|an\s+|as\s+)?(?:word|docx))\b/.test(
      lower
    ) ||
    (/\b(write|draft|create|prepare|generate)\b/.test(lower) &&
      /\b(formal\s+letter|leave\s+application|job\s+application|cover\s+letter|resume|business\s+proposal)\b/.test(
        lower
      ) &&
      /\b(word|doc|docx|file|download)\b/.test(lower))
  ) {
    return {
      taskType: 'docx_creator',
      taskLabel: TASK_LABELS.docx_creator,
      needsStructuredArtifact: 'docx',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('docx_creator', prompt, hasFileAttachment, history),
    };
  }

  // Explicit downloadable Excel workbook request
  if (
    /\b(xlsx|download\s+excel|export\s+(?:to|as)\s+excel|(?:create|generate|build|make)\s+(?:an?\s+)?(?:downloadable\s+)?(?:excel|spreadsheet|workbook|sheet)(?:\s+file)?)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'excel',
      taskLabel: TASK_LABELS.excel,
      needsStructuredArtifact: 'xlsx',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Explicit downloadable PDF document creation (vs PDF editing studio)
  if (
    /\b((?:create|generate|make|export|prepare|download|save)\s+(?:a\s+|an\s+|this\s+|as\s+)?(?:downloadable\s+)?pdf(?:\s+(?:report|file|document|summary|guide|letter))?)\b/.test(
      lower
    ) &&
    !/\b(merge|split|rotate|reorder|delete\s+pages|extract\s+pages|annotate)\b/.test(lower)
  ) {
    return {
      taskType: 'pdf_creator',
      taskLabel: TASK_LABELS.pdf_creator,
      needsStructuredArtifact: 'pdf',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Visual PDF editing tools (merge, split, rotate, annotate)
  if (
    /\b(edit\s+(?:this\s+|my\s+)?pdfs?|merge\s+(?:two\s+|multiple\s+)?pdfs?|split\s+pdfs?|rotate\s+pdfs?|reorder\s+pdfs?|delete\s+pages|extract\s+pages|annotate\s+pdfs?|pdf\s+to\s+word|pdf\s+tool|pdf\s+studio)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'pdf_tools',
      taskLabel: TASK_LABELS.pdf_tools,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Image generation request
  if (
    /\b((?:generate|create|make|design|draw|render|visualize)\s+(?:a\s+|an\s+|me\s+(?:a|an)\s+)?(?:ai\s+)?(?:image|poster|banner|illustration|picture|graphic|logo|artwork|thumbnail|wallpaper|avatar|icon))\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'image_creator',
      taskLabel: TASK_LABELS.image_creator,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('image_creator', prompt, hasFileAttachment, history),
    };
  }

  // Uploaded file analysis
  if (hasFileAttachment) {
    if (fileExtension === 'xlsx' || fileExtension === 'xls' || fileExtension === 'csv') {
      return {
        taskType: 'excel',
        taskLabel: 'Spreadsheet Analysis',
        needsStructuredArtifact: 'none',
        requiresLiveData: false,
        confidence: 'high',
      };
    }
    return {
      taskType: 'file_analyzer',
      taskLabel: TASK_LABELS.file_analyzer,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Explicit Translation
  if (
    /\b(translate|translation|say\s+this\s+in|how\s+do\s+you\s+say|meaning\s+in\s+(?:tamil|hindi|telugu|malayalam|english|spanish|french)|tamil\s+to\s+english|english\s+to\s+tamil|hindi\s+to\s+english|english\s+to\s+hindi|convert\s+(?:this\s+|text\s+)?(?:to|into)\s+(?:tamil|hindi|telugu|malayalam|kannada|english|spanish|french))\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'translation',
      taskLabel: TASK_LABELS.translation,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('translation', prompt, hasFileAttachment, history),
    };
  }

  // Excel formulas & spreadsheet questions
  if (
    /\b(excel|xlookup|vlookup|hlookup|sumif|sumifs|countif|countifs|index\s*match|pivot\s*table|spreadsheet|formula|tat\b|#n\/a|#value!|#ref!|#div\/0!|conditional\s+formatting|google\s+sheets|column\s+[a-z]\b|cells?\s+[a-z]\d)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'excel',
      taskLabel: TASK_LABELS.excel,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // LIVE CRICKET INTELLIGENCE
  if (
    /\b(cricket|odi\s+score|t20\s+score|test\s+score|live\s+score|scorecard|who\s+is\s+batting|who\s+is\s+bowling|run\s+rate|required\s+run\s+rate|runs\s+required\s+to\s+win|current\s+partnership|last\s+five\s+overs|last\s+5\s+overs|overs\s+completed|wickets|ipl|wpl|bcci|icc|cricket\s+schedule|upcoming\s+cricket)\b/.test(
      lower
    ) ||
    /\b(india|australia|england|sri\s+lanka|pakistan|new\s+zealand|south\s+africa|west\s+indies|bangladesh|afghanistan|csk|rcb|mi|kkr)\s+(?:vs|v\/s|versus)\s+(india|australia|england|sri\s+lanka|pakistan|new\s+zealand|south\s+africa|west\s+indies|bangladesh|afghanistan|csk|rcb|mi|kkr)\b/.test(
      lower
    ) ||
    /(கிரிக்கெட்|ஸ்கோர்|மேட்ச்|இந்தியா\s+ஸ்கோர்)/.test(prompt)
  ) {
    return {
      taskType: 'live_cricket',
      taskLabel: TASK_LABELS.live_cricket,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // LIVE WEATHER INTELLIGENCE
  if (
    /\b(weather|temperature|rain\s+forecast|will\s+it\s+rain|is\s+it\s+raining|raining\s+in|how\s+hot\s+is|wind\s+speed|humidity|forecast|monsoon|cyclone|heatwave|uv\s+index|climate\s+now|climate\s+today|climate\s+in|weather\s+alert)\b/.test(
      lower
    ) ||
    /(வானிலை|மழை|வெப்பநிலை)/.test(prompt)
  ) {
    return {
      taskType: 'live_weather',
      taskLabel: TASK_LABELS.live_weather,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // LIVE FINANCE, CURRENCY, GOLD, RBI & BANKING
  if (
    /\b(gold\s+rate|gold\s+price|silver\s+rate|silver\s+price|22k\s+gold|24k\s+gold|exchange\s+rate|currency\s+rate|forex|nifty|sensex|stock\s+market|share\s+price|rbi|reserve\s+bank|repo\s+rate|banking\s+regulation|banking\s+regulations|banking\s+circular|banking\s+news|loan\s+interest|fd\s+rate|home\s+loan\s+rate|sebi)\b/.test(
      lower
    ) ||
    /\b\d+(?:\.\d+)?\s*(?:usd|inr|eur|gbp|aed|sgd|sar|jpy|aud|cad)\s+(?:to|into|in)\s+(?:usd|inr|eur|gbp|aed|sgd|sar|jpy|aud|cad)\b/.test(
      lower
    ) ||
    /\bconvert\s+.*?\b(?:usd|inr|eur|gbp|aed|sgd|sar|jpy|aud|cad|dollars?|rupees?|euros?|pounds?)\b/.test(
      lower
    ) ||
    /(தங்கம்\s+விலை|வெள்ளி\s+விலை|டாலர்\s+மதிப்பு|வங்கி\s+செய்தி|ரிசர்வ்\s+வங்கி)/.test(prompt)
  ) {
    return {
      taskType: 'live_finance',
      taskLabel: TASK_LABELS.live_finance,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // LIVE NEWS & ANNOUNCEMENTS
  if (
    /\b(latest\s+news|today'?s?\s+news|breaking\s+news|news\s+updates|(?:tech(?:nology)?|ai|software|business|india|world)\s+(?:news|updates)|sports\s+news|government\s+announcement|pib\s+release|headlines\s+today)\b/.test(
      lower
    ) ||
    /(இன்றைய\s+செய்திகள்|புதிய\s+செய்தி|செய்திகள்)/.test(prompt)
  ) {
    return {
      taskType: 'live_news',
      taskLabel: TASK_LABELS.live_news,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // Coding assistant
  if (
    /\b(code|bug|debug|error|exception|typescript|javascript|react|next\.?js|node\.?js|python|sql|html|css|tailwind|api|function|algorithm|regex|component|database\s+query|stack\s*trace|debounce|useeffect|docker|git)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'coding',
      taskLabel: TASK_LABELS.coding,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('coding', prompt, hasFileAttachment, history),
    };
  }

  // Report generator
  if (
    /\b(monthly\s+report|daily\s+report|weekly\s+report|performance\s+report|management\s+report|business\s+report|executive\s+summary|meeting\s+minutes|mom\b|quarterly\s+review|audit\s+report|kpi\s+report)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'report',
      taskLabel: TASK_LABELS.report,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // Writing & correction (broad natural phrasing included)
  if (
    /\b(correct\s+(?:this|my|the)|grammar|proofread|rewrite|rephrase|paraphrase|whatsapp|email\s+draft|draft\s+(?:an?\s+)?email|write\s+(?:an?\s+)?(?:email|letter|message|note|reply|apology|resignation|leave|bio|profile)|resume|cover\s+letter|polish\s+this|professional\s+tone|sound\s+(?:polite|professional|formal|friendly|concise)|make\s+(?:this|it)\s+(?:polite|formal|professional|shorter|clearer))\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'writing',
      taskLabel: TASK_LABELS.writing,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
      missingInfoPrompt: detectMissingEssentialInput('writing', prompt, hasFileAttachment, history),
    };
  }

  // Creative writing
  if (
    /\b(story|children'?s\s+story|bedtime|poem|poetry|script|ad\s+copy|advertisement|caption|fable|dialogue|creative\s+writing)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'creative',
      taskLabel: TASK_LABELS.creative,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  // LIVE WEB RESEARCH (current events, policies, company/product research, latest developments)
  if (
    /\b(today|right\s+now|currently|latest|recent|2025|2026|current\s+price|current\s+rate|who\s+is\s+the\s+current|company\s+(?:details|info|information|news|updates)|about\s+(?:a\s+)?company|government\s+scheme|circular|notification|regulation|policy|search\s+online|web\s+search|look\s+up|find\s+(?:out\s+)?(?:current|latest))\b/.test(
      lower
    ) ||
    /(தற்போதைய|இப்போது|சமீபத்திய|இன்று)/.test(prompt)
  ) {
    return {
      taskType: 'live_research',
      taskLabel: TASK_LABELS.live_research,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
      confidence: 'high',
    };
  }

  // Problem solver
  if (
    /\b(problem|issue|troubleshoot|root\s+cause|not\s+working|how\s+to\s+fix|solve|solution|steps\s+to\s+resolve|failing|why\s+is\s+my)\b/.test(
      lower
    )
  ) {
    return {
      taskType: 'problem_solving',
      taskLabel: TASK_LABELS.problem_solving,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
      confidence: 'high',
    };
  }

  return {
    taskType: 'general',
    taskLabel: TASK_LABELS.general,
    needsStructuredArtifact: 'none',
    requiresLiveData: false,
    confidence: 'low',
  };
}
