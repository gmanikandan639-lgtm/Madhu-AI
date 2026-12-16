export type MadhuTaskType =
  | 'writing'
  | 'translation'
  | 'excel'
  | 'report'
  | 'problem_solving'
  | 'creative'
  | 'pdf_tools'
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

export interface TaskClassification {
  taskType: MadhuTaskType;
  taskLabel: string;
  needsStructuredArtifact: 'none' | 'docx' | 'xlsx' | 'pptx';
  requiresLiveData: boolean;
}

export const TASK_LABELS: Record<MadhuTaskType, string> = {
  writing: 'Writing & Correction',
  translation: 'Language Translation',
  excel: 'Excel Expert',
  report: 'Report Generator',
  problem_solving: 'Problem Solver',
  creative: 'Story & Creative Writing',
  pdf_tools: 'PDF Studio',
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

export function classifyPrompt(
  prompt: string,
  hasFileAttachment: boolean,
  fileExtension?: string,
  requestedMode?: string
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
              : mapped === 'excel' && /\b(create|generate|build|make|download|export)\b.*\b(excel|xlsx|spreadsheet|workbook|sheet)\b/.test(lower)
                ? 'xlsx'
                : 'none',
        requiresLiveData: mapped.startsWith('live_'),
      };
    }
  }

  // Explicit downloadable presentation request
  if (
    /\b(powerpoint|pptx|slide\s*deck|presentation\s+slides|create\s+slides|make\s+slides|generate\s+slides)\b/.test(lower) &&
    !/\b(explain|what\s+is)\b/.test(lower)
  ) {
    return {
      taskType: 'pptx_creator',
      taskLabel: TASK_LABELS.pptx_creator,
      needsStructuredArtifact: 'pptx',
      requiresLiveData: false,
    };
  }

  // Explicit downloadable Word document request
  if (
    /\b(docx|word\s+doc(?:ument)?|downloadable\s+(?:letter|resume|proposal|report|document)|create\s+(?:a\s+)?(?:word|docx)|generate\s+(?:a\s+)?(?:word|docx))\b/.test(lower) ||
    (/\b(write|draft|create|prepare|generate)\b/.test(lower) &&
      /\b(formal\s+letter|leave\s+application|job\s+application|cover\s+letter|resume|business\s+proposal)\b/.test(lower) &&
      /\b(word|doc|docx|file|download)\b/.test(lower))
  ) {
    return {
      taskType: 'docx_creator',
      taskLabel: TASK_LABELS.docx_creator,
      needsStructuredArtifact: 'docx',
      requiresLiveData: false,
    };
  }

  // Explicit downloadable Excel workbook request
  if (
    /\b(xlsx|download\s+excel|create\s+(?:an?\s+)?excel\s+(?:file|sheet|workbook)|generate\s+(?:an?\s+)?excel\s+(?:file|sheet|workbook)|export\s+to\s+excel)\b/.test(lower)
  ) {
    return {
      taskType: 'excel',
      taskLabel: TASK_LABELS.excel,
      needsStructuredArtifact: 'xlsx',
      requiresLiveData: false,
    };
  }

  // PDF editing / tools
  if (
    /\b(edit\s+(?:this\s+)?pdf|merge\s+pdf|split\s+pdf|rotate\s+pdf|reorder\s+pdf|delete\s+pages|extract\s+pages|annotate\s+pdf|pdf\s+to\s+word|pdf\s+tool)\b/.test(lower)
  ) {
    return {
      taskType: 'pdf_tools',
      taskLabel: TASK_LABELS.pdf_tools,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Image generation request
  if (
    /\b(generate\s+(?:an?\s+)?(?:image|poster|banner|illustration|picture|graphic|logo|artwork)|create\s+(?:an?\s+)?(?:image|poster|banner|illustration|social\s+media\s+creative)|draw\s+(?:a|an|me))\b/.test(lower)
  ) {
    return {
      taskType: 'image_creator',
      taskLabel: TASK_LABELS.image_creator,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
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
      };
    }
    return {
      taskType: 'file_analyzer',
      taskLabel: TASK_LABELS.file_analyzer,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Translation
  if (
    /\b(translate|translation|in\s+tamil|into\s+tamil|in\s+hindi|into\s+hindi|in\s+telugu|into\s+telugu|in\s+malayalam|into\s+malayalam|in\s+english|into\s+english|tamil\s+to\s+english|english\s+to\s+tamil|convert\s+to\s+(?:tamil|hindi|telugu|malayalam|spanish|french))\b/.test(lower)
  ) {
    return {
      taskType: 'translation',
      taskLabel: TASK_LABELS.translation,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Excel formulas & troubleshooting
  if (
    /\b(excel|xlookup|vlookup|sumif|countif|index\s*match|pivot\s*table|spreadsheet|formula|tat\b|#n\/a|#value!|#ref!|conditional\s+formatting|google\s+sheets)\b/.test(lower)
  ) {
    return {
      taskType: 'excel',
      taskLabel: TASK_LABELS.excel,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // LIVE CRICKET INTELLIGENCE (High Priority)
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
    };
  }

  // LIVE WEATHER INTELLIGENCE
  if (
    /\b(weather|temperature|rain\s+forecast|will\s+it\s+rain|humidity|forecast|monsoon|cyclone|heatwave|uv\s+index|climate\s+now|weather\s+alert)\b/.test(
      lower
    ) ||
    /(வானிலை|மழை|வெப்பநிலை)/.test(prompt)
  ) {
    return {
      taskType: 'live_weather',
      taskLabel: TASK_LABELS.live_weather,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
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
    };
  }

  // LIVE NEWS & ANNOUNCEMENTS
  if (
    /\b(latest\s+news|today'?s?\s+news|breaking\s+news|news\s+updates|india\s+news|world\s+news|business\s+news|tech(?:nology)?\s+news|sports\s+news|government\s+announcement|pib\s+release|headlines\s+today)\b/.test(
      lower
    ) ||
    /(இன்றைய\s+செய்திகள்|புதிய\s+செய்தி|செய்திகள்)/.test(prompt)
  ) {
    return {
      taskType: 'live_news',
      taskLabel: TASK_LABELS.live_news,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
    };
  }

  // Coding assistant
  if (
    /\b(code|bug|debug|error|exception|typescript|javascript|react|python|sql|html|css|api|function|algorithm|regex|component|database\s+query|stack\s*trace)\b/.test(lower)
  ) {
    return {
      taskType: 'coding',
      taskLabel: TASK_LABELS.coding,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Report generator
  if (
    /\b(monthly\s+report|daily\s+report|performance\s+report|management\s+report|business\s+report|executive\s+summary|meeting\s+minutes|mom\b|quarterly\s+review|audit\s+report)\b/.test(lower)
  ) {
    return {
      taskType: 'report',
      taskLabel: TASK_LABELS.report,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Writing & correction
  if (
    /\b(correct\s+(?:this|my|the)|grammar|proofread|rewrite|rephrase|paraphrase|whatsapp|email\s+draft|draft\s+(?:an?\s+)?email|resume|cover\s+letter|polish\s+this|professional\s+tone)\b/.test(lower)
  ) {
    return {
      taskType: 'writing',
      taskLabel: TASK_LABELS.writing,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // Creative writing
  if (
    /\b(story|children'?s\s+story|bedtime|poem|poetry|script|ad\s+copy|advertisement|caption|fable|dialogue|creative\s+writing)\b/.test(lower)
  ) {
    return {
      taskType: 'creative',
      taskLabel: TASK_LABELS.creative,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  // LIVE WEB RESEARCH (current events, policies, company/product research, latest developments)
  if (
    /\b(today|right\s+now|currently|latest|recent|2025|2026|current\s+price|current\s+rate|who\s+is\s+the\s+current|company\s+details|about\s+company|government\s+scheme|circular|notification|regulation|policy|search\s+online|web\s+search|look\s+up|find\s+out\s+current)\b/.test(
      lower
    ) ||
    /(தற்போதைய|இப்போது|சமீபத்திய|இன்று)/.test(prompt)
  ) {
    return {
      taskType: 'live_research',
      taskLabel: TASK_LABELS.live_research,
      needsStructuredArtifact: 'none',
      requiresLiveData: true,
    };
  }

  // Problem solver
  if (
    /\b(problem|issue|troubleshoot|root\s+cause|not\s+working|how\s+to\s+fix|solve|solution|steps\s+to\s+resolve|failing)\b/.test(lower)
  ) {
    return {
      taskType: 'problem_solving',
      taskLabel: TASK_LABELS.problem_solving,
      needsStructuredArtifact: 'none',
      requiresLiveData: false,
    };
  }

  return {
    taskType: 'general',
    taskLabel: TASK_LABELS.general,
    needsStructuredArtifact: 'none',
    requiresLiveData: false,
  };
}
