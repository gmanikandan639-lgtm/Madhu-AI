import React, { useEffect, useRef, useState } from 'react';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Upload,
  RotateCw,
  ArrowUp,
  ArrowDown,
  Trash2,
  Download,
  FilePlus2,
  Scissors,
  MessageSquarePlus,
  Sparkles,
  FileText,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { analyzeFileApi } from '../services/apiClient';
import { downloadDocx } from '../services/documentGenerator';

interface PageItem {
  id: string;
  sourceDocIndex: number;
  sourcePageIndex: number;
  label: string;
  rotation: number;
  selected: boolean;
  annotation?: string;
}

export const PdfToolsView: React.FC<{ onFileProcessed?: (name: string, summary: string, bytes: number) => void }> = ({
  onFileProcessed,
}) => {
  const [sourceBuffers, setSourceBuffers] = useState<Array<{ name: string; bytes: Uint8Array }>>([]);
  const [pages, setPages] = useState<PageItem[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [editedBytes, setEditedBytes] = useState<Uint8Array | null>(null);
  const [hasEdits, setHasEdits] = useState(false);

  const [commentPageIdx, setCommentPageIdx] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [commentPosition, setCommentPosition] = useState<'top' | 'bottom'>('bottom');

  const [aiOutput, setAiOutput] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const primaryInputRef = useRef<HTMLInputElement>(null);
  const mergeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const rebuildPdfBytes = async (
    docs: Array<{ name: string; bytes: Uint8Array }>,
    pageList: PageItem[],
    markEdited: boolean
  ) => {
    if (docs.length === 0 || pageList.length === 0) {
      setEditedBytes(null);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      return;
    }

    const outPdf = await PDFDocument.create();
    const font = await outPdf.embedFont(StandardFonts.HelveticaBold);
    const loadedDocs = await Promise.all(docs.map((d) => PDFDocument.load(d.bytes)));

    for (const p of pageList) {
      const srcDoc = loadedDocs[p.sourceDocIndex];
      if (!srcDoc) continue;
      const [copied] = await outPdf.copyPages(srcDoc, [p.sourcePageIndex]);
      if (p.rotation % 360 !== 0) {
        const currentRot = copied.getRotation().angle;
        copied.setRotation(degrees((currentRot + p.rotation) % 360));
      }
      if (p.annotation && p.annotation.trim()) {
        const { width, height } = copied.getSize();
        const safeText = p.annotation.replace(/[^\x20-\x7E]/g, ' ').slice(0, 120);
        const yPos = commentPosition === 'top' ? height - 28 : 22;
        copied.drawRectangle({
          x: 24,
          y: yPos - 5,
          width: Math.min(width - 48, Math.max(160, safeText.length * 6.2 + 16)),
          height: 20,
          color: rgb(1, 0.96, 0.78),
          borderColor: rgb(0.85, 0.65, 0.12),
          borderWidth: 0.75,
        });
        copied.drawText(safeText, {
          x: 32,
          y: yPos,
          size: 9.5,
          font,
          color: rgb(0.15, 0.15, 0.2),
        });
      }
      outPdf.addPage(copied);
    }

    const bytes = await outPdf.save();
    setEditedBytes(bytes);
    if (markEdited) setHasEdits(true);

    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const nextUrl = URL.createObjectURL(blob);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  };

  const handleUploadPrimary = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setAiOutput(null);

    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setErrorMsg('Please select a valid .pdf file.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setErrorMsg('PDF exceeds 15 MB studio limit.');
      return;
    }

    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const doc = await PDFDocument.load(buf);
      const count = doc.getPageCount();
      const newDocs = [{ name: file.name, bytes: buf }];
      const newPages: PageItem[] = Array.from({ length: count }, (_, idx) => ({
        id: `p_${Date.now()}_${idx}`,
        sourceDocIndex: 0,
        sourcePageIndex: idx,
        label: `${file.name} — Page ${idx + 1}`,
        rotation: 0,
        selected: false,
      }));
      setSourceBuffers(newDocs);
      setPages(newPages);
      setHasEdits(false);
      await rebuildPdfBytes(newDocs, newPages, false);
      setStatusMsg(`Loaded "${file.name}" (${count} page${count === 1 ? '' : 's'}).`);
    } catch {
      setErrorMsg('Unable to parse this PDF. Ensure it is not password-encrypted or corrupted.');
    }
  };

  const handleMergePdf = async (file: File | undefined) => {
    if (!file || sourceBuffers.length === 0) return;
    setErrorMsg(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const doc = await PDFDocument.load(buf);
      const count = doc.getPageCount();
      const docIndex = sourceBuffers.length;
      const nextDocs = [...sourceBuffers, { name: file.name, bytes: buf }];
      const appended: PageItem[] = Array.from({ length: count }, (_, idx) => ({
        id: `p_${Date.now()}_${docIndex}_${idx}`,
        sourceDocIndex: docIndex,
        sourcePageIndex: idx,
        label: `${file.name} — Page ${idx + 1}`,
        rotation: 0,
        selected: false,
      }));
      const nextPages = [...pages, ...appended];
      setSourceBuffers(nextDocs);
      setPages(nextPages);
      await rebuildPdfBytes(nextDocs, nextPages, true);
      setStatusMsg(`Merged "${file.name}" (${count} pages added).`);
    } catch {
      setErrorMsg('Could not merge the selected PDF.');
    }
  };

  const rotatePage = async (index: number) => {
    const next = pages.map((p, i) => (i === index ? { ...p, rotation: (p.rotation + 90) % 360 } : p));
    setPages(next);
    await rebuildPdfBytes(sourceBuffers, next, true);
    setStatusMsg(`Rotated page ${index + 1} by 90°.`);
  };

  const movePage = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setPages(next);
    await rebuildPdfBytes(sourceBuffers, next, true);
    setStatusMsg(`Moved page to position ${target + 1}.`);
  };

  const deletePage = async (index: number) => {
    if (pages.length <= 1) {
      setErrorMsg('A PDF must contain at least 1 page.');
      return;
    }
    const next = pages.filter((_, i) => i !== index);
    setPages(next);
    await rebuildPdfBytes(sourceBuffers, next, true);
    setStatusMsg(`Removed page ${index + 1}.`);
  };

  const extractSelectedPages = async () => {
    const selected = pages.filter((p) => p.selected);
    if (selected.length === 0) {
      setErrorMsg('Select one or more pages first to split/extract.');
      return;
    }
    const outPdf = await PDFDocument.create();
    const loadedDocs = await Promise.all(sourceBuffers.map((d) => PDFDocument.load(d.bytes)));
    for (const p of selected) {
      const srcDoc = loadedDocs[p.sourceDocIndex];
      if (!srcDoc) continue;
      const [copied] = await outPdf.copyPages(srcDoc, [p.sourcePageIndex]);
      if (p.rotation % 360 !== 0) {
        copied.setRotation(degrees((copied.getRotation().angle + p.rotation) % 360));
      }
      outPdf.addPage(copied);
    }
    const bytes = await outPdf.save();
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Madhu_Extracted_Pages.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setStatusMsg(`Downloaded ${selected.length} extracted page(s) as Madhu_Extracted_Pages.pdf.`);
  };

  const applyAnnotation = async () => {
    if (!commentText.trim() || pages.length === 0) return;
    const idx = Math.max(0, Math.min(pages.length - 1, commentPageIdx));
    const next = pages.map((p, i) => (i === idx ? { ...p, annotation: commentText.trim() } : p));
    setPages(next);
    setCommentText('');
    await rebuildPdfBytes(sourceBuffers, next, true);
    setStatusMsg(`Added annotation note to page ${idx + 1}.`);
  };

  const handleDownloadEdited = () => {
    if (!editedBytes || !hasEdits) return;
    const base = sourceBuffers[0]?.name.replace(/\.pdf$/i, '') || 'Madhu_Document';
    const outName = `${base}_edited.pdf`;
    const blob = new Blob([editedBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    onFileProcessed?.(outName, `Edited PDF (${pages.length} pages)`, editedBytes.length);
  };

  const runAiPdfAction = async (mode: 'summarize' | 'extract' | 'to_docx') => {
    if (!editedBytes) return;
    setAiLoading(true);
    setErrorMsg(null);
    try {
      const pdfFile = new File([editedBytes.buffer as ArrayBuffer], sourceBuffers[0]?.name || 'document.pdf', {
        type: 'application/pdf',
      });
      const prompt =
        mode === 'extract'
          ? 'Extract all readable text from this PDF accurately, preserving headings and sections.'
          : mode === 'to_docx'
            ? 'Extract the full structured text and sections of this PDF cleanly so it can be converted into a Word document.'
            : 'Provide a clear, structured executive summary of this PDF including key points, figures, and takeaways.';

      const res = await analyzeFileApi(pdfFile, prompt);
      setAiOutput(res.analysis);

      if (mode === 'to_docx') {
        const lines = String(res.analysis || '').split('\n').filter((l) => l.trim().length > 0);
        const baseName = sourceBuffers[0]?.name.replace(/\.pdf$/i, '') || 'Converted_Document';
        await downloadDocx({
          type: 'docx',
          filename: `${baseName}.docx`,
          title: baseName.replace(/_/g, ' '),
          subtitle: 'Converted from PDF by Madhu Assistant',
          sections: [
            {
              heading: 'Extracted Document Content',
              paragraphs: lines,
            },
          ],
        });
        setStatusMsg(`Converted and downloaded "${baseName}.docx".`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to analyze PDF.');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              PDF Studio
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Preview, merge, split, rotate, reorder, delete, annotate, summarize, and convert PDFs with real binary output.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={primaryInputRef}
              type="file"
              accept=".pdf"
              onChange={(e) => handleUploadPrimary(e.target.files?.[0])}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => primaryInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              Upload PDF
            </button>

            {sourceBuffers.length > 0 && (
              <>
                <input
                  ref={mergeInputRef}
                  type="file"
                  accept=".pdf"
                  onChange={(e) => handleMergePdf(e.target.files?.[0])}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => mergeInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <FilePlus2 className="w-4 h-4" />
                  Merge Another PDF
                </button>
              </>
            )}

            {hasEdits && editedBytes && (
              <button
                type="button"
                onClick={handleDownloadEdited}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Download Edited PDF
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs sm:text-sm text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {statusMsg && (
          <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs sm:text-sm text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {sourceBuffers.length === 0 ? (
          <div
            onClick={() => primaryInputRef.current?.click()}
            className="cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] p-12 text-center space-y-3 hover:border-indigo-500 transition-colors"
          >
            <Upload className="w-10 h-10 mx-auto text-indigo-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Upload a PDF to start editing or analyzing
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              All page operations run directly with pdf-lib and produce genuine edited PDF files. Maximum 15 MB.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Controls & Page List */}
            <div className="lg:col-span-5 space-y-5">
              {/* AI Actions */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 space-y-3">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  AI Document Intelligence
                </h2>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => runAiPdfAction('summarize')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200 hover:bg-indigo-600/20 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Summarize PDF
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => runAiPdfAction('extract')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Extract Text
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => runAiPdfAction('to_docx')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Convert to DOCX
                  </button>
                </div>
                {aiLoading && (
                  <p className="text-xs text-indigo-500">Reading and processing PDF with Madhu...</p>
                )}
              </div>

              {/* Annotation Tool */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 space-y-3">
                <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Annotate / Add Comment Stamp
                </h2>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={commentPageIdx}
                    onChange={(e) => setCommentPageIdx(Number(e.target.value))}
                    className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                  >
                    {pages.map((p, idx) => (
                      <option key={p.id} value={idx}>
                        Page {idx + 1}
                      </option>
                    ))}
                  </select>
                  <select
                    value={commentPosition}
                    onChange={(e) => setCommentPosition(e.target.value as 'top' | 'bottom')}
                    className="px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                  >
                    <option value="bottom">Bottom Margin</option>
                    <option value="top">Top Margin</option>
                  </select>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Note or review comment..."
                    maxLength={120}
                    className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={applyAnnotation}
                    disabled={!commentText.trim()}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    Stamp
                  </button>
                </div>
              </div>

              {/* Page Organizer */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Pages ({pages.length})
                  </h2>
                  <button
                    type="button"
                    onClick={extractSelectedPages}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    Split / Extract Selected
                  </button>
                </div>

                <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-1">
                  {pages.map((p, idx) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60"
                    >
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={p.selected}
                          onChange={(e) =>
                            setPages((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, selected: e.target.checked } : item
                              )
                            )
                          }
                          className="rounded border-slate-400 text-indigo-600"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                            Page {idx + 1} · {p.label}
                          </div>
                          {(p.rotation > 0 || p.annotation) && (
                            <div className="text-[11px] text-indigo-500 truncate">
                              {p.rotation > 0 ? `Rotated ${p.rotation}°` : ''}
                              {p.rotation > 0 && p.annotation ? ' · ' : ''}
                              {p.annotation ? `Note: "${p.annotation}"` : ''}
                            </div>
                          )}
                        </div>
                      </label>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => rotatePage(idx)}
                          title="Rotate 90°"
                          className="p-1.5 rounded text-slate-500 hover:text-indigo-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => movePage(idx, -1)}
                          disabled={idx === 0}
                          title="Move up"
                          className="p-1.5 rounded text-slate-500 hover:text-indigo-500 disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => movePage(idx, 1)}
                          disabled={idx === pages.length - 1}
                          title="Move down"
                          className="p-1.5 rounded text-slate-500 hover:text-indigo-500 disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePage(idx)}
                          title="Delete page"
                          className="p-1.5 rounded text-slate-500 hover:text-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right Preview & AI Extraction */}
            <div className="lg:col-span-7 space-y-5">
              {previewUrl && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Live PDF Preview</span>
                    <span>{hasEdits ? 'Modified binary ready' : 'Original file'}</span>
                  </div>
                  <iframe
                    src={previewUrl}
                    title="PDF Preview"
                    className="w-full h-[520px] bg-slate-100 dark:bg-slate-950"
                  />
                </div>
              )}

              {aiOutput && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Extracted Analysis & Summary
                    </h3>
                  </div>
                  <div className="prose prose-sm prose-slate dark:prose-invert max-w-none">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{aiOutput}</ReactMarkdown>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
