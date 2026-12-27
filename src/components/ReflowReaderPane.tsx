import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Eye,
  EyeOff,
  FileText,
  Maximize2,
  Minus,
  Plus,
  StickyNote,
  Table2,
  X,
} from 'lucide-react';
import { PdfDocumentProxy, PdfRenderTask } from '../lib/pdfjs';
import { getMasteryStatus, isChoiceMatchingAnswer } from '../lib/quizEngine';
import {
  createReflowPageCache,
  extractPageReflowQuestions,
  ReflowPageCache,
  ReflowPdfSlice,
  ReflowQuestionBlock,
} from '../lib/textReflow';
import { QuestionAnchor, QuestionMasteryRecord } from '../types';
import { ImageLightbox } from './ImageLightbox';

interface ReflowReaderPaneProps {
  pdfDoc: PdfDocumentProxy;
  sectionTitle: string;
  questions: QuestionAnchor[];
  activeQuestionKey: string | null;
  bookmarkedKeys: Set<string>;
  revealedInlineKeys: Set<string>;
  quizProgress?: Record<string, QuestionMasteryRecord>;
  questionNotes?: Record<string, string>;
  invertMediaInDarkMode?: boolean;
  fontSize: number;
  cropTopFrac: number;
  cropBottomFrac: number;
  bottomInsetClass: string;
  onChangeFontSize: (next: number) => void;
  onSelectQuestion: (q: QuestionAnchor) => void;
  onToggleRevealQuestion: (q: QuestionAnchor) => void;
  onAnswerQuestion?: (q: QuestionAnchor, choiceLabel: string, isCorrect: boolean) => void;
  onSaveNote?: (q: QuestionAnchor, noteText: string) => void;
  onToggleBookmarkQuestion: (q: QuestionAnchor) => void;
  onJumpToExplanation: (q: QuestionAnchor) => void;
  onViewInPdf: (q: QuestionAnchor) => void;
}

export interface QuestionVisualSnippetProps {
  pdfDoc: PdfDocumentProxy;
  slice: ReflowPdfSlice;
  invertInDarkMode?: boolean;
  onZoom?: (slice: ReflowPdfSlice) => void;
}

/**
 * Renders a crisp high-DPI crop of a detected PDF image, table, or full question slice.
 * Handles multi-page questions seamlessly when multiple slices are stacked inside a card.
 */
export const QuestionVisualSnippet: React.FC<QuestionVisualSnippetProps> = ({
  pdfDoc,
  slice,
  invertInDarkMode = false,
  onZoom,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let task: PdfRenderTask | null = null;
    let offscreen: HTMLCanvasElement | null = null;

    const renderSnippet = async () => {
      try {
        const page = await pdfDoc.getPage(slice.page);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseVp = page.getViewport({ scale: 1.0 });
        const containerW = Math.max(240, canvas.parentElement?.clientWidth || 340);
        const xFracSpan = Math.max(0.35, Math.min(1, slice.x1Norm - slice.x0Norm));
        // Scale so the cropped image/table fills the card width crisply (capped for mobile RAM)
        const scale = Math.min(2.6, (containerW / (baseVp.width * xFracSpan)));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale });

        offscreen = document.createElement('canvas');
        offscreen.width = Math.max(1, Math.floor(vp.width * dpr));
        offscreen.height = Math.max(1, Math.floor(vp.height * dpr));
        const offCtx = offscreen.getContext('2d', { alpha: false });
        if (!offCtx) return;
        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

        task = page.render({
          canvasContext: offCtx,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await task.promise;
        if (cancelled) return;

        const cropX = Math.max(0, Math.floor(slice.x0Norm * offscreen.width));
        const cropW = Math.max(
          1,
          Math.min(offscreen.width - cropX, Math.floor(xFracSpan * offscreen.width))
        );
        const cropY = Math.max(0, Math.floor(slice.y0Norm * offscreen.height));
        const ySpan = Math.max(0.03, slice.y1Norm - slice.y0Norm);
        const cropH = Math.max(
          1,
          Math.min(offscreen.height - cropY, Math.ceil(ySpan * offscreen.height))
        );

        canvas.width = cropW;
        canvas.height = cropH;
        const liveCtx = canvas.getContext('2d', { alpha: false });
        if (liveCtx) {
          liveCtx.drawImage(offscreen, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
        }
        setLoaded(true);
      } catch {
        // Ignore cancellation
      } finally {
        if (offscreen) {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      }
    };

    renderSnippet();
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, slice.page, slice.x0Norm, slice.y0Norm, slice.x1Norm, slice.y1Norm]);

  return (
    <div
      role={onZoom ? 'button' : undefined}
      tabIndex={onZoom ? 0 : undefined}
      onClick={
        onZoom
          ? (e) => {
              e.stopPropagation();
              onZoom(slice);
            }
          : undefined
      }
      onKeyDown={
        onZoom
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onZoom(slice);
              }
            }
          : undefined
      }
      title={onZoom ? 'Tap to zoom diagram' : undefined}
      className={`relative border border-[var(--border-subtle)] bg-white overflow-hidden ${
        onZoom ? 'cursor-zoom-in group' : ''
      } ${loaded ? 'min-h-0' : 'min-h-[84px]'}`}
    >
      <canvas
        ref={canvasRef}
        style={
          invertInDarkMode
            ? { filter: 'invert(0.9) hue-rotate(180deg) brightness(0.95)' }
            : undefined
        }
        className={`block w-full h-auto transition-opacity duration-150 ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {onZoom && loaded && (
        <span
          className="absolute right-1.5 bottom-1.5 w-6 h-6 bg-black/55 text-white flex items-center justify-center opacity-75 group-hover:opacity-100 pointer-events-none"
          aria-hidden="true"
        >
          <Maximize2 className="w-3 h-3" strokeWidth={2} />
        </span>
      )}
    </div>
  );
};

export const ReflowReaderPane: React.FC<ReflowReaderPaneProps> = ({
  pdfDoc,
  sectionTitle,
  questions,
  activeQuestionKey,
  bookmarkedKeys,
  revealedInlineKeys,
  quizProgress,
  questionNotes,
  invertMediaInDarkMode = false,
  fontSize,
  cropTopFrac,
  cropBottomFrac,
  bottomInsetClass,
  onChangeFontSize,
  onSelectQuestion,
  onToggleRevealQuestion,
  onAnswerQuestion,
  onSaveNote,
  onToggleBookmarkQuestion,
  onJumpToExplanation,
  onViewInPdf,
}) => {
  const [blocks, setBlocks] = useState<Map<string, ReflowQuestionBlock>>(() => new Map());
  const extractedPagesRef = useRef<Set<number>>(new Set());
  const pageCacheRef = useRef<ReflowPageCache>(createReflowPageCache());
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [visibleSnippetKeys, setVisibleSnippetKeys] = useState<Set<string>>(() => new Set());
  const [forceSnippetKeys, setForceSnippetKeys] = useState<Set<string>>(() => new Set());
  const [pickedChoices, setPickedChoices] = useState<Record<string, string>>({});
  const [lightboxSlice, setLightboxSlice] = useState<ReflowPdfSlice | null>(null);
  const [openNoteKeys, setOpenNoteKeys] = useState<Set<string>>(() => new Set());
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  // Group questions by page so we extract each PDF page once and know cross-page boundaries
  const questionsByPage = useMemo(() => {
    const map = new Map<number, QuestionAnchor[]>();
    for (const q of questions) {
      const list = map.get(q.page) ?? [];
      list.push(q);
      map.set(q.page, list);
    }
    return map;
  }, [questions]);

  // Reset cache when pdfDoc changes
  useEffect(() => {
    extractedPagesRef.current = new Set();
    pageCacheRef.current = createReflowPageCache();
    setBlocks(new Map());
    setForceSnippetKeys(new Set());
    setVisibleSnippetKeys(new Set());
    setPickedChoices({});
  }, [pdfDoc]);

  // Extract visible pages (prioritizing pages around active question first)
  useEffect(() => {
    let cancelled = false;
    const pages = Array.from(questionsByPage.keys()).sort((a, b) => a - b);
    if (pages.length === 0) return;

    const activePage = activeQuestionKey ? parseInt(activeQuestionKey.split(':')[0], 10) : pages[0];
    const prioritized = [...pages].sort(
      (a, b) => Math.abs(a - (activePage || pages[0])) - Math.abs(b - (activePage || pages[0]))
    );

    const run = async () => {
      for (const pageNum of prioritized) {
        if (cancelled) break;
        if (extractedPagesRef.current.has(pageNum)) continue;
        extractedPagesRef.current.add(pageNum);
        const qs = questionsByPage.get(pageNum) ?? [];
        try {
          const pageMap = await extractPageReflowQuestions(
            pdfDoc,
            pageNum,
            qs,
            questionsByPage,
            cropTopFrac,
            cropBottomFrac,
            pageCacheRef.current
          );
          if (cancelled) break;
          setBlocks((prev) => {
            const next = new Map(prev);
            for (const [k, v] of pageMap) {
              next.set(k, v);
            }
            return next;
          });
        } catch {
          extractedPagesRef.current.delete(pageNum);
        }
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, questionsByPage, activeQuestionKey, cropTopFrac, cropBottomFrac]);

  // Observe visible question cards so PDF table/image snippets render lazily right before entering view
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root) return;

    if (typeof IntersectionObserver === 'undefined') {
      setVisibleSnippetKeys(new Set(questions.map((q) => `${q.page}:${q.qNo}`)));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleSnippetKeys((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const key = entry.target.getAttribute('data-qkey');
            if (!key) continue;
            if (entry.isIntersecting && !next.has(key)) {
              next.add(key);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '500px 0px' }
    );

    for (const el of cardRefs.current.values()) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [questions, blocks.size]);

  // Smoothly scroll active question card into view when navigating via Prev/Next/Key
  useEffect(() => {
    if (!activeQuestionKey) return;
    const el = cardRefs.current.get(activeQuestionKey);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeQuestionKey]);

  const clampFont = (val: number) => Math.min(22, Math.max(13, val));

  return (
    <div
      ref={scrollContainerRef}
      className={`flex-1 min-h-0 overflow-y-auto overscroll-x-none bg-[var(--bg-canvas)] pt-[calc(0.5rem+env(safe-area-inset-top,0px))] ${bottomInsetClass}`}
    >
      {/* Quiet non-sticky header (scrolls away cleanly so questions use the full screen) */}
      <div className="max-w-2xl mx-auto px-4 pt-2 pb-2 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/60">
        <div className="min-w-0">
          <p className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">
            {questions.length} Qs · {sectionTitle}
          </p>
        </div>
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => onChangeFontSize(clampFont(fontSize - 1))}
            disabled={fontSize <= 13}
            aria-label="Decrease reading font size"
            title="Smaller text"
            className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" strokeWidth={2.2} />
          </button>
          <span className="px-1 text-[11px] font-mono-tabular font-semibold text-[var(--text-primary)] min-w-[30px] text-center">
            {fontSize}
          </span>
          <button
            type="button"
            onClick={() => onChangeFontSize(clampFont(fontSize + 1))}
            disabled={fontSize >= 22}
            aria-label="Increase reading font size"
            title="Larger text"
            className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {/* Question Stream */}
      <div className="max-w-2xl mx-auto divide-y divide-[var(--border-subtle)]/60">
        {questions.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <p className="text-sm font-display font-semibold text-[var(--text-primary)]">
              No indexed questions in this section
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              Switch back to PDF view using the <span className="font-semibold">T</span> button below.
            </p>
          </div>
        ) : (
          questions.map((q) => {
            const qKey = `${q.page}:${q.qNo}`;
            const bookmarkSecId = q.linkedAnswerSectionId ?? q.sectionId ?? '';
            const compositeKey = `${bookmarkSecId}:${q.numericNo}`;
            const isActive = activeQuestionKey === qKey;
            const isBookmarked = Boolean(bookmarkSecId && bookmarkedKeys.has(compositeKey));
            const isRevealed = Boolean(revealedInlineKeys.has(compositeKey));
            const masteryStatus = getMasteryStatus(quizProgress?.[compositeKey]);
            const pickedChoice = pickedChoices[compositeKey] ?? null;
            const block = blocks.get(qKey);
            const isForcedRaw = forceSnippetKeys.has(qKey);
            const hasMedia = Boolean(block && block.mediaSlices.length > 0);
            const activeSlices = isForcedRaw
              ? block?.rawSlices ?? []
              : hasMedia
              ? block?.mediaSlices ?? []
              : [];
            const showSnippets =
              isForcedRaw || (hasMedia && (visibleSnippetKeys.has(qKey) || isActive));
            const pageLabel =
              block && block.spannedPages.length > 1
                ? `pp.${block.spannedPages[0]}–${block.spannedPages[block.spannedPages.length - 1]}`
                : `p.${q.page}`;

            return (
              <article
                key={qKey}
                data-qkey={qKey}
                ref={(el) => {
                  if (el) cardRefs.current.set(qKey, el);
                  else cardRefs.current.delete(qKey);
                }}
                onClick={() => onSelectQuestion(q)}
                className={`relative px-4 py-4 transition-colors cursor-pointer ${
                  isActive ? 'bg-[var(--bg-surface)]/75' : 'bg-transparent hover:bg-[var(--bg-surface)]/40'
                }`}
              >
                {isActive && (
                  <span
                    className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--accent)]"
                    aria-hidden="true"
                  />
                )}
                {/* Quiet Card Header */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[11px] font-mono-tabular font-bold shrink-0 ${
                        isActive ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Q{q.qNo}
                    </span>
                    <span className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                      {pageLabel}
                    </span>
                    {masteryStatus !== 'unseen' && (
                      <span
                        className={`w-1.5 h-1.5 shrink-0 ${
                          masteryStatus === 'mastered'
                            ? 'bg-[var(--success)]'
                            : masteryStatus === 'learning'
                            ? 'bg-[var(--accent)]'
                            : 'bg-[var(--danger)]'
                        }`}
                        title={`Mastery: ${masteryStatus}`}
                        aria-label={`Mastery: ${masteryStatus}`}
                      />
                    )}
                    {isRevealed && q.linkedAnswer && (
                      <span className="px-2 py-0.5 text-[11px] font-mono-tabular font-semibold bg-[var(--success)] text-[var(--accent-fg)]">
                        Ans: {q.linkedAnswer}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setForceSnippetKeys((prev) => {
                          const next = new Set(prev);
                          if (next.has(qKey)) next.delete(qKey);
                          else next.add(qKey);
                          return next;
                        });
                      }}
                      title={
                        isForcedRaw
                          ? 'Hide full original PDF crop'
                          : 'Show full original PDF crop (including tables, images & continuations)'
                      }
                      aria-label="Toggle full PDF crop"
                      className={`w-8 h-8 flex items-center justify-center transition-colors cursor-pointer ${
                        isForcedRaw
                          ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Table2 className="w-3.5 h-3.5" strokeWidth={2} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isRevealed && pickedChoice) {
                          setPickedChoices((prev) => {
                            const next = { ...prev };
                            delete next[compositeKey];
                            return next;
                          });
                        }
                        onToggleRevealQuestion(q);
                      }}
                      title={isRevealed ? 'Hide answer' : 'Reveal answer'}
                      aria-label={isRevealed ? 'Hide answer' : 'Reveal answer'}
                      className={`w-8 h-8 flex items-center justify-center transition-colors cursor-pointer ${
                        isRevealed
                          ? 'text-[var(--success)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {isRevealed ? (
                        <EyeOff className="w-3.5 h-3.5" strokeWidth={2} />
                      ) : (
                        <Eye className="w-3.5 h-3.5" strokeWidth={2} />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleBookmarkQuestion(q);
                      }}
                      title={isBookmarked ? 'Remove bookmark' : 'Bookmark question'}
                      aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark question'}
                      className={`w-8 h-8 flex items-center justify-center transition-colors cursor-pointer ${
                        isBookmarked
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Bookmark
                        className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`}
                        strokeWidth={2}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onViewInPdf(q);
                      }}
                      title="Open this question on the PDF page"
                      aria-label="View in PDF"
                      className="h-8 px-2 text-[11px] font-mono-tabular font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3 h-3" strokeWidth={2} />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>

                {/* Readable Question Body */}
                <div>
                  {!block ? (
                    <p className="text-xs font-mono-tabular text-[var(--text-muted)]">
                      Extracting readable text...
                    </p>
                  ) : (
                    <>
                      {block.stem && (
                        <p
                          className="text-[var(--text-primary)] font-medium leading-[1.58] tracking-[-0.005em]"
                          style={{ fontSize: `${fontSize}px` }}
                        >
                          {block.stem}
                        </p>
                      )}

                      {/* Borderless text-only table fallback (never silently dropped) */}
                      {!isForcedRaw && block.extraLines.length > 0 && (
                        <div className="mt-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-x-auto">
                          <table className="w-full border-collapse text-left">
                            <tbody className="divide-y divide-[var(--border-subtle)]/70">
                              {block.extraLines.map((row, rIdx) => {
                                const cells = row.split(/\s*\|\s*/).map((c) => c.trim()).filter(Boolean);
                                return (
                                  <tr key={`${qKey}-row-${rIdx}`}>
                                    {cells.map((cell, cIdx) => (
                                      <td
                                        key={`${qKey}-cell-${rIdx}-${cIdx}`}
                                        className="px-2.5 py-1.5 text-[var(--text-primary)] align-top border-r last:border-r-0 border-[var(--border-subtle)]/50"
                                        style={{ fontSize: `${Math.max(12.5, fontSize - 2)}px` }}
                                      >
                                        {cell}
                                      </td>
                                    ))}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {/* Embedded images, vector tables, or full multi-page PDF question crops */}
                      {showSnippets && activeSlices.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          {activeSlices.map((slice, sIdx) => (
                            <QuestionVisualSnippet
                              key={`${qKey}-slice-${slice.page}-${sIdx}-${slice.y0Norm.toFixed(3)}`}
                              pdfDoc={pdfDoc}
                              slice={slice}
                              invertInDarkMode={invertMediaInDarkMode}
                              onZoom={setLightboxSlice}
                            />
                          ))}
                        </div>
                      )}

                      {block.hasTableOrDiagram && !showSnippets && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setForceSnippetKeys((prev) => new Set(prev).add(qKey));
                          }}
                          className="mt-2 h-8 px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-medium text-[var(--accent)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Table2 className="w-3.5 h-3.5" />
                          <span>Show original table / image</span>
                        </button>
                      )}

                      {!block.stem && !showSnippets && block.options.length === 0 && (
                        <p className="text-xs text-[var(--text-muted)]">
                          Tap the table icon above to view this question.
                        </p>
                      )}

                      {!isForcedRaw && block.options.length > 0 && (
                        <ul className="mt-3 space-y-2">
                          {block.options.map((opt) => {
                            const hasAnswerKey = Boolean(q.linkedAnswer && q.linkedAnswer.trim().length > 0);
                            const isCorrectOpt =
                              hasAnswerKey && isChoiceMatchingAnswer(opt.label, q.linkedAnswer);
                            const isPicked = pickedChoice === opt.label;
                            const showGrading = isRevealed && hasAnswerKey;

                            let rowClass =
                              'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]';
                            if (hasAnswerKey && !showGrading) {
                              rowClass +=
                                ' hover:border-[var(--accent)] hover:bg-[var(--bg-surface)] active:scale-[0.995]';
                            } else if (showGrading && isCorrectOpt) {
                              rowClass =
                                'border-[var(--success)] bg-[var(--success)]/12 text-[var(--text-primary)] font-semibold';
                            } else if (showGrading && isPicked && !isCorrectOpt) {
                              rowClass =
                                'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--text-primary)]';
                            } else if (showGrading && pickedChoice) {
                              rowClass =
                                'border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)] text-[var(--text-muted)] opacity-75';
                            }

                            return (
                              <li key={`${qKey}-${opt.label}`}>
                                <button
                                  type="button"
                                  disabled={!hasAnswerKey || showGrading}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!hasAnswerKey || showGrading) return;
                                    onSelectQuestion(q);
                                    const correct = isChoiceMatchingAnswer(opt.label, q.linkedAnswer);
                                    setPickedChoices((prev) => ({
                                      ...prev,
                                      [compositeKey]: opt.label,
                                    }));
                                    if (!isRevealed) {
                                      onToggleRevealQuestion(q);
                                    }
                                    onAnswerQuestion?.(q, opt.label, correct);
                                  }}
                                  className={`w-full px-3 py-2 border flex items-start gap-2.5 leading-[1.48] text-left transition-all ${
                                    hasAnswerKey && !showGrading
                                      ? 'cursor-pointer'
                                      : 'cursor-default'
                                  } ${rowClass}`}
                                  style={{ fontSize: `${Math.max(13, fontSize - 1)}px` }}
                                >
                                  <span
                                    className={`font-mono-tabular font-bold shrink-0 mt-0.5 flex items-center justify-center w-5 ${
                                      showGrading && isCorrectOpt
                                        ? 'text-[var(--success)]'
                                        : showGrading && isPicked && !isCorrectOpt
                                        ? 'text-[var(--danger)]'
                                        : 'text-[var(--accent)]'
                                    }`}
                                  >
                                    {showGrading && isCorrectOpt ? (
                                      <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                                    ) : showGrading && isPicked && !isCorrectOpt ? (
                                      <X className="w-3.5 h-3.5" strokeWidth={2.5} />
                                    ) : (
                                      `${opt.label}.`
                                    )}
                                  </span>
                                  <span className="flex-1 min-w-0">{opt.text}</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}

                      {/* Personal Note / Mnemonic (inline viewer & editor) */}
                      {onSaveNote && (openNoteKeys.has(compositeKey) || Boolean(questionNotes?.[compositeKey])) && (
                        <div
                          className="mt-2.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 space-y-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono-tabular text-[var(--accent)]">
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <StickyNote className="w-3 h-3" />
                              Note / Mnemonic
                            </span>
                            {openNoteKeys.has(compositeKey) ? (
                              <button
                                type="button"
                                onClick={() => {
                                  const draft = noteDrafts[compositeKey] ?? questionNotes?.[compositeKey] ?? '';
                                  onSaveNote(q, draft);
                                  setOpenNoteKeys((prev) => {
                                    const next = new Set(prev);
                                    next.delete(compositeKey);
                                    return next;
                                  });
                                }}
                                className="px-2 py-0.5 bg-[var(--accent)] text-[var(--accent-fg)] font-semibold cursor-pointer"
                              >
                                Save
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setNoteDrafts((prev) => ({
                                    ...prev,
                                    [compositeKey]: questionNotes?.[compositeKey] ?? '',
                                  }));
                                  setOpenNoteKeys((prev) => new Set(prev).add(compositeKey));
                                }}
                                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                Edit
                              </button>
                            )}
                          </div>
                          {openNoteKeys.has(compositeKey) ? (
                            <textarea
                              rows={2}
                              value={noteDrafts[compositeKey] ?? questionNotes?.[compositeKey] ?? ''}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({
                                  ...prev,
                                  [compositeKey]: e.target.value,
                                }))
                              }
                              placeholder="Write a 1-line mnemonic or high-yield takeaway..."
                              className="w-full p-2 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] resize-none"
                            />
                          ) : (
                            <p className="text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-snug">
                              {questionNotes?.[compositeKey]}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="mt-2 flex items-center justify-between gap-2">
                        {onSaveNote && !openNoteKeys.has(compositeKey) && !questionNotes?.[compositeKey] ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setNoteDrafts((prev) => ({ ...prev, [compositeKey]: '' }));
                              setOpenNoteKeys((prev) => new Set(prev).add(compositeKey));
                            }}
                            className="h-7 px-2 text-[10.5px] font-mono-tabular text-[var(--text-muted)] hover:text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <StickyNote className="w-3 h-3" />
                            <span>Add Note</span>
                          </button>
                        ) : (
                          <span />
                        )}

                        {isRevealed && q.linkedExplanationPage && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onJumpToExplanation(q);
                            }}
                            className="h-8 px-2.5 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold cursor-pointer"
                          >
                            View Explanation (p.{q.linkedExplanationPage})
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>

      {lightboxSlice && (
        <ImageLightbox
          pdfDoc={pdfDoc}
          slice={lightboxSlice}
          initialInvert={invertMediaInDarkMode}
          onClose={() => setLightboxSlice(null)}
        />
      )}
    </div>
  );
};
