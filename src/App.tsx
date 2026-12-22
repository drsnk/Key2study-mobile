import { useCallback, useEffect, useState } from 'react';
import { ActiveTab, TopTabBar } from './components/TopTabBar';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import { SettingsView } from './components/SettingsView';
import { OnboardingModal } from './components/OnboardingModal';
import { openPdfDocumentFromBuffer } from './lib/pdfjs';
import { parsePdfQuestionBank } from './lib/pdfParser';
import { generateSampleQuestionBankPdf } from './lib/samplePdf';
import { stripPdfWatermarks } from './lib/watermarkRemover';
import {
  computeSha256,
  deleteDocument,
  getAllDocuments,
  hasSeenOnboarding,
  loadSettings,
  markOnboardingSeen,
  saveImportedPdf,
  saveSettings,
  updateDocumentMeta,
} from './lib/storage';
import {
  IncomingPdfMeta,
  readIncomingPdfBuffer,
  syncAndroidSystemBars,
} from './lib/androidBridge';
import { AppSettings, DocumentRecord, ImportProgress } from './types';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [openTabHashes, setOpenTabHashes] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>({ kind: 'library' });
  const [previousTab, setPreviousTab] = useState<ActiveTab>({ kind: 'library' });
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => !hasSeenOnboarding());

  // Apply Light / Dark / Pure AMOLED Black / Warm Night theme and optional document theming to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    root.setAttribute('data-theme-doc', settings.applyThemeToDocument ? 'on' : 'off');
    if (settings.theme === 'light') {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
    const themeColorMap = {
      light: '#e5e0d4',
      dark: '#21242b',
      amoled: '#0d0f12',
      warm: '#251e18',
    } as const;
    const canvasColorMap = {
      light: '#f5f2eb',
      dark: '#181a1f',
      amoled: '#000000',
      warm: '#1b1612',
    } as const;
    root.style.backgroundColor = canvasColorMap[settings.theme];
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', themeColorMap[settings.theme]);
    }
    syncAndroidSystemBars(settings.theme, themeColorMap[settings.theme], canvasColorMap[settings.theme]);
    saveSettings(settings);
  }, [settings]);

  // Global Esc shortcut to dismiss onboarding modal
  useEffect(() => {
    if (!showOnboarding) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markOnboardingSeen();
        setShowOnboarding(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showOnboarding]);

  const refreshDocuments = useCallback(async () => {
    try {
      const list = await getAllDocuments();
      setDocuments(list);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to read documents from IndexedDB.'
      );
    }
  }, []);

  useEffect(() => {
    refreshDocuments();
  }, [refreshDocuments]);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleOpenDocument = useCallback(async (hash: string) => {
    setOpenTabHashes((prev) => (prev.includes(hash) ? prev : [...prev, hash]));
    setActiveTab({ kind: 'document', hash });
    const updated = await updateDocumentMeta(hash, { lastOpenedAt: Date.now() });
    if (updated) {
      setDocuments((prev) => {
        const next = prev.map((d) => (d.hash === hash ? updated : d));
        return next.sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));
      });
    }
  }, []);

  const handleCloseDocument = useCallback(
    (hash: string) => {
      setOpenTabHashes((prev) => {
        const idx = prev.indexOf(hash);
        const next = prev.filter((h) => h !== hash);
        if (activeTab.kind === 'document' && activeTab.hash === hash) {
          if (next.length > 0) {
            const fallbackHash = next[Math.min(idx, next.length - 1)];
            setActiveTab({ kind: 'document', hash: fallbackHash });
          } else {
            setActiveTab({ kind: 'library' });
          }
        }
        return next;
      });
    },
    [activeTab]
  );

  const handleDeleteDocument = useCallback(
    async (hash: string) => {
      handleCloseDocument(hash);
      await deleteDocument(hash);
      setDocuments((prev) => prev.filter((d) => d.hash !== hash));
    },
    [handleCloseDocument]
  );

  const ingestPdfBuffer = useCallback(
    async (
      buffer: ArrayBuffer,
      fileName: string,
      fileIndex: number,
      totalFiles: number
    ): Promise<DocumentRecord> => {
      setImportProgress({
        active: true,
        fileName,
        stage: 'hashing',
        percent: 12,
        currentFileIndex: fileIndex,
        totalFiles,
      });

      const hash = await computeSha256(buffer);

      let workingBuffer = buffer;
      const shouldCleanWatermarks = settings.removeWatermarksOnImport;
      if (shouldCleanWatermarks) {
        setImportProgress({
          active: true,
          fileName,
          stage: 'cleaning',
          percent: 22,
          currentFileIndex: fileIndex,
          totalFiles,
        });
        const cleanResult = await stripPdfWatermarks(buffer);
        workingBuffer = cleanResult.cleanedBuffer;
      }

      setImportProgress({
        active: true,
        fileName,
        stage: 'parsing',
        percent: 32,
        currentFileIndex: fileIndex,
        totalFiles,
      });

      const pdfDoc = await openPdfDocumentFromBuffer(workingBuffer);
      let parsedMap;
      try {
        parsedMap = await parsePdfQuestionBank(pdfDoc, (parsePct) => {
          setImportProgress({
            active: true,
            fileName,
            stage: 'parsing',
            percent: Math.min(92, 32 + Math.round(parsePct * 0.6)),
            currentFileIndex: fileIndex,
            totalFiles,
          });
        });
      } finally {
        // Destroy temporary PDF.js document proxy immediately after indexing to keep RAM flat
        await pdfDoc.destroy();
      }

      setImportProgress({
        active: true,
        fileName,
        stage: 'storing',
        percent: 96,
        currentFileIndex: fileIndex,
        totalFiles,
      });

      const saved = await saveImportedPdf(
        hash,
        workingBuffer,
        fileName,
        parsedMap.totalPages,
        parsedMap,
        shouldCleanWatermarks
      );
      return saved;
    },
    [settings.removeWatermarksOnImport]
  );

  const handleImportFiles = useCallback(
    async (filesInput: FileList | File[]) => {
      const files = Array.from(filesInput).filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (files.length === 0) {
        setErrorMessage('Please select one or more PDF (.pdf) files.');
        return;
      }

      setErrorMessage(null);
      let lastImported: DocumentRecord | null = null;

      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const buffer = await file.arrayBuffer();
          lastImported = await ingestPdfBuffer(buffer, file.name, i + 1, files.length);
        }

        await refreshDocuments();

        // Automatically open if a single PDF was imported
        if (files.length === 1 && lastImported) {
          await handleOpenDocument(lastImported.hash);
        }
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? `Import failed: ${err.message}`
            : 'Unable to parse one of the selected PDFs.'
        );
      } finally {
        setImportProgress(null);
      }
    },
    [ingestPdfBuffer, refreshDocuments, handleOpenDocument]
  );

  const handleLoadSamplePdf = useCallback(async () => {
    setErrorMessage(null);
    try {
      const { fileName, buffer } = generateSampleQuestionBankPdf();
      const saved = await ingestPdfBuffer(buffer, fileName, 1, 1);
      await refreshDocuments();
      await handleOpenDocument(saved.hash);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? `Sample load failed: ${err.message}` : 'Failed to load sample PDF.'
      );
    } finally {
      setImportProgress(null);
    }
  }, [ingestPdfBuffer, refreshDocuments, handleOpenDocument]);

  // Handle incoming PDFs opened/shared from Android ("Open with Key to Study")
  useEffect(() => {
    window.__onKeyToStudyIncomingPdf = async (meta: IncomingPdfMeta) => {
      setErrorMessage(null);
      setActiveTab({ kind: 'library' });
      try {
        const buffer = readIncomingPdfBuffer(meta);
        const saved = await ingestPdfBuffer(buffer, meta.fileName || 'Document.pdf', 1, 1);
        await refreshDocuments();
        await handleOpenDocument(saved.hash);
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? `Import failed: ${err.message}`
            : 'Unable to open the incoming PDF file.'
        );
      } finally {
        setImportProgress(null);
      }
    };
    try {
      window.KeyToStudyAndroid?.notifyAppReady();
    } catch {
      // Ignore outside native APK
    }
    return () => {
      delete window.__onKeyToStudyIncomingPdf;
    };
  }, [ingestPdfBuffer, refreshDocuments, handleOpenDocument]);

  // Handle Android hardware Back button navigation before exiting the app
  useEffect(() => {
    window.__onKeyToStudyBackPress = () => {
      if (showOnboarding) {
        markOnboardingSeen();
        setShowOnboarding(false);
        return true;
      }
      if (activeTab.kind === 'settings') {
        setActiveTab(previousTab);
        return true;
      }
      if (activeTab.kind === 'document') {
        setActiveTab({ kind: 'library' });
        return true;
      }
      return false;
    };
    return () => {
      delete window.__onKeyToStudyBackPress;
    };
  }, [showOnboarding, activeTab, previousTab]);

  const handleUpdateDocumentRecord = useCallback((updated: DocumentRecord) => {
    setDocuments((prev) => prev.map((d) => (d.hash === updated.hash ? updated : d)));
  }, []);

  const handleToggleSettings = useCallback(() => {
    if (activeTab.kind === 'settings') {
      setActiveTab(previousTab);
    } else {
      setPreviousTab(activeTab);
      setActiveTab({ kind: 'settings' });
    }
  }, [activeTab, previousTab]);

  const handleAllDataCleared = useCallback(() => {
    setDocuments([]);
    setOpenTabHashes([]);
    setPreviousTab({ kind: 'library' });
  }, []);

  const openTabs: DocumentRecord[] = openTabHashes
    .map((h) => documents.find((d) => d.hash === h))
    .filter((d): d is DocumentRecord => Boolean(d));

  // Global keyboard shortcuts: L -> Library, [ / ] (or Alt+Left/Right) -> Previous / Next tab
  useEffect(() => {
    if (showOnboarding) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.metaKey || e.ctrlKey) return;

      // Open Library: L (without Alt)
      if (!e.altKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        setActiveTab({ kind: 'library' });
        return;
      }

      // Switch tabs: [ / ] or Alt + ArrowLeft / ArrowRight
      const isPrevTab =
        (!e.altKey && e.key === '[') || (e.altKey && e.key === 'ArrowLeft');
      const isNextTab =
        (!e.altKey && e.key === ']') || (e.altKey && e.key === 'ArrowRight');

      if (!isPrevTab && !isNextTab) return;

      e.preventDefault();
      const tabSequence: ActiveTab[] = [
        { kind: 'library' },
        ...openTabs.map((doc): ActiveTab => ({ kind: 'document', hash: doc.hash })),
      ];

      if (tabSequence.length <= 1) {
        setActiveTab({ kind: 'library' });
        return;
      }

      const currentIdx = tabSequence.findIndex((t) =>
        t.kind === 'library'
          ? activeTab.kind === 'library'
          : t.kind === 'document' && activeTab.kind === 'document' && activeTab.hash === t.hash
      );

      if (currentIdx === -1) {
        // Currently in Settings: jump to first open doc on Next, or last open doc on Prev
        setActiveTab(isNextTab ? tabSequence[0] : tabSequence[tabSequence.length - 1]);
        return;
      }

      const delta = isNextTab ? 1 : -1;
      const nextIdx = (currentIdx + delta + tabSequence.length) % tabSequence.length;
      setActiveTab(tabSequence[nextIdx]);
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [showOnboarding, openTabs, activeTab]);

  const activeDocRecord =
    activeTab.kind === 'document'
      ? documents.find((d) => d.hash === activeTab.hash) ?? null
      : null;

  return (
    <div className="app-shell-viewport flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Persistent Top Tab Bar Across All Views */}
      <TopTabBar
        activeTab={activeTab}
        openTabs={openTabs}
        onSelectLibrary={() => setActiveTab({ kind: 'library' })}
        onSelectDocument={(hash) => handleOpenDocument(hash)}
        onCloseDocument={handleCloseDocument}
        onToggleSettings={handleToggleSettings}
      />

      {/* Active Workspace Screen */}
      {activeTab.kind === 'library' && (
        <LibraryView
          documents={documents}
          importProgress={importProgress}
          errorMessage={errorMessage}
          removeWatermarksOnImport={settings.removeWatermarksOnImport}
          onToggleRemoveWatermarks={() =>
            handleUpdateSettings({
              removeWatermarksOnImport: !settings.removeWatermarksOnImport,
            })
          }
          onDismissError={() => setErrorMessage(null)}
          onImportFiles={handleImportFiles}
          onLoadSamplePdf={handleLoadSamplePdf}
          onOpenDocument={handleOpenDocument}
          onDeleteDocument={handleDeleteDocument}
        />
      )}

      {activeTab.kind === 'document' && activeDocRecord && (
        <ReaderView
          key={activeDocRecord.hash}
          docRecord={activeDocRecord}
          settings={settings}
          isActiveTab={!showOnboarding}
          onUpdateDocument={handleUpdateDocumentRecord}
          onUpdateSettings={handleUpdateSettings}
        />
      )}

      {activeTab.kind === 'settings' && (
        <SettingsView
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onShowOnboarding={() => setShowOnboarding(true)}
          onDataChanged={refreshDocuments}
          onAllDataCleared={handleAllDataCleared}
        />
      )}

      {/* First-Run Interactive Onboarding Modal (Artboard 4) */}
      <OnboardingModal
        isOpen={showOnboarding}
        onClose={() => {
          markOnboardingSeen();
          setShowOnboarding(false);
        }}
      />
    </div>
  );
}
