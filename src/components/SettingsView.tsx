import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  HardDrive,
  Keyboard,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  clearAllStorage,
  exportBackupJson,
  formatBytes,
  getStorageStats,
  importBackupJson,
} from '../lib/storage';
import { saveBackupFileNative } from '../lib/androidBridge';
import { AppSettings, BackupPayload, ThemeMode } from '../types';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onShowOnboarding: () => void;
  onDataChanged: () => Promise<void>;
  onAllDataCleared: () => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  swatchBg: string;
  swatchAccent: string;
}> = [
  { id: 'light', label: 'Light', swatchBg: '#f5f2eb', swatchAccent: '#155188' },
  { id: 'dark', label: 'Dark', swatchBg: '#181a1f', swatchAccent: '#7cb8f0' },
  { id: 'amoled', label: 'AMOLED', swatchBg: '#000000', swatchAccent: '#7cbaf7' },
  { id: 'warm', label: 'Warm Night', swatchBg: '#1b1612', swatchAccent: '#eaa65c' },
];

const SHORTCUTS: Array<{ keys: string; description: string }> = [
  { keys: 'J / ↓', description: 'Next question in section' },
  { keys: 'K / ↑', description: 'Previous question in section' },
  { keys: 'B', description: 'Bookmark active question' },
  { keys: 'E', description: 'Toggle Question / Explanation' },
  { keys: 'Space', description: 'Toggle Spoiler Mask' },
  { keys: 'H', description: 'Toggle Answer Key pane' },
  { keys: 'L', description: 'Open Library' },
  { keys: '[ / ] · Alt ←/→', description: 'Previous / next open tab' },
  { keys: '+ / -', description: 'Zoom PDF in / out' },
  { keys: '0', description: 'Toggle fit-to-width' },
  { keys: '1 / 2 / 3 / 4', description: 'Scroll · Pen · Highlighter · Eraser' },
  { keys: 'Esc', description: 'Close onboarding dialog' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onShowOnboarding,
  onDataChanged,
  onAllDataCleared,
}) => {
  const [stats, setStats] = useState<{
    documentCount: number;
    totalPdfBytes: number;
    annotatedPagesCount: number;
    totalStrokesCount: number;
    quotaBytes: number | null;
    usageBytes: number | null;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const importInputRef = useRef<HTMLInputElement>(null);

  const refreshStats = async () => {
    const s = await getStorageStats();
    setStats(s);
  };

  useEffect(() => {
    refreshStats();
  }, []);

  const handleExportBackup = async () => {
    try {
      const payload = await exportBackupJson(settings);
      const dateTag = new Date().toISOString().slice(0, 10);
      const fileName = `key-to-study-backup-${dateTag}.json`;
      const jsonText = JSON.stringify(payload, null, 2);

      const nativeResult = await saveBackupFileNative(fileName, jsonText);
      if (nativeResult !== null) {
        setStatusTone(nativeResult.ok ? 'neutral' : 'error');
        setStatusMessage(
          nativeResult.ok
            ? `Exported ${payload.documents.length} docs and ${payload.annotations.length} annotated pages.`
            : nativeResult.message
        );
        return;
      }

      const blob = new Blob([jsonText], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } finally {
        // Immediately revoke temporary Blob URL to avoid Safari memory retention
        URL.revokeObjectURL(url);
      }
      setStatusTone('neutral');
      setStatusMessage(
        `Exported ${payload.documents.length} docs and ${payload.annotations.length} annotated pages.`
      );
    } catch (err) {
      setStatusTone('error');
      setStatusMessage(err instanceof Error ? err.message : 'Failed to export backup.');
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupPayload;
      const result = await importBackupJson(parsed);
      if (result.settings) {
        onUpdateSettings(result.settings);
      }
      await onDataChanged();
      await refreshStats();
      setStatusTone('neutral');
      setStatusMessage(
        `Restored ${result.updatedDocs} docs and ${result.restoredAnnotations} annotated pages.`
      );
    } catch (err) {
      setStatusTone('error');
      setStatusMessage(err instanceof Error ? err.message : 'Invalid JSON backup file.');
    }
  };

  const handleClearAll = async () => {
    await clearAllStorage();
    setConfirmClearAll(false);
    onAllDataCleared();
    await refreshStats();
    setStatusTone('neutral');
    setStatusMessage('Cleared all local PDFs, indices, and annotations.');
  };

  const usedBytes = stats?.usageBytes ?? stats?.totalPdfBytes ?? 0;
  const quotaPct =
    stats?.quotaBytes && stats.quotaBytes > 0
      ? Math.min(100, Math.max(1, (usedBytes / stats.quotaBytes) * 100))
      : 0;

  return (
    <main className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportBackupFile}
        className="hidden"
        aria-hidden="true"
      />

      <div className="max-w-6xl mx-auto px-3.5 sm:px-5 pt-[calc(0.875rem+env(safe-area-inset-top,0px))] pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] space-y-3.5">
        {/* Compact Utility Header */}
        <div className="pb-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <h1 className="font-display text-sm font-semibold tracking-tight text-[var(--text-primary)]">
            Preferences &amp; Storage
          </h1>
          <button
            type="button"
            onClick={onShowOnboarding}
            className="h-10 sm:h-8 px-3 border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-xs font-medium text-[var(--text-primary)] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Show Onboarding</span>
          </button>
        </div>

        {/* Balanced Single-Viewport 2-Column Dashboard */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
          {/* Left Column: Theme + Study & iPadOS Controls */}
          <div className="md:col-span-7 space-y-3.5">
            {/* Section 1: Display Theme */}
            <section aria-labelledby="settings-theme-heading" className="space-y-1.5">
              <h2
                id="settings-theme-heading"
                className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                Display Theme
              </h2>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                <div className="p-2 grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {THEME_OPTIONS.map((opt) => {
                    const isSelected = settings.theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ theme: opt.id })}
                        aria-pressed={isSelected}
                        className={`h-11 sm:h-9 px-2.5 border transition-colors cursor-pointer flex items-center justify-between gap-1.5 ${
                          isSelected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-3.5 h-3.5 border border-[var(--border-strong)] shrink-0 relative inline-block"
                            style={{ backgroundColor: opt.swatchBg }}
                            aria-hidden="true"
                          >
                            <span
                              className="absolute bottom-0 left-0 right-0 h-1"
                              style={{ backgroundColor: opt.swatchAccent }}
                            />
                          </span>
                          <span className="font-display text-xs font-semibold truncate">
                            {opt.label}
                          </span>
                        </span>
                        {isSelected && (
                          <span
                            className="w-1.5 h-1.5 bg-[var(--accent)] shrink-0"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Document Theme Toggle */}
                <div className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Apply Theme to PDF Pages
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Keep off to preserve original photo, diagram, and clinical image colors.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.applyThemeToDocument}
                    onClick={() =>
                      onUpdateSettings({ applyThemeToDocument: !settings.applyThemeToDocument })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.applyThemeToDocument
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.applyThemeToDocument ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Invert Diagrams in Dark Mode (Reader & Quiz Mode) */}
                <div className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Invert Diagrams in Dark Mode
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Softly inverts bright white tables &amp; audiograms in Reader and Quiz Mode.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.dimMediaInDarkMode)}
                    onClick={() =>
                      onUpdateSettings({ dimMediaInDarkMode: !settings.dimMediaInDarkMode })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.dimMediaInDarkMode
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.dimMediaInDarkMode ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Haptic Feedback */}
                <div className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Haptic Feedback
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Subtle vibration when grading answers on Android.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.hapticsEnabled ?? true}
                    onClick={() =>
                      onUpdateSettings({ hapticsEnabled: !(settings.hapticsEnabled ?? true) })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.hapticsEnabled ?? true
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {(settings.hapticsEnabled ?? true) ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Keep Screen Awake (Wake Lock) */}
                <div className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Keep Screen Awake
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Prevents the screen from dimming or locking while studying or quizzing.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.keepScreenAwake)}
                    onClick={() =>
                      onUpdateSettings({ keepScreenAwake: !settings.keepScreenAwake })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.keepScreenAwake
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.keepScreenAwake ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Daily Quiz Goal */}
                <div className="px-3 py-2.5 sm:py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Daily Quiz Goal
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Target answered questions per day for your streak.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {[10, 20, 30, 50, 100].map((g) => {
                      const active = (settings.dailyQuizGoal ?? 30) === g;
                      return (
                        <button
                          key={g}
                          type="button"
                          onClick={() => onUpdateSettings({ dailyQuizGoal: g })}
                          className={`h-8 px-2 border text-[11px] font-mono-tabular font-semibold cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {g}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Study & iPadOS Controls */}
            <section aria-labelledby="settings-study-heading" className="space-y-1.5">
              <h2
                id="settings-study-heading"
                className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                Study &amp; iPadOS Controls
              </h2>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                {/* Crop Headers & Footers (Continuous Sheet) */}
                <div className="px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--text-primary)]">
                        Crop Headers &amp; Footers (Continuous Sheet)
                      </p>
                      <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                        Trims page headers, footers, and page gaps so questions flow seamlessly.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.cropHeaderFooter}
                      onClick={() =>
                        onUpdateSettings({ cropHeaderFooter: !settings.cropHeaderFooter })
                      }
                      className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                        settings.cropHeaderFooter
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {settings.cropHeaderFooter ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {settings.cropHeaderFooter && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="space-y-1 block">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-[var(--text-primary)]">Top Crop</span>
                          <span className="font-mono-tabular font-semibold text-[var(--accent)]">
                            {settings.cropTopPct}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={20}
                          step={1}
                          value={settings.cropTopPct}
                          onChange={(e) =>
                            onUpdateSettings({ cropTopPct: parseInt(e.target.value, 10) || 0 })
                          }
                          aria-label="Top header crop percentage"
                          className="w-full h-6 sm:h-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </label>

                      <label className="space-y-1 block">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-[var(--text-primary)]">
                            Bottom Crop
                          </span>
                          <span className="font-mono-tabular font-semibold text-[var(--accent)]">
                            {settings.cropBottomPct}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={20}
                          step={1}
                          value={settings.cropBottomPct}
                          onChange={(e) =>
                            onUpdateSettings({ cropBottomPct: parseInt(e.target.value, 10) || 0 })
                          }
                          aria-label="Bottom footer crop percentage"
                          className="w-full h-6 sm:h-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </label>
                      <div className="sm:col-span-2 pt-2 border-t border-[var(--border-subtle)]/60 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold text-[var(--text-primary)]">
                            Auto-Trim Side Margins
                          </p>
                          <p className="text-[11px] text-[var(--text-secondary)] leading-snug">
                            Removes blank left/right PDF margins so question text fills the screen larger.
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.cropSideMargins !== false}
                          onClick={() =>
                            onUpdateSettings({
                              cropSideMargins: settings.cropSideMargins === false,
                            })
                          }
                          className={`h-9 sm:h-7 min-w-[54px] px-2 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                            settings.cropSideMargins !== false
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                              : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          {settings.cropSideMargins !== false ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Spoiler Mask Mode */}
                <div className="px-3 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Spoiler Mask Mode
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Blurs answer letters until tapped or toggled with Space.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.spoilerMask}
                    onClick={() => onUpdateSettings({ spoilerMask: !settings.spoilerMask })}
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.spoilerMask
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.spoilerMask ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Auto-Follow Section */}
                <div className="px-3 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Automatic Section Switching
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Syncs the Answer Key table to the PDF section currently in view.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoFollowSection}
                    onClick={() =>
                      onUpdateSettings({ autoFollowSection: !settings.autoFollowSection })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.autoFollowSection
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.autoFollowSection ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Apple Pencil / Stylus Mode */}
                <div className="px-3 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Apple Pencil / Stylus Mode
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Stylus draws, highlights, and erases while fingers scroll, pan, and zoom.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.pencilInstantInk}
                    onClick={() =>
                      onUpdateSettings({ pencilInstantInk: !settings.pencilInstantInk })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.pencilInstantInk
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.pencilInstantInk ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Show Annotation Tools */}
                <div className="px-3 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Show Annotation Tools
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Shows Pen, Highlighter, and Eraser buttons inside the reader toolbar.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.showAnnotationTools}
                    onClick={() =>
                      onUpdateSettings({
                        showAnnotationTools: !settings.showAnnotationTools,
                      })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.showAnnotationTools
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.showAnnotationTools ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Remove Watermarks on Import */}
                <div className="px-3 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Remove Watermarks on Import
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      Strips watermark layers, diagonal stamps, and overlays when importing PDFs.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.removeWatermarksOnImport}
                    onClick={() =>
                      onUpdateSettings({
                        removeWatermarksOnImport: !settings.removeWatermarksOnImport,
                      })
                    }
                    className={`h-10 sm:h-8 min-w-[60px] sm:min-w-[58px] px-2.5 border text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer shrink-0 ${
                      settings.removeWatermarksOnImport
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {settings.removeWatermarksOnImport ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </section>
          </div>

          {/* Right Column: Storage & Backup + Keyboard Shortcuts */}
          <div className="md:col-span-5 space-y-3.5">
            {/* Section 3: Storage & Backup */}
            <section aria-labelledby="settings-storage-heading" className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                <h2
                  id="settings-storage-heading"
                  className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                >
                  Storage &amp; Backup
                </h2>
              </div>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-2 font-mono-tabular">
                  <div>
                    <p className="text-[10px] text-[var(--text-muted)] uppercase">PDFs</p>
                    <p className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                      {stats ? stats.documentCount : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[var(--text-muted)] uppercase">Size</p>
                    <p className="text-sm font-bold text-[var(--text-primary)] mt-0.5 truncate">
                      {stats ? formatBytes(stats.totalPdfBytes) : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[var(--text-muted)] uppercase">Pages</p>
                    <p className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                      {stats ? stats.annotatedPagesCount : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[var(--text-muted)] uppercase">Strokes</p>
                    <p className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                      {stats ? stats.totalStrokesCount : '—'}
                    </p>
                  </div>
                </div>

                {stats?.quotaBytes && (
                  <div>
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-secondary)] mb-1">
                      <span>IndexedDB Usage</span>
                      <span>
                        {formatBytes(usedBytes)} / {formatBytes(stats.quotaBytes)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                      <div
                        className="h-full bg-[var(--accent)]"
                        style={{ width: `${quotaPct}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Backup & Restore Actions */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    className="h-10 sm:h-8 px-3 sm:px-2.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    className="h-10 sm:h-8 px-3 sm:px-2.5 border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>

                  <div className="ml-auto">
                    {confirmClearAll ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmClearAll(false)}
                          className="h-10 sm:h-8 px-3 sm:px-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleClearAll}
                          className="h-10 sm:h-8 px-3 sm:px-2.5 bg-[var(--danger)] text-[var(--danger-fg)] text-xs font-semibold cursor-pointer"
                        >
                          Confirm
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(true)}
                        className="h-10 sm:h-8 px-3 sm:px-2.5 border border-[var(--danger)] bg-[var(--bg-canvas)] hover:bg-[var(--danger-soft)] text-[var(--danger)] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear All</span>
                      </button>
                    )}
                  </div>
                </div>

                {statusMessage && (
                  <p
                    className={`text-[11px] font-medium ${
                      statusTone === 'error' ? 'text-[var(--danger)]' : 'text-[var(--accent)]'
                    }`}
                  >
                    {statusMessage}
                  </p>
                )}
              </div>
            </section>

            {/* Section 4: Hardware Keyboard Shortcuts */}
            <section aria-labelledby="settings-shortcuts-heading" className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Keyboard className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                <h2
                  id="settings-shortcuts-heading"
                  className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                >
                  Keyboard Shortcuts
                </h2>
              </div>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <table className="w-full border-collapse text-left">
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {SHORTCUTS.map((sc) => (
                      <tr key={sc.keys}>
                        <td className="py-2 sm:py-1.5 px-2.5 text-[11px] font-mono-tabular font-semibold text-[var(--text-primary)] border-r border-[var(--border-subtle)] whitespace-nowrap w-[108px] sm:w-[124px]">
                          {sc.keys}
                        </td>
                        <td className="py-1.5 px-2.5 text-[11px] text-[var(--text-secondary)]">
                          {sc.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
};
