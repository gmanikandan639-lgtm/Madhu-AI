import React from 'react';
import { Download, Trash2, FileText, FolderOpen } from 'lucide-react';
import type { SavedFileRecord } from '../services/firestoreService';
import {
  downloadDocx,
  downloadPptx,
  downloadTxt,
  downloadXlsx,
  type GeneratedArtifactSpec,
} from '../services/documentGenerator';

interface SavedFilesViewProps {
  files: SavedFileRecord[];
  isSignedIn: boolean;
  onOpenAuth: () => void;
  onDeleteFile: (id: string) => void;
}

export const SavedFilesView: React.FC<SavedFilesViewProps> = ({
  files,
  isSignedIn,
  onOpenAuth,
  onDeleteFile,
}) => {
  const handleDownload = async (file: SavedFileRecord) => {
    if (!file.payloadJson) {
      downloadTxt(file.summary || file.name, `${file.name}.txt`);
      return;
    }
    try {
      const parsed = JSON.parse(file.payloadJson) as GeneratedArtifactSpec;
      if (parsed.type === 'docx') await downloadDocx(parsed);
      else if (parsed.type === 'xlsx') downloadXlsx(parsed);
      else if (parsed.type === 'pptx') await downloadPptx(parsed);
      else downloadTxt(file.summary, `${file.name}.txt`);
    } catch {
      downloadTxt(file.summary || file.payloadJson, `${file.name}.txt`);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Saved Files & Document History
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Private to your account. Re-download generated Word, Excel, PowerPoint, and PDF records anytime.
          </p>
        </div>

        {!isSignedIn ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-8 text-center space-y-3">
            <FolderOpen className="w-9 h-9 mx-auto text-indigo-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Sign in to access your Saved Files
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Your documents and chat history are stored privately in Firestore under your account.
            </p>
            <button
              type="button"
              onClick={onOpenAuth}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
            >
              Sign In
            </button>
          </div>
        ) : files.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-8 text-center space-y-2">
            <FileText className="w-9 h-9 mx-auto text-slate-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              No saved files yet
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ask Madhu to create a Word document, Excel workbook, or PowerPoint presentation and click &ldquo;Save to Files&rdquo;.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-semibold">File Name</th>
                  <th className="py-3 px-4 font-semibold">Type</th>
                  <th className="py-3 px-4 font-semibold">Source</th>
                  <th className="py-3 px-4 font-semibold">Created</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs sm:text-sm">
                {files.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                      <div>{file.name}</div>
                      {file.summary && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-md">
                          {file.summary}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 uppercase text-xs font-mono text-slate-600 dark:text-slate-300">
                      {file.fileType}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">
                      {file.source.replace('_', ' ')}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {new Date(file.createdAtMs).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                      {file.payloadJson && (
                        <button
                          type="button"
                          onClick={() => handleDownload(file)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteFile(file.id)}
                        aria-label={`Delete ${file.name}`}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
