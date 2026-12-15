import path from 'path';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';

export interface ParsedAttachment {
  filename: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  extractedText?: string;
  inlineBase64?: string;
  inlineMimeType?: string;
  summaryInfo: string;
}

const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'xlsx',
  'xls',
  'csv',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'webp',
]);

const ALLOWED_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/csv',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/octet-stream', // fallback when browser omits specific mime; extension still checked strictly
]);

export function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'upload.txt');
  return base.replace(/[^a-zA-Z0-9._\- ]/g, '_').slice(0, 120) || 'upload.txt';
}

export async function parseUploadedBuffer(
  buffer: Buffer,
  originalName: string,
  mimeType: string,
  maxBytes = 10 * 1024 * 1024
): Promise<ParsedAttachment> {
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds the maximum allowed limit of ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }

  const cleanName = sanitizeFilename(originalName);
  const ext = path.extname(cleanName).replace('.', '').toLowerCase();

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported file type (.${ext || 'unknown'}). Allowed formats: PDF, DOCX, XLSX, CSV, TXT, PNG, JPG, WEBP.`);
  }

  if (mimeType && !ALLOWED_MIMES.has(mimeType.toLowerCase())) {
    throw new Error(`Disallowed file MIME type (${mimeType}).`);
  }

  // Image files
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp') {
    const resolvedMime =
      ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return {
      filename: cleanName,
      extension: ext,
      mimeType: resolvedMime,
      sizeBytes: buffer.length,
      inlineBase64: buffer.toString('base64'),
      inlineMimeType: resolvedMime,
      summaryInfo: `Image (${ext.toUpperCase()}, ${(buffer.length / 1024).toFixed(1)} KB)`,
    };
  }

  // PDF files (sent natively as PDF inlineData to Gemini for high-accuracy extraction & analysis)
  if (ext === 'pdf') {
    // Verify PDF magic header %PDF
    const header = buffer.subarray(0, 5).toString('ascii');
    if (!header.startsWith('%PDF')) {
      throw new Error('Invalid PDF file signature.');
    }
    return {
      filename: cleanName,
      extension: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: buffer.length,
      inlineBase64: buffer.toString('base64'),
      inlineMimeType: 'application/pdf',
      summaryInfo: `PDF document (${(buffer.length / 1024).toFixed(1)} KB)`,
    };
  }

  // DOCX files
  if (ext === 'docx') {
    const result = await mammoth.extractRawText({ buffer });
    const text = (result.value || '').trim().slice(0, 45000);
    if (!text) {
      throw new Error('Could not extract readable text from this Word document.');
    }
    return {
      filename: cleanName,
      extension: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: buffer.length,
      extractedText: text,
      summaryInfo: `Word document (${text.length.toLocaleString()} characters extracted)`,
    };
  }

  // Excel / CSV files
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheetSummaries: string[] = [];
    let totalRows = 0;

    for (const sheetName of workbook.SheetNames.slice(0, 5)) {
      const sheet = workbook.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet);
      const rows = csv.split('\n').filter((r) => r.trim().length > 0);
      totalRows += rows.length;
      const preview = rows.slice(0, 120).join('\n');
      sheetSummaries.push(`--- Sheet: ${sheetName} (${rows.length} rows) ---\n${preview}`);
    }

    const combined = sheetSummaries.join('\n\n').slice(0, 45000);
    return {
      filename: cleanName,
      extension: ext,
      mimeType: mimeType || 'text/csv',
      sizeBytes: buffer.length,
      extractedText: combined,
      summaryInfo: `Spreadsheet (${workbook.SheetNames.length} sheet(s), ${totalRows} total rows)`,
    };
  }

  // Plain TXT
  const text = buffer.toString('utf-8').trim().slice(0, 45000);
  if (!text) {
    throw new Error('Uploaded text file is empty.');
  }
  return {
    filename: cleanName,
    extension: 'txt',
    mimeType: 'text/plain',
    sizeBytes: buffer.length,
    extractedText: text,
    summaryInfo: `Text file (${text.length.toLocaleString()} characters)`,
  };
}
