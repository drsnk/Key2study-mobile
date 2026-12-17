import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  Eye,
  EyeOff,
  Link2,
  Pin,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  AnswerKeyEntry,
  ParsedSection,
  SectionCalibrationProfile,
  SelectionRole,
} from '../types';

interface AnswerKeyPanelProps {
  sections: ParsedSection[];
  activeSectionId: string;
  autoFollowSection: boolean;
  totalPages: number;
  currentPage: number;
  activeQNo: string | null;
  spoilerMask: boolean;
  revealedKeys: Set<string>;
  bookmarkedKeys: Set<string>;
  showBookmarksOnly: boolean;
  bookmarkScope: 'all' | 'section';
  pinnedPagesForSection: number[];
  calibration: SectionCalibrationProfile;
  selectionRole: SelectionRole | null;
  isReparsing: boolean;
  onToggleAutoFollow: () => void;
  onToggleSpoilerMask: () => void;
  onToggleRevealSingle: (keyId: string) => void;
  onToggleBookmark: (sectionId: string, numericNo: number) => void;
  onToggleBookmarksOnly: () => void;
  onChangeBookmarkScope: (scope: 'all' | 'section') => void;
  onClickAnswerRow: (entry: AnswerKeyEntry, sectionId?: string) => void;
  onClickExplanation?: (entry: AnswerKeyEntry, sectionId?: string) => void;
  activeTargetKind?: 'question' | 'explanation' | null;
  onPinAnswerPage: (sectionId: string, pageNumber: number) => Promise<void>;
  onUnpinAnswerPage: (sectionId: string, pageNumber: number) => void;
  onStartSelectRole: (role: SelectionRole | null) => void;
  onClearCalibrationRole: (role: SelectionRole, page?: number) => void;
  onReparseDocument: () => void;
  onCollapsePane: () => void;
  questionPositionLabel: string;
}

const ROLE_BUTTONS: Array<{ role: SelectionRole; label: string }> = [
  { role: 'toc', label: 'Contents' },
  { role: 'title', label: 'Title' },
  { role: 'answerKey', label: 'Key Table' },
  { role: 'correctAnswer', label: 'Correct Ans' },
  { role: 'explanation', label: 'Explanation' },
];

export const AnswerKeyPanel: React.FC<AnswerKeyPanelProps> = ({
  sections,
  activeSectionId,
  autoFollowSection,
  totalPages,
  currentPage,
  activeQNo,
  spoilerMask,
  revealedKeys,
  bookmarkedKeys,
  showBookmarksOnly,
  bookmarkScope,
  pinnedPagesForSection,
  calibration,
  selectionRole,
  isReparsing,
  onToggleAutoFollow,
  onToggleSpoilerMask,
  onToggleRevealSingle,
  onToggleBookmark,
  onToggleBookmarksOnly,
  onChangeBookmarkScope,
  onClickAnswerRow,
  onClickExplanation,
  activeTargetKind = null,
  onPinAnswerPage,
  onUnpinAnswerPage,
  onStartSelectRole,
  onClearCalibrationRole,
  onReparseDocument,
  onCollapsePane,
  questionPositionLabel,
}) => {
  const [showPinDrawer, setShowPinDrawer] = useState(false);
  const [pinPageInput, setPinPageInput] = useState<string>(String(currentPage));
  const [pinStatus, setPinStatus] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const activeSection =
    sections.find((s) => s.id === activeSectionId) ?? sections[0] ?? null;

  // Keep pin page input helpful when drawer opens
  useEffect(() => {
    if (showPinDrawer) {
      setPinPageInput(String(currentPage));
      setPinStatus(null);
    }
  }, [showPinDrawer, currentPage]);

  // Smoothly scroll and center the active Answer Key row when user clicks a question on the PDF or steps with Prev/Next
  useEffect(() => {
    if (!activeQNo || !activeSection) return;
    const canonicalNo = String(parseInt(activeQNo, 10) || activeQNo);
    const key = `${activeSection.id}:${canonicalNo}`;
    const rowEl = rowRefs.current.get(key);
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeQNo, activeSection]);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSection) return;
    const p = parseInt(pinPageInput, 10);
    if (isNaN(p) || p < 1 || p > totalPages) {
      setPinStatus(`Enter a page between 1 and ${totalPages}.`);
      return;
    }
    setPinStatus('Extracting answer key table...');
    await onPinAnswerPage(activeSection.id, p);
    setPinStatus(`Pinned page ${p}.`);
  };

  // Vertical swipe-down on header to collapse the bottom Answer Key pane cleanly
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
      };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartRef.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (dy > 55 && Math.abs(dy) > Math.abs(dx)) {
      onCollapsePane();
    }
  };

  const formatSectionDisplayTitle = (sec: ParsedSection, idx: number) => {
    const trimmedTitle = sec.title.trim();
    const strippedTitle = trimmedTitle
      .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
      .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
      .trim();
    const displayTitle =
      strippedTitle.length >= 3 && /[A-Za-z]{3}/.test(strippedTitle)
        ? strippedTitle
        : trimmedTitle;
    return `${idx + 1}. ${displayTitle}`;
  };

  const questionMap = new Map(
    (activeSection?.questions ?? []).map((q) => [q.numericNo, q])
  );
  const explanationMap = new Map(
    (activeSection?.explanations ?? []).map((exp) => [exp.numericNo, exp])
  );

  // Build bookmarked groups across sections for the Bookmarks view
  const bookmarkedSections = sections
    .map((sec, idx) => {
      const qMap = new Map(sec.questions.map((q) => [q.numericNo, q]));
      const eMap = new Map((sec.explanations ?? []).map((exp) => [exp.numericNo, exp]));
      const items = sec.answers
        .filter((entry) => bookmarkedKeys.has(`${sec.id}:${entry.numericNo}`))
        .map((entry) => ({
          entry,
          linkedQuestionPage: qMap.get(entry.numericNo)?.page ?? entry.linkedPage,
          linkedExpPage: eMap.get(entry.numericNo)?.page ?? entry.linkedExplanationPage,
        }));
      return {
        section: sec,
        sectionIndex: idx,
        items,
      };
    })
    .filter((group) => group.items.length > 0);

  const totalBookmarksInDoc = bookmarkedSections.reduce((sum, g) => sum + g.items.length, 0);
  const activeSectionBookmarksCount =
    bookmarkedSections.find((g) => g.section.id === activeSection?.id)?.items.length ?? 0;

  const visibleBookmarkGroups =
    bookmarkScope === 'section' && activeSection
      ? bookmarkedSections.filter((g) => g.section.id === activeSection.id)
      : bookmarkedSections;

  const activeSectionIdx = activeSection
    ? sections.findIndex((s) => s.id === activeSection.id)
    : -1;

  return (
    <aside
      className="h-full flex flex-col bg-[var(--bg-canvas)] select-none min-w-0 border-t border-[var(--border-subtle)]"
      aria-label="Synchronized Answer Key"
    >
      {/* Streamlined Top Toolbar (44px, fits cleanly at any pane width) */}
      <div
        className="h-12 sm:h-11 shrink-0 px-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-1.5"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {/* Mode Switch: Key | Bookmarks */}
        <div className="flex items-center border border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0">
          <button
            type="button"
            onClick={() => {
              if (showBookmarksOnly) onToggleBookmarksOnly();
            }}
            aria-pressed={!showBookmarksOnly}
            title="Show Answer Key"
            className={`h-9 sm:h-8 px-3 sm:px-2.5 text-xs font-display font-semibold border-r border-[var(--border-subtle)] transition-colors cursor-pointer ${
              !showBookmarksOnly
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            Key
          </button>
          <button
            type="button"
            onClick={() => {
              if (!showBookmarksOnly) onToggleBookmarksOnly();
            }}
            aria-pressed={showBookmarksOnly}
            title={`Bookmarked questions (${totalBookmarksInDoc})`}
            aria-label={`Bookmarked questions (${totalBookmarksInDoc})`}
            className={`h-9 sm:h-8 px-2.5 sm:px-2 text-xs font-mono-tabular font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
              showBookmarksOnly
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : totalBookmarksInDoc > 0
                ? 'text-[var(--accent)] hover:bg-[var(--bg-surface-hover)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Bookmark
              className={`w-3.5 h-3.5 ${
                showBookmarksOnly || totalBookmarksInDoc > 0 ? 'fill-current' : ''
              }`}
              strokeWidth={2}
            />
            {totalBookmarksInDoc > 0 && <span className="text-[11px]">{totalBookmarksInDoc}</span>}
          </button>
        </div>

        {/* Compact Icon-Only Utility Strip */}
        <div className="flex items-center gap-1 sm:gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onToggleAutoFollow}
            title={
              autoFollowSection
                ? 'Auto-follow section ON (click to lock)'
                : 'Auto-follow section OFF (click to sync)'
            }
            aria-label={autoFollowSection ? 'Disable auto-follow section' : 'Enable auto-follow section'}
            aria-pressed={autoFollowSection}
            className={`w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center border transition-colors cursor-pointer ${
              autoFollowSection
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            <Link2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2} />
          </button>

          <button
            type="button"
            onClick={onToggleSpoilerMask}
            title={spoilerMask ? 'Reveal answers (Space)' : 'Mask answers (Space)'}
            aria-label={spoilerMask ? 'Reveal answers' : 'Mask answers'}
            aria-pressed={spoilerMask}
            className={`w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center border transition-colors cursor-pointer ${
              spoilerMask
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            {spoilerMask ? (
              <EyeOff className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2} />
            ) : (
              <Eye className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowPinDrawer((v) => !v)}
            title="Pin Answer Key page & calibrate sections"
            aria-label="Pin Answer Key page"
            aria-expanded={showPinDrawer}
            className={`w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center border transition-colors cursor-pointer ${
              showPinDrawer || pinnedPagesForSection.length > 0
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)]'
            }`}
          >
            <Pin className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2} />
          </button>

          <button
            type="button"
            onClick={onCollapsePane}
            title="Hide Answer Key pane (H)"
            aria-label="Hide Answer Key pane"
            className="w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center border border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-subtle)] cursor-pointer"
          >
            <ChevronDown className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Active Chapter Info / Bookmark Scope Strip (chapter selector + Prev/Next live in the floating bottom bar) */}
      {(showBookmarksOnly || activeSection) && (
        <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0 space-y-1.5">
          {showBookmarksOnly && (
            <div className="grid grid-cols-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <button
                type="button"
                onClick={() => onChangeBookmarkScope('all')}
                className={`h-8 px-2 text-[11px] font-mono-tabular font-semibold border-r border-[var(--border-subtle)] transition-colors cursor-pointer ${
                  bookmarkScope === 'all'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                All ({totalBookmarksInDoc})
              </button>
              <button
                type="button"
                onClick={() => onChangeBookmarkScope('section')}
                className={`h-8 px-2 text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer ${
                  bookmarkScope === 'section'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                Chapter ({activeSectionBookmarksCount})
              </button>
            </div>
          )}

          {!showBookmarksOnly && activeSection && (
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[var(--text-muted)]">
              <span className="truncate text-[var(--text-secondary)] font-sans font-medium">
                {activeSectionIdx >= 0
                  ? formatSectionDisplayTitle(activeSection, activeSectionIdx)
                  : activeSection.title}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span>
                  pp.{activeSection.startPage}–{activeSection.endPage} · {activeSection.answers.length} Ans
                </span>
                {activeSection.answerKeyPage && (
                  <span>· Key p.{activeSection.answerKeyPage}</span>
                )}
                <span className="text-[var(--text-primary)] font-semibold">
                  {questionPositionLabel}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Manual Pin Page Drawer */}
      {showPinDrawer && activeSection && (
        <div className="p-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 space-y-2.5 max-h-[58%] overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="text-xs font-display font-semibold text-[var(--text-primary)]">
              Pin Manual Answer Key Page
            </span>
            <button
              type="button"
              onClick={() => setShowPinDrawer(false)}
              className="w-9 h-9 sm:w-7 sm:h-7 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label="Close pin drawer"
            >
              <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            </button>
          </div>
          <form onSubmit={handlePinSubmit} className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={totalPages}
              value={pinPageInput}
              onChange={(e) => setPinPageInput(e.target.value)}
              aria-label="PDF page number containing answer key"
              placeholder={`1–${totalPages}`}
              className="flex-1 h-10 px-2.5 text-xs font-mono-tabular bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="h-10 px-3 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              Pin Page
            </button>
          </form>

          {pinnedPagesForSection.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {pinnedPagesForSection.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onUnpinAnswerPage(activeSection.id, p)}
                  title="Remove pinned answer key page"
                  className="h-7 px-2 text-[11px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                >
                  <span>p. {p}</span>
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}

          {/* Select PDF Regions for TOC / Title / Answer Key / Explanation Detection */}
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-display font-semibold text-[var(--text-primary)]">
                Select Sections in PDF
              </span>
              {selectionRole && (
                <button
                  type="button"
                  onClick={() => onStartSelectRole(null)}
                  className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {ROLE_BUTTONS.map(({ role, label }) => {
                const isPicking = selectionRole === role;
                const isSet =
                  role === 'toc'
                    ? calibration.tocRegions.length > 0
                    : role === 'title'
                    ? Boolean(calibration.titleSample)
                    : role === 'answerKey'
                    ? Boolean(calibration.answerKeySample)
                    : role === 'correctAnswer'
                    ? Boolean(calibration.correctAnswerSample)
                    : Boolean(calibration.explanationSample);

                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => onStartSelectRole(isPicking ? null : role)}
                    className={`h-9 px-2 text-xs font-medium border flex items-center justify-between gap-1 transition-colors cursor-pointer ${
                      role === 'explanation' ? 'col-span-2' : ''
                    } ${
                      isPicking
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : isSet
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="truncate">{label}</span>
                    {role === 'toc' && calibration.tocRegions.length > 0 && (
                      <span className="font-mono-tabular text-[10px]">
                        ({calibration.tocRegions.length})
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {selectionRole && (
              <p className="text-[11px] text-[var(--accent)] leading-snug">
                Drag or tap on the PDF page to mark{' '}
                {selectionRole === 'toc'
                  ? 'Table of Contents'
                  : selectionRole === 'title'
                  ? 'a Section Title'
                  : selectionRole === 'answerKey'
                  ? 'an Answer Key / Q & Correct Ans Table'
                  : selectionRole === 'correctAnswer'
                  ? 'a Correct Answer Indicator (e.g. Correct Answer: B)'
                  : 'where Explanations start'}
                .
              </p>
            )}

            {(calibration.tocRegions.length > 0 ||
              calibration.titleSample ||
              calibration.answerKeySample ||
              calibration.correctAnswerSample ||
              calibration.explanationSample) && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {calibration.tocRegions.map((r) => (
                  <button
                    key={`toc-${r.page}`}
                    type="button"
                    onClick={() => onClearCalibrationRole('toc', r.page)}
                    title={r.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>TOC p.{r.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))}
                {calibration.titleSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('title')}
                    title={calibration.titleSample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Title p.{calibration.titleSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.answerKeySample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('answerKey')}
                    title={calibration.answerKeySample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Key p.{calibration.answerKeySample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.correctAnswerSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('correctAnswer')}
                    title={
                      calibration.correctAnswerSample.indicatorPhrase ||
                      calibration.correctAnswerSample.sampleText
                    }
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Ans p.{calibration.correctAnswerSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {calibration.explanationSample && (
                  <button
                    type="button"
                    onClick={() => onClearCalibrationRole('explanation')}
                    title={calibration.explanationSample.sampleText}
                    className="h-7 px-2 text-[10px] font-mono-tabular border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--danger)] hover:text-[var(--danger)] flex items-center gap-1 cursor-pointer"
                  >
                    <span>Expl p.{calibration.explanationSample.page}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[11px] text-[var(--text-secondary)]">
              {pinStatus || 'Matches TOC titles & keys per section.'}
            </span>
            <button
              type="button"
              onClick={onReparseDocument}
              disabled={isReparsing}
              className="text-[11px] font-medium text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isReparsing ? 'animate-spin' : ''}`} />
              <span>Re-index PDF</span>
            </button>
          </div>
        </div>
      )}

      {/* Two-Column Table: Q. No. | Ans (bottom clearance avoids floating bottom Key bar) */}
      <div className="flex-1 overflow-y-auto pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))]">
        {showBookmarksOnly ? (
          visibleBookmarkGroups.length === 0 ? (
            <div className="p-5 text-xs text-[var(--text-secondary)] space-y-2.5">
              <p className="font-display font-semibold text-[var(--text-primary)]">
                {bookmarkScope === 'section' && totalBookmarksInDoc > 0
                  ? 'No Bookmarks in This Chapter'
                  : 'No Bookmarked Questions'}
              </p>
              <p className="leading-relaxed">
                Tap the bookmark icon on any question row or press <span className="font-mono-tabular font-semibold text-[var(--text-primary)]">B</span> to save questions for quick review.
              </p>
              {bookmarkScope === 'section' && totalBookmarksInDoc > 0 && (
                <button
                  type="button"
                  onClick={() => onChangeBookmarkScope('all')}
                  className="h-9 px-3 border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium cursor-pointer"
                >
                  Show All Bookmarks ({totalBookmarksInDoc})
                </button>
              )}
            </div>
          ) : (
            <table className="w-full border-collapse table-fixed">
              <thead className="sticky top-0 z-10 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
                <tr>
                  <th
                    scope="col"
                    className="w-1/2 py-2.5 px-2.5 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)] border-r border-[var(--border-subtle)]"
                  >
                    Q. No.
                  </th>
                  <th
                    scope="col"
                    className="w-1/2 py-2.5 px-3 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)]"
                  >
                    Ans
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleBookmarkGroups.map((group) => (
                  <React.Fragment key={group.section.id}>
                    {bookmarkScope === 'all' && (
                      <tr className="bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
                        <td
                          colSpan={2}
                          className="py-1.5 px-2.5 text-[11px] font-display font-semibold text-[var(--text-secondary)] truncate"
                        >
                          {formatSectionDisplayTitle(group.section, group.sectionIndex)}
                        </td>
                      </tr>
                    )}
                    {group.items.map(({ entry, linkedQuestionPage, linkedExpPage }) => {
                      const canonicalQNo = String(entry.numericNo);
                      const rowKey = `${group.section.id}:${canonicalQNo}`;
                      const isActive =
                        group.section.id === activeSection?.id &&
                        activeQNo !== null &&
                        String(parseInt(activeQNo, 10) || activeQNo) === canonicalQNo;
                      const isRevealed = !spoilerMask || revealedKeys.has(rowKey);
                      const isExpActive = isActive && activeTargetKind === 'explanation';

                      return (
                        <tr
                          key={rowKey}
                          ref={(el) => {
                            if (el) rowRefs.current.set(rowKey, el);
                            else rowRefs.current.delete(rowKey);
                          }}
                          onClick={() => onClickAnswerRow(entry, group.section.id)}
                          className={`border-b border-[var(--border-subtle)] transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                          }`}
                        >
                          <td className="py-2 px-2 text-sm font-mono-tabular font-medium border-r border-[var(--border-subtle)]">
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-center gap-0.5 sm:gap-1 min-w-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleBookmark(group.section.id, entry.numericNo);
                                  }}
                                  aria-label={`Remove bookmark for Question ${canonicalQNo}`}
                                  title="Remove bookmark"
                                  className="w-9 h-9 sm:w-6 sm:h-6 -ml-1.5 sm:-ml-0.5 flex items-center justify-center text-[var(--accent)] hover:opacity-75 cursor-pointer shrink-0"
                                >
                                  <Bookmark className="w-4 h-4 sm:w-3.5 sm:h-3.5 fill-current" strokeWidth={2} />
                                </button>
                                <span>{canonicalQNo}</span>
                              </div>
                              {linkedQuestionPage !== undefined && (
                                <span
                                  className={`text-[11px] shrink-0 ${
                                    isActive
                                      ? 'text-[var(--accent)] font-medium'
                                      : 'text-[var(--text-secondary)]'
                                  }`}
                                >
                                  p.{linkedQuestionPage}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className="py-2 px-3 text-sm font-mono-tabular font-bold"
                            onClick={(e) => {
                              if (spoilerMask && !isRevealed) {
                                e.stopPropagation();
                                onToggleRevealSingle(rowKey);
                              } else if (isRevealed && linkedExpPage !== undefined && onClickExplanation) {
                                e.stopPropagation();
                                onClickExplanation(entry, group.section.id);
                              } else if (spoilerMask) {
                                e.stopPropagation();
                                onToggleRevealSingle(rowKey);
                              }
                            }}
                            title={
                              spoilerMask && !isRevealed
                                ? 'Tap to reveal answer'
                                : isRevealed && linkedExpPage !== undefined && onClickExplanation
                                ? `Tap to view Explanation (p.${linkedExpPage})`
                                : spoilerMask
                                ? 'Tap to hide answer'
                                : `Jump to Question ${canonicalQNo}`
                            }
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className={`inline-block min-w-[2ch] ${
                                  isRevealed ? 'spoiler-revealed' : 'spoiler-masked'
                                }`}
                              >
                                {entry.answer}
                              </span>
                              {linkedExpPage !== undefined && onClickExplanation && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onClickExplanation(entry, group.section.id);
                                  }}
                                  title={`Jump to Explanation for Q.${canonicalQNo} (p.${linkedExpPage}) [E]`}
                                  aria-label={`Jump to Explanation for Question ${canonicalQNo}`}
                                  className={`h-8 sm:h-6 px-2.5 sm:px-1.5 text-[11px] sm:text-[10px] font-mono-tabular font-semibold border transition-colors cursor-pointer shrink-0 ${
                                    isExpActive
                                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                                  }`}
                                >
                                  Exp
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          )
        ) : !activeSection || activeSection.answers.length === 0 ? (
          <div className="p-5 text-xs text-[var(--text-secondary)] space-y-3">
            <p className="font-display font-semibold text-[var(--text-primary)]">
              No Answer Key Table Detected
            </p>
            <p className="leading-relaxed">
              No structured two-column Answer Key table was found inside this section. If the key
              is at the back of the book, pin that PDF page below.
            </p>
            <button
              type="button"
              onClick={() => setShowPinDrawer(true)}
              className="h-10 px-3.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium cursor-pointer"
            >
              Pin an Answer Key Page
            </button>
          </div>
        ) : (
          <table className="w-full border-collapse table-fixed">
            <thead className="sticky top-0 z-10 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
              <tr>
                <th
                  scope="col"
                  className="w-1/2 py-2.5 px-2.5 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)] border-r border-[var(--border-subtle)]"
                >
                  Q. No.
                </th>
                <th
                  scope="col"
                  className="w-1/2 py-2.5 px-3 text-left text-xs font-mono-tabular font-semibold text-[var(--text-secondary)]"
                >
                  Ans
                </th>
              </tr>
            </thead>
            <tbody>
              {activeSection.answers.map((entry) => {
                const canonicalQNo = String(entry.numericNo);
                const rowKey = `${activeSection.id}:${canonicalQNo}`;
                const isActive =
                  activeQNo !== null && String(parseInt(activeQNo, 10) || activeQNo) === canonicalQNo;
                const isBookmarked = bookmarkedKeys.has(rowKey);
                const isRevealed = !spoilerMask || revealedKeys.has(rowKey);
                const linkedQuestionPage =
                  questionMap.get(entry.numericNo)?.page ?? entry.linkedPage;
                const linkedExpPage =
                  explanationMap.get(entry.numericNo)?.page ?? entry.linkedExplanationPage;
                const isExpActive = isActive && activeTargetKind === 'explanation';

                return (
                  <tr
                    key={rowKey}
                    ref={(el) => {
                      if (el) rowRefs.current.set(rowKey, el);
                      else rowRefs.current.delete(rowKey);
                    }}
                    onClick={() => onClickAnswerRow(entry, activeSection.id)}
                    className={`border-b border-[var(--border-subtle)] transition-colors cursor-pointer group ${
                      isActive
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                    }`}
                  >
                    <td className="py-2 px-2 text-sm font-mono-tabular font-medium border-r border-[var(--border-subtle)]">
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-0.5 sm:gap-1 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBookmark(activeSection.id, entry.numericNo);
                            }}
                            aria-label={
                              isBookmarked
                                ? `Remove bookmark for Question ${canonicalQNo}`
                                : `Bookmark Question ${canonicalQNo}`
                            }
                            aria-pressed={isBookmarked}
                            title={isBookmarked ? 'Remove bookmark (B)' : 'Bookmark question (B)'}
                            className={`w-9 h-9 sm:w-6 sm:h-6 -ml-1.5 sm:-ml-0.5 flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                              isBookmarked
                                ? 'text-[var(--accent)]'
                                : 'text-[var(--text-muted)] opacity-60 group-hover:opacity-100 hover:text-[var(--accent)]'
                            }`}
                          >
                            <Bookmark
                              className={`w-4 h-4 sm:w-3.5 sm:h-3.5 ${isBookmarked ? 'fill-current' : ''}`}
                              strokeWidth={2}
                            />
                          </button>
                          <span>{canonicalQNo}</span>
                        </div>
                        {linkedQuestionPage !== undefined && (
                          <span
                            className={`text-[11px] shrink-0 ${
                              isActive
                                ? 'text-[var(--accent)] font-medium'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            p.{linkedQuestionPage}
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className="py-2 px-3 text-sm font-mono-tabular font-bold"
                      onClick={(e) => {
                        if (spoilerMask && !isRevealed) {
                          e.stopPropagation();
                          onToggleRevealSingle(rowKey);
                        } else if (isRevealed && linkedExpPage !== undefined && onClickExplanation) {
                          e.stopPropagation();
                          onClickExplanation(entry, activeSection.id);
                        } else if (spoilerMask) {
                          e.stopPropagation();
                          onToggleRevealSingle(rowKey);
                        }
                      }}
                      title={
                        spoilerMask && !isRevealed
                          ? 'Tap to reveal answer'
                          : isRevealed && linkedExpPage !== undefined && onClickExplanation
                          ? `Tap to view Explanation (p.${linkedExpPage})`
                          : spoilerMask
                          ? 'Tap to hide answer'
                          : `Jump to Question ${canonicalQNo}`
                      }
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`inline-block min-w-[2ch] ${
                            isRevealed ? 'spoiler-revealed' : 'spoiler-masked'
                          }`}
                        >
                          {entry.answer}
                        </span>
                        {linkedExpPage !== undefined && onClickExplanation && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onClickExplanation(entry, activeSection.id);
                            }}
                            title={`Jump to Explanation for Q.${canonicalQNo} (p.${linkedExpPage}) [E]`}
                            aria-label={`Jump to Explanation for Question ${canonicalQNo}`}
                            className={`h-8 sm:h-6 px-2.5 sm:px-1.5 text-[11px] sm:text-[10px] font-mono-tabular font-semibold border transition-colors cursor-pointer shrink-0 ${
                              isExpActive
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                            }`}
                          >
                            Exp
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

    </aside>
  );
};
