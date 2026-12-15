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
  | 'general';

export interface TaskClassification {
  taskType: MadhuTaskType;
  taskLabel: string;
  needsStructuredArtifact: 'none' | 'docx' | 'xlsx' | 'pptx';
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
    };
  }

  // Uploaded file analysis
  if (hasFileAttachment) {
    if (fileExtension === 'xlsx' || fileExtension === 'xls' || fileExtension === 'csv') {
      return {
        taskType: 'excel',
        taskLabel: 'Spreadsheet Analysis',
        needsStructuredArtifact: 'none',
      };
    }
    return {
      taskType: 'file_analyzer',
      taskLabel: TASK_LABELS.file_analyzer,
      needsStructuredArtifact: 'none',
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
    };
  }

  return {
    taskType: 'general',
    taskLabel: TASK_LABELS.general,
    needsStructuredArtifact: 'none',
  };
}
