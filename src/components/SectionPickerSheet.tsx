import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Contrast,
  EyeOff,
  Maximize2,
  Scissors,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
import { ParsedSection } from '../types';

interface SectionPickerSheetProps {
  isOpen: boolean;
  mode: 'sections' | 'display';
  sections: ParsedSection[];
  activeSectionId: string;
  currentPage: number;
  totalPages: number;
  readMode: 'pdf' | 'reader';
  readerFontSize: number;
  applyThemeToDocument: boolean;
  cropHeaderFooter: boolean;
  cropSideMargins: boolean;
  spoilerMask: boolean;
  autoFollowSection: boolean;
  dimMediaInDarkMode?: boolean;
  isShuffled?: boolean;
  canShuffle?: boolean;
  onClose: () => void;
  onSelectSection: (sectionId: string) => void;
  onChangeReadMode: (mode: 'pdf' | 'reader') => void;
  onChangeReaderFontSize: (size: number) => void;
  onToggleThemeDoc: () => void;
  onToggleCrop: () => void;
  onToggleCropSideMargins: () => void;
  onToggleSpoilerMask: () => void;
  onToggleAutoFollow: () => void;
  onToggleDimMedia?: () => void;
  onToggleShuffle?: () => void;
}

function cleanSectionTitle(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed
    .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
    .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
    .trim();
  return stripped.length >= 3 && /[A-Za-z]{3}/.test(stripped) ? stripped : trimmed;
}

export const SectionPickerSheet: React.FC<SectionPickerSheetProps> = ({
  isOpen,
  mode,
  sections,
  activeSectionId,
  currentPage,
  totalPages,
  readMode,
  readerFontSize,
  applyThemeToDocument,
  cropHeaderFooter,
  cropSideMargins,
  spoilerMask,
  autoFollowSection,
  dimMediaInDarkMode = false,
  isShuffled = false,
  canShuffle = false,
  onClose,
  onSelectSection,
  onChangeReadMode,
  onChangeReaderFontSize,
  onToggleThemeDoc,
  onToggleCrop,
  onToggleCropSideMargins,
  onToggleSpoilerMask,
  onToggleAutoFollow,
  onToggleDimMedia,
  onToggleShuffle,
}) => {
  const [query, setQuery] = useState('');
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      return;
    }
    if (mode === 'sections') {
      const id = window.setTimeout(() => {
        activeRowRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
      }, 40);
      return () => window.clearTimeout(id);
    }
  }, [isOpen, mode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sections
      .map((sec, idx) => ({ sec, idx, cleanTitle: cleanSectionTitle(sec.title) }))
      .filter(({ sec, cleanTitle, idx }) => {
        if (!q) return true;
        return (
          cleanTitle.toLowerCase().includes(q) ||
          sec.title.toLowerCase().includes(q) ||
          `${idx + 1}`.includes(q) ||
          `${sec.startPage}`.includes(q)
        );
      });
  }, [sections, query]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'sections' ? 'Jump to Chapter or Section' : 'Display & Reading Controls'}
    >
      {/* Dimmed tap-to-dismiss backdrop */}
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-up sheet resting cleanly above the bottom dock */}
      <div className="relative mx-auto w-full max-w-5xl px-0 sm:px-4 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(5.75rem+env(safe-area-inset-bottom,0px))]">
        <div className="border-t sm:border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col max-h-[68vh] overflow-hidden">
          {/* Sheet Header */}
          <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <h2 className="text-xs font-display font-semibold text-[var(--text-primary)] tracking-tight">
                {mode === 'sections' ? 'Chapters & Sections' : 'Reading & Display'}
              </h2>
              <p className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                {mode === 'sections'
                  ? `${sections.length} sections · p.${currentPage}/${totalPages}`
                  : `Mode: ${readMode === 'reader' ? 'Reader Text' : 'PDF Page'} · p.${currentPage}/${totalPages}`}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close panel"
              className="w-8 h-8 flex items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" strokeWidth={2} />
            </button>
          </div>

          {mode === 'display' ? (
            <div className="p-3 space-y-3 overflow-y-auto">
              {/* Reading Mode Switch */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeReadMode('pdf')}
                  aria-pressed={readMode === 'pdf'}
                  className={`h-10 px-3 border text-xs font-semibold cursor-pointer transition-colors ${
                    readMode === 'pdf'
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  Original PDF
                </button>
                <button
                  type="button"
                  onClick={() => onChangeReadMode('reader')}
                  aria-pressed={readMode === 'reader'}
                  className={`h-10 px-3 border text-xs font-semibold cursor-pointer transition-colors ${
                    readMode === 'reader'
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  Reader Mode (Aa)
                </button>
              </div>

              {/* Font size slider when in Reader Mode */}
              {readMode === 'reader' && (
                <div className="p-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--text-primary)]">Text Size</span>
                    <span className="font-mono-tabular font-semibold text-[var(--accent)]">
                      {readerFontSize}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={13}
                    max={22}
                    step={1}
                    value={readerFontSize}
                    onChange={(e) => onChangeReaderFontSize(parseInt(e.target.value, 10) || 16)}
                    aria-label="Reader text size"
                    className="w-full h-6 accent-[var(--accent)] cursor-pointer"
                  />
                </div>
              )}

              {/* Quick Toggle Grid */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onToggleCrop}
                  aria-pressed={cropHeaderFooter}
                  className={`px-3 py-2.5 border text-left transition-colors cursor-pointer flex items-start gap-2 ${
                    cropHeaderFooter
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  <Scissors className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">Header/Footer Crop</div>
                    <div className="text-[10.5px] opacity-80 font-mono-tabular mt-0.5">
                      {cropHeaderFooter ? 'ON' : 'OFF'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onToggleCropSideMargins}
                  aria-pressed={cropSideMargins}
                  className={`px-3 py-2.5 border text-left transition-colors cursor-pointer flex items-start gap-2 ${
                    cropSideMargins
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  <Maximize2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">Trim Side Margins</div>
                    <div className="text-[10.5px] opacity-80 font-mono-tabular mt-0.5">
                      {cropSideMargins ? 'ON · Larger text' : 'OFF'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onToggleThemeDoc}
                  aria-pressed={applyThemeToDocument}
                  className={`px-3 py-2.5 border text-left transition-colors cursor-pointer flex items-start gap-2 ${
                    applyThemeToDocument
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  <Contrast className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">Theme PDF Pages</div>
                    <div className="text-[10.5px] opacity-80 font-mono-tabular mt-0.5">
                      {applyThemeToDocument ? 'ON' : 'OFF'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onToggleSpoilerMask}
                  aria-pressed={spoilerMask}
                  className={`px-3 py-2.5 border text-left transition-colors cursor-pointer flex items-start gap-2 ${
                    spoilerMask
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  <EyeOff className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">Spoiler Mask</div>
                    <div className="text-[10.5px] opacity-80 font-mono-tabular mt-0.5">
                      {spoilerMask ? 'ON' : 'OFF'}
                    </div>
                  </div>
                </button>
              </div>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]/70">
                <div className="flex items-center justify-between px-3 py-2.5">
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    Auto-follow section on scroll
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoFollowSection}
                    onClick={onToggleAutoFollow}
                    className={`h-7 min-w-[48px] px-2 border text-[11px] font-mono-tabular font-semibold cursor-pointer ${
                      autoFollowSection
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                    }`}
                  >
                    {autoFollowSection ? 'ON' : 'OFF'}
                  </button>
                </div>

                {onToggleDimMedia && (
                  <div className="flex items-center justify-between px-3 py-2.5">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      Invert diagrams in dark mode
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={dimMediaInDarkMode}
                      onClick={onToggleDimMedia}
                      className={`h-7 min-w-[48px] px-2 border text-[11px] font-mono-tabular font-semibold cursor-pointer ${
                        dimMediaInDarkMode
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      }`}
                    >
                      {dimMediaInDarkMode ? 'ON' : 'OFF'}
                    </button>
                  </div>
                )}

                {onToggleShuffle && (
                  <div className="flex items-center justify-between px-3 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <Shuffle className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" strokeWidth={2} />
                      <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                        Shuffle all questions (no repeats)
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isShuffled}
                      disabled={!canShuffle}
                      onClick={onToggleShuffle}
                      className={`h-7 min-w-[48px] px-2 border text-[11px] font-mono-tabular font-semibold cursor-pointer disabled:opacity-40 shrink-0 ${
                        isShuffled
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      }`}
                    >
                      {isShuffled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Search Chapters */}
              {sections.length > 5 && (
                <div className="p-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Filter chapters or page..."
                      aria-label="Filter chapters"
                      className="w-full h-9 pl-8 pr-8 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                    />
                    {query && (
                      <button
                        type="button"
                        onClick={() => setQuery('')}
                        aria-label="Clear chapter filter"
                        className="absolute right-0.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-[var(--text-muted)] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Scrollable Chapter List */}
              <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                {filtered.length === 0 ? (
                  <div className="p-5 text-center text-xs text-[var(--text-muted)]">
                    No chapters match “{query}”.
                  </div>
                ) : (
                  filtered.map(({ sec, idx, cleanTitle }) => {
                    const isActive = sec.id === activeSectionId;
                    return (
                      <button
                        key={sec.id}
                        ref={isActive ? activeRowRef : undefined}
                        type="button"
                        onClick={() => {
                          onSelectSection(sec.id);
                          onClose();
                        }}
                        className={`w-full px-3 py-2.5 text-left flex items-center gap-2.5 transition-colors cursor-pointer relative ${
                          isActive
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                        }`}
                      >
                        {isActive && (
                          <span
                            className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--accent)]"
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={`w-6 h-6 shrink-0 flex items-center justify-center text-[10.5px] font-mono-tabular font-semibold border ${
                            isActive
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium leading-snug truncate">
                            {cleanTitle}
                          </div>
                          <div className="text-[10.5px] font-mono-tabular text-[var(--text-muted)] mt-0.5 flex items-center gap-2">
                            <span>
                              pp.{sec.startPage}–{sec.endPage}
                            </span>
                            {sec.questions.length > 0 && (
                              <span>· {sec.questions.length} Qs</span>
                            )}
                            {sec.answers.length > 0 && (
                              <span>· {sec.answers.length} Ans</span>
                            )}
                          </div>
                        </div>
                        {isActive && (
                          <Check className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={2.4} />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
