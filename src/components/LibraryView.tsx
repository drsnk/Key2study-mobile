import React, { useRef, useState } from 'react';
import { Bookmark, Eraser, FileUp, Plus, Search, Trash2, X } from 'lucide-react';
import { DocumentRecord, ImportProgress } from '../types';
import { formatBytes, formatTimestamp } from '../lib/storage';
import { computeDocumentMastery } from '../lib/quizEngine';

interface LibraryViewProps {
  documents: DocumentRecord[];
  importProgress: ImportProgress | null;
  errorMessage: string | null;
  removeWatermarksOnImport: boolean;
  onToggleRemoveWatermarks: () => void;
  onDismissError: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onLoadSamplePdf: () => void;
  onOpenDocument: (hash: string) => void;
  onDeleteDocument: (hash: string) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  documents,
  importProgress,
  errorMessage,
  removeWatermarksOnImport,
  onToggleRemoveWatermarks,
  onDismissError,
  onImportFiles,
  onLoadSamplePdf,
  onOpenDocument,
  onDeleteDocument,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteHash, setConfirmDeleteHash] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const filteredDocs = documents.filter((doc) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return doc.title.toLowerCase().includes(q) || doc.fileName.toLowerCase().includes(q);
  });

  const totalBytes = documents.reduce((acc, d) => acc + (d.fileSize || 0), 0);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onImportFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (files.length > 0) {
      onImportFiles(files);
    }
  };

  return (
    <main
      className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden multi-file PDF input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        onChange={handleFileChange}
        className="hidden"
        aria-hidden="true"
      />

      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-[var(--bg-canvas)]/95 border-2 border-dashed border-[var(--accent)] flex items-center justify-center pointer-events-none">
          <div className="text-center p-8">
            <FileUp className="w-9 h-9 mx-auto mb-3 text-[var(--accent)]" strokeWidth={1.5} />
            <p className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Drop PDFs to Import
            </p>
          </div>
        </div>
      )}

      {/* Import progress banner */}
      {importProgress?.active && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-2.5">
          <div className="max-w-6xl mx-auto">
            <div className="flex items-center justify-between gap-4 text-xs mb-1.5">
              <span className="font-medium text-[var(--text-primary)] truncate">
                {importProgress.currentFileIndex}/{importProgress.totalFiles} · {importProgress.fileName}
              </span>
              <span className="font-mono-tabular text-[var(--text-secondary)] shrink-0">
                {importProgress.stage === 'hashing' && 'Hashing'}
                {importProgress.stage === 'cleaning' && 'Cleaning watermarks'}
                {importProgress.stage === 'storing' && 'Saving'}
                {importProgress.stage === 'parsing' && 'Indexing'}
                {importProgress.stage === 'done' && 'Done'} · {importProgress.percent}%
              </span>
            </div>
            <div className="w-full h-[2px] bg-[var(--border-subtle)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-150"
                style={{ width: `${importProgress.percent}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Error banner */}
      {errorMessage && (
        <div
          className={`border-b border-[var(--danger)] bg-[var(--danger-soft)] px-5 pb-2.5 ${
            importProgress?.active ? 'pt-2.5' : 'pt-[calc(0.75rem+env(safe-area-inset-top,0px))]'
          }`}
        >
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            <p className="text-xs font-medium text-[var(--danger)]">{errorMessage}</p>
            <button
              type="button"
              onClick={onDismissError}
              className="w-8 h-8 flex items-center justify-center text-[var(--danger)] hover:opacity-75 cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div
        className={`max-w-6xl mx-auto px-3.5 sm:px-5 pb-[calc(9.5rem+env(safe-area-inset-bottom,0px))] ${
          importProgress?.active || errorMessage
            ? 'pt-4'
            : 'pt-[calc(0.875rem+env(safe-area-inset-top,0px))]'
        }`}
      >
        {/* Streamlined Utility Bar (shown when documents exist; no redundant Library heading) */}
        {documents.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 mb-3.5 sm:mb-4 border-b border-[var(--border-subtle)]">
            <div className="relative w-full sm:flex-1 sm:max-w-sm">
              <Search className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search PDFs..."
                aria-label="Filter documents"
                className="w-full h-11 sm:h-9 pl-9 sm:pl-8 pr-10 sm:pr-8 text-sm sm:text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear filter"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 sm:w-7 sm:h-7 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
              <span className="text-xs sm:text-[11px] font-mono-tabular text-[var(--text-muted)] whitespace-nowrap">
                {documents.length} {documents.length === 1 ? 'PDF' : 'PDFs'} · {formatBytes(totalBytes)}
              </span>

              <button
                type="button"
                role="switch"
                aria-checked={removeWatermarksOnImport}
                onClick={onToggleRemoveWatermarks}
                title="Automatically strip watermarks when importing PDFs"
                className={`h-11 sm:h-9 px-3 sm:px-2.5 border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  removeWatermarksOnImport
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>De-watermark</span>
              </button>
            </div>
          </div>
        )}

        {/* Empty State */}
        {documents.length === 0 ? (
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-8 max-w-lg mt-2">
            <h1 className="font-display text-base font-semibold text-[var(--text-primary)]">
              No PDFs imported
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
              Drop Question Bank PDFs anywhere or import from Files. Stored offline on your device.
            </p>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 mt-4">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(importProgress?.active)}
                className="h-11 sm:h-10 px-4 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
              >
                <FileUp className="w-4 h-4" />
                <span>Import PDFs</span>
              </button>
              <div className="grid grid-cols-2 sm:flex items-center gap-2">
                <button
                  type="button"
                  onClick={onLoadSamplePdf}
                  disabled={Boolean(importProgress?.active)}
                  className="h-11 sm:h-10 px-3.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-medium whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
                >
                  Try Sample PDF
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={removeWatermarksOnImport}
                  onClick={onToggleRemoveWatermarks}
                  title="Automatically strip watermarks when importing PDFs"
                  className={`h-11 sm:h-10 px-3 border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                    removeWatermarksOnImport
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>De-watermark</span>
                </button>
              </div>
            </div>
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-5 text-xs text-[var(--text-secondary)]">
            No documents match “{searchQuery}”.
          </div>
        ) : (
          /* Clean 3-column grid on iPad Landscape, 1-column cards on phones */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3">
            {filteredDocs.map((doc) => {
              const isConfirming = confirmDeleteHash === doc.hash;
              const progressPct =
                doc.pageCount > 0
                  ? Math.min(100, Math.round((doc.lastScrollPage / doc.pageCount) * 100))
                  : 0;
              const mastery = computeDocumentMastery(doc);

              return (
                <article
                  key={doc.hash}
                  className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] transition-colors flex flex-col justify-between min-h-[124px] sm:min-h-[136px] relative group"
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!isConfirming) onOpenDocument(doc.hash);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !isConfirming) {
                        e.preventDefault();
                        onOpenDocument(doc.hash);
                      }
                    }}
                    className="flex-1 p-3.5 flex flex-col justify-between cursor-pointer text-left"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-display text-[15px] sm:text-[14px] font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                        {doc.title}
                      </h2>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteHash(isConfirming ? null : doc.hash);
                        }}
                        aria-label={`Remove ${doc.title}`}
                        title="Remove from local storage"
                        className="w-11 h-11 sm:w-8 sm:h-8 -mt-2 -mr-2 sm:-mt-1 sm:-mr-1 shrink-0 flex items-center justify-center text-[var(--text-secondary)] opacity-85 sm:opacity-80 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={1.75} />
                      </button>
                    </div>

                    <div className="mt-3 sm:mt-4 pt-2.5 border-t border-[var(--border-subtle)]/70 space-y-0.5 font-mono-tabular text-xs sm:text-[11px]">
                      <div className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span>
                            {doc.pageCount}p · {doc.sectionCount}{' '}
                            {doc.sectionCount === 1 ? 'sec' : 'secs'}
                          </span>
                          {(doc.bookmarkedQuestions?.length ?? 0) > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[var(--accent)] font-semibold"
                              title={`${doc.bookmarkedQuestions!.length} bookmarked questions`}
                            >
                              · <Bookmark className="w-3 h-3 fill-current" />
                              {doc.bookmarkedQuestions!.length}
                            </span>
                          )}
                          {mastery.attempted > 0 && (
                            <span
                              className="text-[var(--success)] font-semibold whitespace-nowrap"
                              title={`${mastery.mastered}/${mastery.total} mastered (${mastery.accuracyPct}% accuracy)`}
                            >
                              · {mastery.masteryPct}%
                            </span>
                          )}
                        </span>
                        <span className="text-[var(--text-muted)] shrink-0">
                          {formatBytes(doc.fileSize)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[var(--text-muted)]">
                        <span>{formatTimestamp(doc.lastOpenedAt)}</span>
                        <span>
                          p.{doc.lastScrollPage}/{doc.pageCount}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Inline delete confirmation bar or 2px progress hairline */}
                  {isConfirming ? (
                    <div className="border-t border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--danger)]">Remove?</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteHash(null)}
                          className="h-10 sm:h-8 px-3.5 sm:px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteHash(null);
                            onDeleteDocument(doc.hash);
                          }}
                          className="h-10 sm:h-8 px-3.5 sm:px-2.5 bg-[var(--danger)] text-[var(--danger-fg)] text-xs font-semibold cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="w-full h-[2px] bg-[var(--border-subtle)]/60">
                      <div
                        className="h-full bg-[var(--accent)]"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating + Add/Import Button fixed bottom-right with safe-area clearance */}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={Boolean(importProgress?.active)}
        aria-label="Import PDF files"
        title="Import PDF files"
        className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] right-4 sm:bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:right-6 z-30 w-14 h-14 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] border border-[var(--border-strong)] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
      >
        <Plus className="w-7 h-7" strokeWidth={2} />
      </button>
    </main>
  );
};

