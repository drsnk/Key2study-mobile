import React from 'react';
import { ClipboardCheck, Home, Settings, X } from 'lucide-react';
import { DocumentRecord } from '../types';

export type ActiveTab =
  | { kind: 'library' }
  | { kind: 'quiz' }
  | { kind: 'settings' }
  | { kind: 'document'; hash: string };

interface TopTabBarProps {
  activeTab: ActiveTab;
  openTabs: DocumentRecord[];
  onSelectLibrary: () => void;
  onSelectQuiz: () => void;
  onSelectDocument: (hash: string) => void;
  onCloseDocument: (hash: string) => void;
  onToggleSettings: () => void;
}

function formatTabTitle(raw: string): string {
  return raw
    .replace(/\.pdf$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export const TopTabBar: React.FC<TopTabBarProps> = ({
  activeTab,
  openTabs,
  onSelectLibrary,
  onSelectQuiz,
  onSelectDocument,
  onCloseDocument,
  onToggleSettings,
}) => {
  const isLibrary = activeTab.kind === 'library';
  const isQuiz = activeTab.kind === 'quiz';
  const isSettings = activeTab.kind === 'settings';

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-40 pointer-events-none px-0 sm:px-4 pb-[env(safe-area-inset-bottom,0px)] sm:pb-[calc(0.375rem+env(safe-area-inset-bottom,0px))] select-none bg-[var(--tab-inactive-bg)]/98 sm:bg-transparent backdrop-blur-md sm:backdrop-blur-none"
      aria-label="Primary navigation"
    >
      <div
        className="pointer-events-auto mx-auto max-w-5xl h-10 sm:h-11 w-full flex items-stretch border-t sm:border border-[var(--border-subtle)]/80 bg-[var(--tab-inactive-bg)]/98 backdrop-blur-md"
        role="tablist"
        aria-label="Open documents and navigation"
      >
        {/* Far Left: Pinned Library Tab */}
        <button
          type="button"
          role="tab"
          aria-selected={isLibrary}
          onClick={onSelectLibrary}
          className={`h-full min-w-[44px] sm:min-w-[48px] px-2.5 sm:px-4 flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer relative ${
            isLibrary
              ? 'bg-[var(--tab-active-bg)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
          title="Document Library (L)"
          aria-label="Library"
        >
          <Home className="w-4 h-4 shrink-0" strokeWidth={isLibrary ? 2.2 : 1.75} />
          <span
            className={`font-display font-semibold tracking-tight ${
              openTabs.length > 0 ? 'hidden sm:inline' : 'inline'
            }`}
          >
            Library
          </span>
          {isLibrary && (
            <span
              className="absolute top-0 left-2 right-2 h-[2px] bg-[var(--accent)]"
              aria-hidden="true"
            />
          )}
        </button>

        <span className="w-px my-2 bg-[var(--border-subtle)]/60 shrink-0" aria-hidden="true" />

        {/* Pinned Quiz Tab */}
        <button
          type="button"
          role="tab"
          aria-selected={isQuiz}
          onClick={onSelectQuiz}
          className={`h-full min-w-[44px] sm:min-w-[48px] px-2.5 sm:px-3.5 flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer relative ${
            isQuiz
              ? 'bg-[var(--tab-active-bg)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
          title="Quiz Mode & Mastery (Q)"
          aria-label="Quiz Mode"
        >
          <ClipboardCheck className="w-4 h-4 shrink-0" strokeWidth={isQuiz ? 2.2 : 1.75} />
          <span
            className={`font-display font-semibold tracking-tight ${
              openTabs.length > 0 ? 'hidden sm:inline' : 'inline'
            }`}
          >
            Quiz
          </span>
          {isQuiz && (
            <span
              className="absolute top-0 left-2 right-2 h-[2px] bg-[var(--accent)]"
              aria-hidden="true"
            />
          )}
        </button>

        <span className="w-px my-2 bg-[var(--border-subtle)]/60 shrink-0" aria-hidden="true" />

        {/* Center: Open PDF Document Tabs */}
        <div className="flex-1 flex items-stretch overflow-x-auto no-scrollbar min-w-0">
          {openTabs.length === 0 ? (
            <div className="flex-1 flex items-center justify-center px-3 text-[11px] font-mono-tabular text-[var(--text-muted)]">
              No open PDFs
            </div>
          ) : (
            openTabs.map((doc) => {
              const isActive = activeTab.kind === 'document' && activeTab.hash === doc.hash;
              const progressPct =
                doc.pageCount > 0
                  ? Math.min(100, Math.max(2, Math.round((doc.lastScrollPage / doc.pageCount) * 100)))
                  : 0;
              const cleanTitle = formatTabTitle(doc.title);

              return (
                <div
                  key={doc.hash}
                  role="tab"
                  aria-selected={isActive}
                  className={`h-full flex items-stretch relative transition-colors ${
                    openTabs.length === 1
                      ? 'flex-1 min-w-0'
                      : 'flex-1 min-w-[112px] sm:max-w-[240px] border-r border-[var(--border-subtle)]/50'
                  } ${
                    isActive
                      ? 'bg-[var(--tab-active-bg)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectDocument(doc.hash)}
                    className="flex-1 min-w-0 pl-3 pr-2 flex items-center justify-between gap-2 text-left cursor-pointer"
                    title={`${cleanTitle} (p.${doc.lastScrollPage}/${doc.pageCount})`}
                  >
                    <span className={`truncate text-xs ${isActive ? 'font-semibold' : 'font-medium'}`}>
                      {cleanTitle}
                    </span>
                    {!isActive && doc.pageCount > 0 && (
                      <span className="hidden sm:inline text-[10px] font-mono-tabular text-[var(--text-muted)] shrink-0">
                        p.{doc.lastScrollPage}
                      </span>
                    )}
                  </button>

                  {/* Show close button on active tab (or always on sm+ desktop) to avoid accidental closes on mobile */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseDocument(doc.hash);
                    }}
                    aria-label={`Close ${cleanTitle}`}
                    title="Close tab and free memory"
                    className={`${
                      isActive ? 'flex' : 'hidden sm:flex'
                    } w-9 h-full shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors cursor-pointer`}
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={1.8} />
                  </button>

                  {/* Subtle reading progress hairline */}
                  {progressPct > 0 && (
                    <span
                      className="absolute bottom-0 left-0 h-[1.5px] pointer-events-none"
                      style={{
                        width: `${progressPct}%`,
                        backgroundColor: isActive
                          ? 'var(--accent)'
                          : 'var(--border-strong)',
                        opacity: isActive ? 0.55 : 0.2,
                      }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })
          )}
        </div>

        <span className="w-px my-2 bg-[var(--border-subtle)]/60 shrink-0" aria-hidden="true" />

        {/* Far Right: Pinned Settings Button */}
        <button
          type="button"
          role="tab"
          aria-selected={isSettings}
          onClick={onToggleSettings}
          aria-label="Settings and Storage Manager"
          title="Settings"
          className={`h-full min-w-[48px] px-3 sm:px-3.5 flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer relative ${
            isSettings
              ? 'bg-[var(--tab-active-bg)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Settings className="w-4 h-4 shrink-0" strokeWidth={isSettings ? 2.2 : 1.75} />
          <span className="hidden sm:inline font-medium">Settings</span>
          {isSettings && (
            <span
              className="absolute top-0 left-2 right-2 h-[2px] bg-[var(--accent)]"
              aria-hidden="true"
            />
          )}
        </button>
      </div>
    </nav>
  );
};
