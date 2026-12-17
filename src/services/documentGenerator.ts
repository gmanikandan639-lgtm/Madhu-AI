import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import * as XLSX from 'xlsx';
import PptxGenJS from 'pptxgenjs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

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

export interface GeneratedPdfSpec {
  type: 'pdf';
  filename: string;
  title: string;
  contentMarkdown: string;
}

export type GeneratedArtifactSpec =
  | GeneratedDocxSpec
  | GeneratedXlsxSpec
  | GeneratedPptxSpec
  | GeneratedPdfSpec;

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadDocx(spec: GeneratedDocxSpec): Promise<void> {
  const children: Paragraph[] = [
    new Paragraph({
      text: spec.title || 'Document',
      heading: HeadingLevel.TITLE,
      spacing: { after: 140 },
    }),
  ];

  if (spec.subtitle) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: spec.subtitle,
            italics: true,
            color: '475569',
            size: 24,
          }),
        ],
        spacing: { after: 280 },
      })
    );
  }

  for (const section of spec.sections) {
    children.push(
      new Paragraph({
        text: section.heading,
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 120 },
      })
    );

    for (const para of section.paragraphs || []) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: para, size: 22 })],
          spacing: { after: 120 },
        })
      );
    }

    for (const bullet of section.bullets || []) {
      children.push(
        new Paragraph({
          text: bullet,
          bullet: { level: 0 },
          spacing: { after: 80 },
        })
      );
    }
  }

  const doc = new Document({
    creator: 'Madhu – Super Intelligent Assistant',
    title: spec.title,
    sections: [{ properties: {}, children }],
  });

  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, spec.filename.endsWith('.docx') ? spec.filename : `${spec.filename}.docx`);
}

export function downloadXlsx(spec: GeneratedXlsxSpec): void {
  const wb = XLSX.utils.book_new();

  for (const sheetSpec of spec.sheets) {
    const aoa: Array<Array<string | number>> = [];
    if (sheetSpec.headers && sheetSpec.headers.length > 0) {
      aoa.push(sheetSpec.headers);
    }
    for (const row of sheetSpec.rows || []) {
      aoa.push(
        row.map((cell) => {
          const trimmed = String(cell ?? '').trim();
          if (trimmed.startsWith('=')) return trimmed;
          const asNum = Number(trimmed);
          if (trimmed !== '' && !Number.isNaN(asNum) && /^-?\d+(\.\d+)?$/.test(trimmed)) {
            return asNum;
          }
          return trimmed;
        })
      );
    }

    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Convert '=' strings into real Excel formula cells
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    for (let R = range.s.r; R <= range.e.r; R++) {
      for (let C = range.s.c; C <= range.e.c; C++) {
        const addr = XLSX.utils.encode_cell({ r: R, c: C });
        const cell = ws[addr];
        if (cell && typeof cell.v === 'string' && cell.v.startsWith('=')) {
          ws[addr] = { t: 'n', f: cell.v.slice(1) };
        }
      }
    }

    ws['!cols'] = (sheetSpec.headers || []).map(() => ({ wch: 20 }));
    const safeSheetName = (sheetSpec.name || 'Sheet1').replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet1';
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
  }

  const fname = spec.filename.endsWith('.xlsx') ? spec.filename : `${spec.filename}.xlsx`;
  XLSX.writeFile(wb, fname);
}

export async function downloadPptx(spec: GeneratedPptxSpec): Promise<void> {
  const pptx = new PptxGenJS();
  pptx.author = 'Madhu – Super Intelligent Assistant';
  pptx.title = spec.title;
  pptx.layout = 'LAYOUT_16x9';

  const palettes: Record<
    GeneratedPptxSpec['theme'],
    { bg: string; surface: string; title: string; body: string; accent: string }
  > = {
    navy: { bg: '0B1120', surface: '131C31', title: 'F8FAFC', body: 'CBD5E1', accent: '6366F1' },
    violet: { bg: '130D24', surface: '1E1638', title: 'F8FAFC', body: 'DDD6FE', accent: '8B5CF6' },
    slate: { bg: '111827', surface: '1F2937', title: 'F9FAFB', body: 'D1D5DB', accent: '3B82F6' },
    light: { bg: 'F8FAFC', surface: 'FFFFFF', title: '0F172A', body: '334155', accent: '4F46E5' },
  };
  const pal = palettes[spec.theme] || palettes.navy;

  // Title Slide
  const cover = pptx.addSlide();
  cover.background = { color: pal.bg };
  cover.addShape(pptx.ShapeType.rect, { x: 0.7, y: 1.5, w: 0.12, h: 2.3, fill: { color: pal.accent } });
  cover.addText(spec.title, {
    x: 1.05,
    y: 1.5,
    w: 8.2,
    h: 1.4,
    fontSize: 34,
    bold: true,
    color: pal.title,
    fontFace: 'Arial',
  });
  cover.addText(spec.subtitle || 'Prepared with Madhu – Super Intelligent Assistant', {
    x: 1.05,
    y: 3.0,
    w: 8.2,
    h: 0.8,
    fontSize: 16,
    color: pal.body,
    fontFace: 'Arial',
  });

  // Content Slides
  for (let i = 0; i < spec.slides.length; i++) {
    const s = spec.slides[i];
    const slide = pptx.addSlide();
    slide.background = { color: pal.bg };

    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 10, h: 0.95, fill: { color: pal.surface } });
    slide.addText(s.title, {
      x: 0.6,
      y: 0.18,
      w: 8.3,
      h: 0.6,
      fontSize: 22,
      bold: true,
      color: pal.title,
      fontFace: 'Arial',
    });
    slide.addText(`${i + 1} / ${spec.slides.length}`, {
      x: 9.0,
      y: 0.25,
      w: 0.6,
      h: 0.4,
      fontSize: 11,
      color: pal.body,
      align: 'right',
    });

    const hasTable = Array.isArray(s.tableHeaders) && s.tableHeaders.length > 0 && Array.isArray(s.tableRows);

    if (s.bullets && s.bullets.length > 0) {
      slide.addText(
        s.bullets.map((b) => ({
          text: b,
          options: { bullet: true, breakLine: true, paraSpaceAfter: 10 },
        })),
        {
          x: 0.65,
          y: 1.25,
          w: hasTable ? 4.4 : 8.7,
          h: 3.9,
          fontSize: 15,
          color: pal.body,
          valign: 'top',
          fontFace: 'Arial',
        }
      );
    }

    if (hasTable && s.tableHeaders && s.tableRows) {
      const rows = [
        s.tableHeaders.map((h) => ({
          text: h,
          options: { bold: true, fill: { color: pal.accent }, color: 'FFFFFF' },
        })),
        ...s.tableRows.slice(0, 6).map((r) =>
          r.map((cell) => ({
            text: String(cell),
            options: { fill: { color: pal.surface }, color: pal.body },
          }))
        ),
      ];
      slide.addTable(rows, {
        x: s.bullets?.length ? 5.3 : 0.65,
        y: 1.3,
        w: s.bullets?.length ? 4.1 : 8.7,
        fontSize: 11,
        border: { pt: 0.5, color: '334155' },
      });
    }

    if (s.speakerNotes) {
      slide.addNotes(s.speakerNotes);
    }
  }

  const fname = spec.filename.endsWith('.pptx') ? spec.filename : `${spec.filename}.pptx`;
  await pptx.writeFile({ fileName: fname });
}

function sanitizePdfText(text: string): string {
  // Standard WinAnsi fonts only support Latin-1 range cleanly; replace unsupported Unicode safely
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ');
}

export async function downloadPdfFromMarkdown(
  title: string,
  markdownContent: string,
  filename: string
): Promise<void> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 50;
  const maxWidth = pageWidth - margin * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const cleanTitle = sanitizePdfText(title || 'Madhu Document');
  page.drawText(cleanTitle.slice(0, 80), {
    x: margin,
    y,
    size: 18,
    font: boldFont,
    color: rgb(0.08, 0.12, 0.22),
  });
  y -= 28;

  const plainLines = sanitizePdfText(
    markdownContent
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/`{1,3}/g, '')
  ).split('\n');

  const lineHeight = 15;
  const fontSize = 10.5;

  for (const rawLine of plainLines) {
    const words = rawLine.split(/\s+/);
    let currentLine = '';
    const wrapped: string[] = [];

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
      } else {
        if (currentLine) wrapped.push(currentLine);
        currentLine = word;
      }
    }
    if (currentLine || rawLine === '') wrapped.push(currentLine);

    for (const line of wrapped) {
      if (y < margin + 20) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }
      if (line) {
        page.drawText(line, {
          x: margin,
          y,
          size: fontSize,
          font,
          color: rgb(0.15, 0.18, 0.25),
        });
      }
      y -= lineHeight;
    }
  }

  const bytes = await pdfDoc.save();
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  triggerBlobDownload(blob, filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}

export function downloadTxt(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, filename.endsWith('.txt') ? filename : `${filename}.txt`);
}
