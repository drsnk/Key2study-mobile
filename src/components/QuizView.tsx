import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Contrast,
  Eye,
  FileText,
  Flame,
  Minus,
  Pause,
  Play,
  RotateCcw,
  Search,
  Shuffle,
  StickyNote,
  Strikethrough,
  Table2,
  TrendingDown,
  X,
} from 'lucide-react';
import { openPdfDocumentFromBuffer, PdfDocumentProxy } from '../lib/pdfjs';
import {
  clearSavedQuizSession,
  getFileBuffer,
  loadDailyStudyStats,
  loadSavedQuizSession,
  resetDocumentQuizProgress,
  saveQuestionNote,
  saveQuizSession,
  triggerHapticFeedback,
  updateDocumentMeta,
} from '../lib/storage';
import {
  createReflowPageCache,
  extractPageReflowQuestions,
  ReflowPageCache,
  ReflowPdfSlice,
  ReflowQuestionBlock,
} from '../lib/textReflow';
import {
  buildQuizPool,
  cleanQuizTitle,
  cleanSectionName,
  collectFilteredQuizItems,
  computeDocumentMastery,
  computeGlobalMastery,
  computeMasteryStatsFromItems,
  computeScoringBreakdown,
  computeSectionMastery,
  computeStudyStreak,
  computeWeakestChapters,
  getMasteryStatus,
  getQuizReadyQuestions,
  hydrateSavedQuizItems,
  isChoiceMatchingAnswer,
  isQuestionDue,
  QuizItem,
  sectionSelectionKey,
} from '../lib/quizEngine';
import {
  AppSettings,
  DocumentRecord,
  MasteryStatus,
  QuestionMasteryRecord,
  QuizConfig,
  QuizFilter,
  QuizOrder,
  SavedQuizSession,
  ScoringPreset,
} from '../types';
import { QuestionVisualSnippet } from './ReflowReaderPane';
import { ImageLightbox } from './ImageLightbox';

interface QuizViewProps {
  documents: DocumentRecord[];
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRecordAttempt: (
    docHash: string,
    questionKey: string,
    isCorrect: boolean,
    choice?: string
  ) => Promise<void>;
  onUpdateDocument: (updated: DocumentRecord) => void;
  onOpenQuestionInPdf: (docHash: string, page: number, sectionId: string, qNo: string) => void;
}

const MAX_CACHED_PDFS = 2;
const QUIZ_LIMIT_OPTIONS: Array<number | 'all'> = [10, 20, 30, 50, 'all'];
const TIMER_OPTIONS: Array<{ secPerQ: number; label: string }> = [
  { secPerQ: 0, label: 'Off' },
  { secPerQ: 30, label: '30s/Q' },
  { secPerQ: 60, label: '60s/Q' },
  { secPerQ: 90, label: '90s/Q' },
];
const SCORING_OPTIONS: Array<{ id: ScoringPreset; label: string }> = [
  { id: 'none', label: 'Off' },
  { id: 'neet', label: '+4 / −1' },
  { id: 'inicet', label: '+1 / −0.33' },
];
const FILTER_OPTIONS: Array<{ id: QuizFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'due', label: 'Due' },
  { id: 'unseen', label: 'Unseen' },
  { id: 'weak', label: 'Weak' },
  { id: 'unmastered', label: 'Unmast.' },
  { id: 'learning', label: 'Learning' },
  { id: 'bookmarked', label: 'Saved' },
  { id: 'noted', label: 'Notes' },
];
const ORDER_OPTIONS: Array<{ id: QuizOrder; label: string }> = [
  { id: 'random', label: 'Random' },
  { id: 'weak-first', label: 'Weak First' },
  { id: 'sequential', label: 'In Order' },
];
const FALLBACK_LABELS = ['A', 'B', 'C', 'D'];

interface PdfCacheEntry {
  doc: PdfDocumentProxy;
  reflowCache: ReflowPageCache;
}

function formatTimer(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

const MasteryBar: React.FC<{
  mastered: number;
  learning: number;
  weak: number;
  total: number;
  heightClass?: string;
}> = ({ mastered, learning, weak, total, heightClass = 'h-1.5' }) => {
  if (total <= 0) return <div className={`w-full ${heightClass} bg-[var(--border-subtle)]/50`} />;
  return (
    <div className={`w-full ${heightClass} bg-[var(--border-subtle)]/45 flex overflow-hidden`} aria-hidden="true">
      {mastered > 0 && <span className="h-full bg-[var(--success)]" style={{ width: `${(mastered / total) * 100}%` }} />}
      {learning > 0 && <span className="h-full bg-[var(--accent)]" style={{ width: `${(learning / total) * 100}%` }} />}
      {weak > 0 && <span className="h-full bg-[var(--danger)]" style={{ width: `${(weak / total) * 100}%` }} />}
    </div>
  );
};

function statusLabel(status: MasteryStatus): string {
  return status === 'mastered' ? 'Mastered' : status === 'learning' ? 'Learning' : status === 'weak' ? 'Weak' : 'New';
}

function statusBadgeClass(status: MasteryStatus): string {
  if (status === 'mastered') return 'border-[var(--success)]/60 text-[var(--success)] bg-[var(--success)]/10';
  if (status === 'learning') return 'border-[var(--accent)]/60 text-[var(--accent)] bg-[var(--accent-soft)]';
  if (status === 'weak') return 'border-[var(--danger)]/60 text-[var(--danger)] bg-[var(--danger-soft)]';
  return 'border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-canvas)]';
}

export const QuizView: React.FC<QuizViewProps> = ({
  documents,
  settings,
  onUpdateSettings,
  onRecordAttempt,
  onUpdateDocument,
  onOpenQuestionInPdf,
}) => {
  const quizEligibleDocs = useMemo(
    () => documents.filter((d) => (d.parsedMap?.sections ?? []).some((s) => getQuizReadyQuestions(s).length > 0)),
    [documents]
  );

  const [selectedDocHashes, setSelectedDocHashes] = useState<string[]>(() => quizEligibleDocs.map((d) => d.hash));
  const [selectedSectionKeys, setSelectedSectionKeys] = useState<string[]>(() =>
    quizEligibleDocs.flatMap((d) =>
      (d.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0).map((s) => sectionSelectionKey(d.hash, s.id))
    )
  );
  const [expandedDocHashes, setExpandedDocHashes] = useState<Set<string>>(() => {
    const first = quizEligibleDocs[0]?.hash;
    return first ? new Set([first]) : new Set();
  });
  const [sectionQuery, setSectionQuery] = useState('');
  const [confirmResetHash, setConfirmResetHash] = useState<string | null>(null);

  const [filter, setFilter] = useState<QuizFilter>('all');
  const [order, setOrder] = useState<QuizOrder>('random');
  const [limit, setLimit] = useState<number | 'all'>(20);
  const [instantFeedback, setInstantFeedback] = useState<boolean>(true);
  const [examSecPerQ, setExamSecPerQ] = useState<number>(60);
  const [scoringPreset, setScoringPreset] = useState<ScoringPreset>('none');

  // Saved session & daily goal state
  const [savedSession, setSavedSession] = useState<SavedQuizSession | null>(() => loadSavedQuizSession());
  const [dailyStatsVersion, setDailyStatsVersion] = useState(0);

  // Active session state
  const [screen, setScreen] = useState<'setup' | 'active' | 'summary'>('setup');
  const [sessionItems, setSessionItems] = useState<QuizItem[]>([]);
  const [sessionInstantFeedback, setSessionInstantFeedback] = useState<boolean>(true);
  const [sessionScoringPreset, setSessionScoringPreset] = useState<ScoringPreset>('none');
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [selectedChoices, setSelectedChoices] = useState<Record<string, string>>({});
  const [gradedIds, setGradedIds] = useState<Set<string>>(() => new Set());
  const [eliminatedByItem, setEliminatedByItem] = useState<Record<string, string[]>>({});
  const [examTotalSec, setExamTotalSec] = useState<number>(0);
  const [examTimeLeftSec, setExamTimeLeftSec] = useState<number>(0);
  const [showInlineExplanation, setShowInlineExplanation] = useState<boolean>(false);
  const [expandFullExplanation, setExpandFullExplanation] = useState<boolean>(false);
  const [lightboxSlice, setLightboxSlice] = useState<ReflowPdfSlice | null>(null);
  const [isNoteEditorOpen, setIsNoteEditorOpen] = useState<boolean>(false);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [summaryFilter, setSummaryFilter] = useState<'missed' | 'all'>('missed');
  const [forceRawIds, setForceRawIds] = useState<Set<string>>(() => new Set());
  const [activeBlock, setActiveBlock] = useState<ReflowQuestionBlock | null>(null);
  const [activePdfDoc, setActivePdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [isLoadingQuestion, setIsLoadingQuestion] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const pdfCacheRef = useRef<Map<string, PdfCacheEntry>>(new Map());
  const quizScrollRef = useRef<HTMLDivElement | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);
  const finishRef = useRef<() => void>(() => {});

  const dailyGoal = settings.dailyQuizGoal ?? 30;
  const isDarkTheme = settings.theme !== 'light';
  const invertMedia = isDarkTheme && Boolean(settings.dimMediaInDarkMode);
  const hapticsEnabled = settings.hapticsEnabled ?? true;

  const { todayCount, streak } = useMemo(() => {
    void dailyStatsVersion;
    return computeStudyStreak(loadDailyStudyStats().countsByDate);
  }, [dailyStatsVersion]);

  // Keep selections synced when PDFs are added/deleted
  useEffect(() => {
    const validHashes = new Set(quizEligibleDocs.map((d) => d.hash));
    setSelectedDocHashes((prev) => {
      const kept = prev.filter((h) => validHashes.has(h));
      return kept.length === 0 && quizEligibleDocs.length > 0 && prev.length === 0
        ? quizEligibleDocs.map((d) => d.hash)
        : kept;
    });
    setSelectedSectionKeys((prev) => {
      const validSecKeys = new Set(
        quizEligibleDocs.flatMap((d) =>
          (d.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0).map((s) => sectionSelectionKey(d.hash, s.id))
        )
      );
      const kept = prev.filter((k) => validSecKeys.has(k));
      return kept.length === 0 && prev.length === 0 && validSecKeys.size > 0
        ? Array.from(validSecKeys)
        : kept;
    });
  }, [quizEligibleDocs]);

  // Destroy cached PDF.js documents on unmount
  useEffect(() => {
    const cache = pdfCacheRef.current;
    return () => {
      for (const entry of cache.values()) {
        entry.doc.destroy().catch(() => {});
      }
      cache.clear();
    };
  }, []);

  // Persist active quiz session so users can pause, switch tabs, or reopen the app cleanly
  const persistSessionSnapshot = useCallback(
    (override?: Partial<SavedQuizSession>) => {
      if (sessionItems.length === 0) return;
      const snap: SavedQuizSession = {
        savedAt: Date.now(),
        itemRefs: sessionItems.map((it) => ({
          docHash: it.docHash,
          sectionId: it.sectionId,
          numericNo: it.question.numericNo,
          page: it.question.page,
          qNo: it.question.qNo,
        })),
        instantFeedback: sessionInstantFeedback,
        currentIndex,
        selectedChoices,
        gradedIds: Array.from(gradedIds),
        eliminatedByItem,
        examTotalSec,
        examTimeLeftSec,
        scoringPreset: sessionScoringPreset,
        ...override,
      };
      saveQuizSession(snap);
      setSavedSession(snap);
    },
    [sessionItems, sessionInstantFeedback, currentIndex, selectedChoices, gradedIds, eliminatedByItem, examTotalSec, examTimeLeftSec, sessionScoringPreset]
  );

  useEffect(() => {
    if (screen === 'active' && sessionItems.length > 0) {
      persistSessionSnapshot();
    }
  }, [screen, sessionItems.length, currentIndex, selectedChoices, gradedIds, eliminatedByItem, persistSessionSnapshot]);

  // Exam countdown timer
  useEffect(() => {
    if (screen !== 'active' || sessionInstantFeedback || examTotalSec <= 0) return;
    if (examTimeLeftSec <= 0) {
      finishRef.current();
      return;
    }
    const id = window.setInterval(() => {
      setExamTimeLeftSec((prev) => {
        const next = Math.max(0, prev - 1);
        if (next === 0) {
          window.setTimeout(() => finishRef.current(), 0);
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [screen, sessionInstantFeedback, examTotalSec, examTimeLeftSec > 0]);

  const getCachedPdfEntry = useCallback(async (docHash: string): Promise<PdfCacheEntry> => {
    const cache = pdfCacheRef.current;
    const hit = cache.get(docHash);
    if (hit) {
      cache.delete(docHash);
      cache.set(docHash, hit);
      return hit;
    }
    const buffer = await getFileBuffer(docHash);
    if (!buffer) throw new Error('Could not load PDF data from local storage.');
    const doc = await openPdfDocumentFromBuffer(buffer);
    const entry: PdfCacheEntry = { doc, reflowCache: createReflowPageCache() };
    while (cache.size >= MAX_CACHED_PDFS) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      oldest?.doc.destroy().catch(() => {});
    }
    cache.set(docHash, entry);
    return entry;
  }, []);

  const globalStats = useMemo(() => computeGlobalMastery(quizEligibleDocs), [quizEligibleDocs]);
  const weakestChapters = useMemo(() => computeWeakestChapters(quizEligibleDocs, 5), [quizEligibleDocs]);

  const currentConfig: QuizConfig = useMemo(
    () => ({ selectedDocHashes, selectedSectionKeys, filter, order, limit, instantFeedback }),
    [selectedDocHashes, selectedSectionKeys, filter, order, limit, instantFeedback]
  );

  const filterCounts = useMemo(() => {
    const allInScope = collectFilteredQuizItems(quizEligibleDocs, {
      selectedDocHashes,
      selectedSectionKeys,
      filter: 'all',
    });
    const docByHash = new Map(quizEligibleDocs.map((d) => [d.hash, d]));
    const counts: Record<QuizFilter, number> = {
      all: allInScope.length,
      due: 0,
      unseen: 0,
      weak: 0,
      learning: 0,
      unmastered: 0,
      bookmarked: 0,
      noted: 0,
    };
    for (const item of allInScope) {
      const rec = docByHash.get(item.docHash)?.quizProgress?.[item.questionKey];
      if (isQuestionDue(rec)) counts.due++;
      if (item.status === 'unseen') counts.unseen++;
      if (item.status === 'weak') counts.weak++;
      if (item.status === 'learning') counts.learning++;
      if (item.status !== 'mastered') counts.unmastered++;
      if (item.isBookmarked) counts.bookmarked++;
      if (item.hasNote) counts.noted++;
    }
    return counts;
  }, [quizEligibleDocs, selectedDocHashes, selectedSectionKeys]);

  const scopeMasteryStats = useMemo(() => {
    const docSet = new Set(selectedDocHashes);
    const secSet = new Set(selectedSectionKeys);
    const items: Array<{ record?: QuestionMasteryRecord | null }> = [];
    for (const doc of quizEligibleDocs) {
      if (!docSet.has(doc.hash)) continue;
      const progress = doc.quizProgress ?? {};
      for (const sec of doc.parsedMap?.sections ?? []) {
        if (!secSet.has(sectionSelectionKey(doc.hash, sec.id))) continue;
        for (const q of getQuizReadyQuestions(sec)) {
          items.push({ record: progress[`${sec.id}:${q.numericNo}`] });
        }
      }
    }
    return computeMasteryStatsFromItems(items);
  }, [quizEligibleDocs, selectedDocHashes, selectedSectionKeys]);

  const matchingCount = filterCounts[filter];
  const launchCount = limit === 'all' ? matchingCount : Math.min(matchingCount, limit);
  const fontSize = settings.readerFontSize ?? 16;
  const cropTopFrac = settings.cropHeaderFooter ? settings.cropTopPct / 100 : 0;
  const cropBottomFrac = settings.cropHeaderFooter ? settings.cropBottomPct / 100 : 0;
  const activeItem = sessionItems[currentIndex] ?? null;

  // Reset inline explanation, lightbox & note editor when navigating to a different question
  useEffect(() => {
    setShowInlineExplanation(false);
    setExpandFullExplanation(false);
    setLightboxSlice(null);
    setIsNoteEditorOpen(false);
  }, [activeItem?.id]);

  // Load current question's PDF content, images, tables, and cross-page continuations
  useEffect(() => {
    if (screen !== 'active' || !activeItem) return;
    let cancelled = false;
    setIsLoadingQuestion(true);
    setLoadError(null);
    setActiveBlock(null);

    const load = async () => {
      try {
        const entry = await getCachedPdfEntry(activeItem.docHash);
        if (cancelled) return;
        setActivePdfDoc(entry.doc);
        const docRec = documents.find((d) => d.hash === activeItem.docHash);
        const section = docRec?.parsedMap?.sections.find((s) => s.id === activeItem.sectionId);
        const sectionQs = section?.questions ?? [activeItem.question];
        const questionsByPage = new Map<number, typeof sectionQs>();
        for (const q of sectionQs) {
          const arr = questionsByPage.get(q.page) ?? [];
          arr.push(q);
          questionsByPage.set(q.page, arr);
        }
        const pageQs = questionsByPage.get(activeItem.question.page) ?? [activeItem.question];
        const map = await extractPageReflowQuestions(
          entry.doc,
          activeItem.question.page,
          pageQs,
          questionsByPage,
          cropTopFrac,
          cropBottomFrac,
          entry.reflowCache
        );
        if (cancelled) return;
        setActiveBlock(map.get(`${activeItem.question.page}:${activeItem.question.qNo}`) ?? null);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Unable to render this question.');
      } finally {
        if (!cancelled) setIsLoadingQuestion(false);
      }
    };

    load();
    quizScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    return () => {
      cancelled = true;
    };
  }, [screen, activeItem, documents, getCachedPdfEntry, cropTopFrac, cropBottomFrac]);

  const toggleDocSelection = (doc: DocumentRecord) => {
    const docSecKeys = (doc.parsedMap?.sections ?? [])
      .filter((s) => getQuizReadyQuestions(s).length > 0)
      .map((s) => sectionSelectionKey(doc.hash, s.id));
    if (selectedDocHashes.includes(doc.hash)) {
      setSelectedDocHashes((prev) => prev.filter((h) => h !== doc.hash));
      setSelectedSectionKeys((prev) => prev.filter((k) => !docSecKeys.includes(k)));
    } else {
      setSelectedDocHashes((prev) => (prev.includes(doc.hash) ? prev : [...prev, doc.hash]));
      setSelectedSectionKeys((prev) => Array.from(new Set([...prev, ...docSecKeys])));
    }
  };

  const toggleSectionSelection = (doc: DocumentRecord, secId: string) => {
    const key = sectionSelectionKey(doc.hash, secId);
    const nextSecKeys = selectedSectionKeys.includes(key)
      ? selectedSectionKeys.filter((k) => k !== key)
      : [...selectedSectionKeys, key];
    setSelectedSectionKeys(nextSecKeys);
    const anyDocSecSelected = (doc.parsedMap?.sections ?? []).some((s) =>
      nextSecKeys.includes(sectionSelectionKey(doc.hash, s.id))
    );
    setSelectedDocHashes((prev) =>
      anyDocSecSelected ? (prev.includes(doc.hash) ? prev : [...prev, doc.hash]) : prev.filter((h) => h !== doc.hash)
    );
  };

  const selectAllScope = () => {
    setSelectedDocHashes(quizEligibleDocs.map((d) => d.hash));
    setSelectedSectionKeys(
      quizEligibleDocs.flatMap((d) =>
        (d.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0).map((s) => sectionSelectionKey(d.hash, s.id))
      )
    );
  };

  const clearAllScope = () => {
    setSelectedDocHashes([]);
    setSelectedSectionKeys([]);
  };

  const launchSession = (items: QuizItem[], useInstant: boolean, secPerQ = 0, preset: ScoringPreset = 'none') => {
    if (items.length === 0) return;
    const totalSec = !useInstant && secPerQ > 0 ? items.length * secPerQ : 0;
    setSessionItems(items);
    setSessionInstantFeedback(useInstant);
    setSessionScoringPreset(useInstant ? 'none' : preset);
    setCurrentIndex(0);
    setSelectedChoices({});
    setGradedIds(new Set());
    setEliminatedByItem({});
    setExamTotalSec(totalSec);
    setExamTimeLeftSec(totalSec);
    setForceRawIds(new Set());
    setSummaryFilter('missed');
    setShowInlineExplanation(false);
    setExpandFullExplanation(false);
    setLightboxSlice(null);
    setIsNoteEditorOpen(false);
    setScreen('active');
  };

  const handleStartQuiz = () => {
    const pool = buildQuizPool(quizEligibleDocs, currentConfig);
    launchSession(pool, instantFeedback, examSecPerQ, scoringPreset);
  };

  const handleDrillChapter = (docHash: string, sectionId: string) => {
    const pool = buildQuizPool(quizEligibleDocs, {
      selectedDocHashes: [docHash],
      selectedSectionKeys: [sectionSelectionKey(docHash, sectionId)],
      filter: 'all',
      order: 'weak-first',
      limit: 'all',
      instantFeedback: true,
    });
    launchSession(pool, true, 0, 'none');
  };

  const handleQuickLaunch = (targetFilter: 'weak' | 'due') => {
    const allHashes = quizEligibleDocs.map((d) => d.hash);
    const allSecKeys = quizEligibleDocs.flatMap((d) =>
      (d.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0).map((s) => sectionSelectionKey(d.hash, s.id))
    );
    const pool = buildQuizPool(quizEligibleDocs, {
      selectedDocHashes: allHashes,
      selectedSectionKeys: allSecKeys,
      filter: targetFilter,
      order: targetFilter === 'weak' ? 'random' : 'weak-first',
      limit: 'all',
      instantFeedback: true,
    });
    launchSession(pool, true, 0, 'none');
  };

  const handleResumeSavedSession = () => {
    if (!savedSession) return;
    const items = hydrateSavedQuizItems(documents, savedSession.itemRefs);
    if (items.length === 0) {
      clearSavedQuizSession();
      setSavedSession(null);
      return;
    }
    setSessionItems(items);
    setSessionInstantFeedback(savedSession.instantFeedback);
    setSessionScoringPreset(savedSession.scoringPreset ?? 'none');
    setCurrentIndex(Math.min(savedSession.currentIndex, items.length - 1));
    setSelectedChoices(savedSession.selectedChoices ?? {});
    setGradedIds(new Set(savedSession.gradedIds ?? []));
    setEliminatedByItem(savedSession.eliminatedByItem ?? {});
    setExamTotalSec(savedSession.examTotalSec ?? 0);
    setExamTimeLeftSec(savedSession.examTimeLeftSec ?? 0);
    setForceRawIds(new Set());
    setShowInlineExplanation(false);
    setLightboxSlice(null);
    setIsNoteEditorOpen(false);
    setScreen('active');
  };

  const handleSaveActiveNote = async (item: QuizItem, text: string) => {
    const updated = await saveQuestionNote(item.docHash, item.questionKey, text);
    if (updated) onUpdateDocument(updated);
    setIsNoteEditorOpen(false);
  };

  const handleDiscardSavedSession = () => {
    clearSavedQuizSession();
    setSavedSession(null);
  };

  const handlePauseQuiz = () => {
    persistSessionSnapshot();
    setScreen('setup');
  };

  const toggleEliminateOption = (itemId: string, label: string) => {
    triggerHapticFeedback('tap', hapticsEnabled);
    setEliminatedByItem((prev) => {
      const curr = new Set(prev[itemId] ?? []);
      if (curr.has(label)) curr.delete(label);
      else curr.add(label);
      return { ...prev, [itemId]: Array.from(curr) };
    });
  };

  const handlePickChoice = async (item: QuizItem, label: string) => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    const alreadyGraded = gradedIds.has(item.id);
    if (sessionInstantFeedback) {
      if (alreadyGraded) return;
      const isCorrect = isChoiceMatchingAnswer(label, item.rawAnswer);
      triggerHapticFeedback(isCorrect ? 'correct' : 'wrong', hapticsEnabled);
      setSelectedChoices((prev) => ({ ...prev, [item.id]: label }));
      setGradedIds((prev) => new Set(prev).add(item.id));
      await onRecordAttempt(item.docHash, item.questionKey, isCorrect, label);
      setDailyStatsVersion((v) => v + 1);
    } else {
      triggerHapticFeedback('tap', hapticsEnabled);
      setSelectedChoices((prev) => ({ ...prev, [item.id]: label }));
    }
  };

  const handleRevealWithoutGuess = async (item: QuizItem) => {
    if (gradedIds.has(item.id)) return;
    triggerHapticFeedback('wrong', hapticsEnabled);
    setGradedIds((prev) => new Set(prev).add(item.id));
    await onRecordAttempt(item.docHash, item.questionKey, false, undefined);
    setDailyStatsVersion((v) => v + 1);
  };

  const handleFinishSession = useCallback(async () => {
    if (!sessionInstantFeedback) {
      const newlyGraded = new Set(gradedIds);
      for (const item of sessionItems) {
        if (newlyGraded.has(item.id)) continue;
        const choice = selectedChoices[item.id];
        if (!choice) continue;
        const isCorrect = isChoiceMatchingAnswer(choice, item.rawAnswer);
        newlyGraded.add(item.id);
        await onRecordAttempt(item.docHash, item.questionKey, isCorrect, choice);
      }
      setGradedIds(newlyGraded);
      setDailyStatsVersion((v) => v + 1);
    }
    clearSavedQuizSession();
    setSavedSession(null);
    setScreen('summary');
  }, [sessionInstantFeedback, gradedIds, sessionItems, selectedChoices, onRecordAttempt]);

  finishRef.current = () => {
    void handleFinishSession();
  };

  const handleToggleBookmark = async (item: QuizItem) => {
    const doc = documents.find((d) => d.hash === item.docHash);
    if (!doc) return;
    const prev = doc.bookmarkedQuestions ?? [];
    const next = prev.includes(item.questionKey) ? prev.filter((k) => k !== item.questionKey) : [...prev, item.questionKey];
    const updated = await updateDocumentMeta(doc.hash, { bookmarkedQuestions: next });
    if (updated) onUpdateDocument(updated);
  };

  const handleResetDocMastery = async (hash: string) => {
    setConfirmResetHash(null);
    const updated = await resetDocumentQuizProgress(hash);
    if (updated) onUpdateDocument(updated);
  };

  const sessionStats = useMemo(() => {
    let correct = 0;
    let wrong = 0;
    let skipped = 0;
    for (const item of sessionItems) {
      const choice = selectedChoices[item.id];
      const graded = gradedIds.has(item.id);
      if (!graded && !choice) skipped++;
      else if (choice && isChoiceMatchingAnswer(choice, item.rawAnswer)) correct++;
      else wrong++;
    }
    const answered = correct + wrong;
    return { total: sessionItems.length, correct, wrong, skipped, answered, accuracyPct: answered > 0 ? Math.round((correct / answered) * 100) : 0 };
  }, [sessionItems, selectedChoices, gradedIds]);

  const filteredEligibleDocs = useMemo(() => {
    const q = sectionQuery.trim().toLowerCase();
    return quizEligibleDocs
      .map((doc) => {
        const allSecs = (doc.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0);
        if (!q) return { doc, secs: allSecs };
        const docMatch = cleanQuizTitle(doc.title).toLowerCase().includes(q);
        const secs = docMatch
          ? allSecs
          : allSecs.filter((s, idx) => cleanSectionName(s.title).toLowerCase().includes(q) || s.title.toLowerCase().includes(q) || `${idx + 1}`.includes(q));
        return secs.length > 0 ? { doc, secs } : null;
      })
      .filter((x): x is { doc: DocumentRecord; secs: NonNullable<DocumentRecord['parsedMap']>['sections'] } => Boolean(x));
  }, [quizEligibleDocs, sectionQuery]);

  if (quizEligibleDocs.length === 0) {
    return (
      <main className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-[calc(6rem+env(safe-area-inset-bottom,0px))] px-4">
        <div className="max-w-lg mx-auto mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-2">
          <h1 className="font-display text-base font-semibold text-[var(--text-primary)]">Quiz Mode Ready When You Are</h1>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Import a Question Bank PDF with answer keys (or load the Sample PDF from Library) to build randomized quizzes, review due items, and track Qbank mastery.
          </p>
        </div>
      </main>
    );
  }

  // ==================== SETUP SCREEN ====================
  if (screen === 'setup') {
    const goalPct = Math.min(100, Math.round((todayCount / Math.max(1, dailyGoal)) * 100));
    const savedAnswered = savedSession ? Object.keys(savedSession.selectedChoices ?? {}).length : 0;
    return (
      <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)] relative">
        <main className="flex-1 overflow-y-auto pt-[calc(0.875rem+env(safe-area-inset-top,0px))] pb-[calc(9.5rem+env(safe-area-inset-bottom,0px))] px-3.5 sm:px-5">
          <div className="max-w-3xl mx-auto space-y-3.5">
            {/* Resume Banner */}
            {savedSession && (
              <section className="border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--accent)]">Paused Quiz Found</div>
                  <div className="text-[11px] font-mono-tabular text-[var(--text-secondary)] truncate">
                    {savedAnswered}/{savedSession.itemRefs.length} answered
                    {savedSession.examTotalSec > 0 ? ` · ${formatTimer(savedSession.examTimeLeftSec)} left` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleDiscardSavedSession}
                    className="h-8 px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    onClick={handleResumeSavedSession}
                    className="h-8 px-3 bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Resume</span>
                  </button>
                </div>
              </section>
            )}

            {/* Global Mastery + Daily Goal / Streak */}
            <section className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 sm:p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="font-display text-base font-semibold text-[var(--text-primary)] tracking-tight">
                    Quiz &amp; Qbank Mastery
                  </h1>
                  <div className="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 mt-1 text-[11px] font-mono-tabular text-[var(--text-secondary)]">
                    <span>
                      <strong className="text-[var(--text-primary)]">{todayCount}</strong>/{dailyGoal} today
                    </span>
                    <span className="inline-flex items-center gap-1 text-[var(--accent)] font-semibold">
                      <Flame className="w-3 h-3" />
                      {streak}d streak
                    </span>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono-tabular text-lg font-bold text-[var(--accent)] leading-none">
                    {globalStats.masteryPct}%
                  </div>
                  <div className="text-[10px] font-mono-tabular uppercase tracking-wider text-[var(--text-muted)] mt-0.5">
                    Mastered
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <MasteryBar mastered={globalStats.mastered} learning={globalStats.learning} weak={globalStats.weak} total={globalStats.total} heightClass="h-2" />
                <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[var(--text-muted)]">
                  <span>Daily goal progress: {goalPct}%</span>
                  {globalStats.totalAttempts > 0 && <span>{globalStats.accuracyPct}% overall acc</span>}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 font-mono-tabular text-[11px]">
                <div><span className="inline-block w-2 h-2 bg-[var(--success)] mr-1" /><strong className="text-[var(--text-primary)]">{globalStats.mastered}</strong><span className="block text-[10px] text-[var(--text-muted)]">Mastered</span></div>
                <div><span className="inline-block w-2 h-2 bg-[var(--accent)] mr-1" /><strong className="text-[var(--text-primary)]">{globalStats.learning}</strong><span className="block text-[10px] text-[var(--text-muted)]">Learning</span></div>
                <div><span className="inline-block w-2 h-2 bg-[var(--danger)] mr-1" /><strong className="text-[var(--text-primary)]">{globalStats.weak}</strong><span className="block text-[10px] text-[var(--text-muted)]">Weak</span></div>
                <div><span className="inline-block w-2 h-2 bg-[var(--border-strong)]/40 mr-1" /><strong className="text-[var(--text-primary)]">{globalStats.unseen}</strong><span className="block text-[10px] text-[var(--text-muted)]">Unseen</span></div>
              </div>

              {/* 1-tap Quick Launch Row */}
              {(globalStats.due > 0 || globalStats.weak > 0) && (
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={globalStats.due === 0}
                    onClick={() => handleQuickLaunch('due')}
                    className="h-9 px-2.5 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>Due Today ({globalStats.due})</span>
                  </button>
                  <button
                    type="button"
                    disabled={globalStats.weak === 0}
                    onClick={() => handleQuickLaunch('weak')}
                    className="h-9 px-2.5 border border-[var(--danger)]/60 bg-[var(--danger-soft)] text-[var(--danger)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Review Weak ({globalStats.weak})</span>
                  </button>
                </div>
              )}
            </section>

            {/* PDFs & Sections Multi-Picker with Search */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h2 className="text-xs font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  PDFs &amp; Sections ({selectedSectionKeys.length})
                </h2>
                <div className="flex items-center gap-1.5 text-xs">
                  <button type="button" onClick={selectAllScope} className="h-7 px-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">All</button>
                  <button type="button" onClick={clearAllScope} className="h-7 px-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">Clear</button>
                </div>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={sectionQuery}
                  onChange={(e) => setSectionQuery(e.target.value)}
                  placeholder="Search PDFs or chapters..."
                  aria-label="Search quiz PDFs or chapters"
                  className="w-full h-9 pl-8 pr-8 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                />
                {sectionQuery && (
                  <button
                    type="button"
                    onClick={() => setSectionQuery('')}
                    aria-label="Clear search"
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-[var(--text-muted)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                {filteredEligibleDocs.length === 0 ? (
                  <div className="p-4 text-xs text-[var(--text-muted)] text-center">No chapters match “{sectionQuery}”.</div>
                ) : (
                  filteredEligibleDocs.map(({ doc, secs }) => {
                    const allDocSecs = (doc.parsedMap?.sections ?? []).filter((s) => getQuizReadyQuestions(s).length > 0);
                    const selectedInDoc = allDocSecs.filter((s) => selectedSectionKeys.includes(sectionSelectionKey(doc.hash, s.id))).length;
                    const allChecked = selectedInDoc === allDocSecs.length && allDocSecs.length > 0;
                    const someChecked = selectedInDoc > 0 && selectedInDoc < allDocSecs.length;
                    const isExpanded = expandedDocHashes.has(doc.hash) || sectionQuery.trim().length > 0;
                    const docStats = computeDocumentMastery(doc);
                    const isConfirmingReset = confirmResetHash === doc.hash;

                    return (
                      <div key={doc.hash}>
                        <div className="flex items-stretch">
                          <button
                            type="button"
                            onClick={() => toggleDocSelection(doc)}
                            aria-pressed={allChecked || someChecked}
                            className="w-11 shrink-0 flex items-center justify-center cursor-pointer hover:bg-[var(--bg-surface-hover)]"
                          >
                            <span className={`w-4 h-4 border flex items-center justify-center ${allChecked ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]' : someChecked ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]'}`}>
                              {allChecked ? <Check className="w-3 h-3" strokeWidth={2.5} /> : someChecked ? <Minus className="w-3 h-3" strokeWidth={2.5} /> : null}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setExpandedDocHashes((prev) => { const next = new Set(prev); next.has(doc.hash) ? next.delete(doc.hash) : next.add(doc.hash); return next; })}
                            className="flex-1 min-w-0 py-2.5 pr-3 text-left flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--bg-surface-hover)]/60"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="text-xs sm:text-[13px] font-semibold text-[var(--text-primary)] truncate">{cleanQuizTitle(doc.title)}</div>
                              <div className="flex items-center gap-2 text-[10.5px] font-mono-tabular text-[var(--text-muted)]">
                                <span>{selectedInDoc}/{allDocSecs.length} secs · {docStats.total} Qs</span>
                                <span className="text-[var(--success)] font-semibold">{docStats.masteryPct}%</span>
                                {docStats.due > 0 && <span className="text-[var(--accent)]">{docStats.due} due</span>}
                              </div>
                              <MasteryBar mastered={docStats.mastered} learning={docStats.learning} weak={docStats.weak} total={docStats.total} heightClass="h-1" />
                            </div>
                            <ChevronDown className={`w-4 h-4 shrink-0 text-[var(--text-muted)] transition-transform ${isExpanded ? 'rotate-180 text-[var(--accent)]' : ''}`} />
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="border-t border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]/50">
                            {secs.map((sec) => {
                              const secKey = sectionSelectionKey(doc.hash, sec.id);
                              const checked = selectedSectionKeys.includes(secKey);
                              const secStats = computeSectionMastery(doc, sec);
                              return (
                                <button
                                  key={secKey}
                                  type="button"
                                  onClick={() => toggleSectionSelection(doc, sec.id)}
                                  className={`w-full pl-5 pr-3 py-2 flex items-center gap-2.5 text-left cursor-pointer ${checked ? 'bg-[var(--accent-soft)]/55' : 'hover:bg-[var(--bg-surface-hover)]/50'}`}
                                >
                                  <span className={`w-3.5 h-3.5 shrink-0 border flex items-center justify-center ${checked ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]' : 'border-[var(--border-strong)]/80 bg-[var(--bg-surface)]'}`}>
                                    {checked && <Check className="w-2.5 h-2.5" strokeWidth={2.75} />}
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs text-[var(--text-primary)] truncate">
                                      <span className="font-mono-tabular text-[var(--text-muted)] mr-1.5">{sec.index + 1}.</span>
                                      {cleanSectionName(sec.title)}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-2 text-[10px] font-mono-tabular text-[var(--text-muted)]">
                                      <span>{secStats.total} Qs</span>
                                      <span>{secStats.mastered} mast.</span>
                                      {secStats.due > 0 && <span className="text-[var(--accent)]">{secStats.due} due</span>}
                                    </div>
                                  </div>
                                  <span className="text-[10.5px] font-mono-tabular font-semibold text-[var(--text-secondary)] shrink-0">{secStats.masteryPct}%</span>
                                </button>
                              );
                            })}
                            {docStats.attempted > 0 && (
                              <div className="px-4 py-2 flex items-center justify-between gap-2 text-[11px]">
                                {isConfirmingReset ? (
                                  <>
                                    <span className="text-[var(--danger)] font-medium">Reset mastery stats for this PDF?</span>
                                    <div className="flex items-center gap-1.5">
                                      <button type="button" onClick={() => setConfirmResetHash(null)} className="h-7 px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] cursor-pointer">Cancel</button>
                                      <button type="button" onClick={() => handleResetDocMastery(doc.hash)} className="h-7 px-2.5 bg-[var(--danger)] text-[var(--danger-fg)] font-semibold cursor-pointer">Reset</button>
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    <span className="font-mono-tabular text-[var(--text-muted)]">{docStats.totalAttempts} attempts · {docStats.accuracyPct}% acc</span>
                                    <button type="button" onClick={() => setConfirmResetHash(doc.hash)} className="text-[var(--text-muted)] hover:text-[var(--danger)] inline-flex items-center gap-1 cursor-pointer">
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Reset stats</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Weakest Chapters Ranking (across all PDFs) */}
            {weakestChapters.length > 0 && (
              <section className="border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <div className="px-3.5 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    <TrendingDown className="w-3.5 h-3.5 text-[var(--danger)]" />
                    <span>Weakest Chapters</span>
                  </div>
                  <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
                    Ranked by accuracy
                  </span>
                </div>
                <div className="divide-y divide-[var(--border-subtle)]/70">
                  {weakestChapters.map((ch) => (
                    <div key={`${ch.docHash}::${ch.sectionId}`} className="px-3.5 py-2 flex items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {ch.sectionTitle}
                        </div>
                        <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] flex items-center gap-2 mt-0.5 truncate">
                          <span className="truncate">{ch.docTitle}</span>
                          <span className={ch.accuracyPct < 50 ? 'text-[var(--danger)] font-semibold' : 'text-[var(--accent)] font-semibold'}>
                            {ch.accuracyPct}% acc
                          </span>
                          {ch.weak > 0 && <span className="text-[var(--danger)]">{ch.weak} weak</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDrillChapter(ch.docHash, ch.sectionId)}
                        className="h-7 px-2.5 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold shrink-0 cursor-pointer"
                      >
                        Drill
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Fine-Tuned Quiz Options */}
            <section className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-3.5">
              <div className="space-y-1.5">
                <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">Question Pool</div>
                <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                  {FILTER_OPTIONS.map((opt) => {
                    const active = filter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFilter(opt.id)}
                        className={`px-2 py-2 border text-left cursor-pointer ${active ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'}`}
                      >
                        <div className="text-[10.5px] font-semibold leading-tight truncate">{opt.label}</div>
                        <div className={`text-[10px] font-mono-tabular mt-0.5 ${active ? 'text-[var(--accent-fg)]/85' : 'text-[var(--text-muted)]'}`}>{filterCounts[opt.id]}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">Order</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {ORDER_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setOrder(opt.id)}
                        className={`h-9 px-2 border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${order === opt.id ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'}`}
                      >
                        {opt.id === 'random' && <Shuffle className="w-3 h-3" />}
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">Length</div>
                  <div className="grid grid-cols-5 gap-1">
                    {QUIZ_LIMIT_OPTIONS.map((n) => (
                      <button
                        key={String(n)}
                        type="button"
                        onClick={() => setLimit(n)}
                        className={`h-9 border text-[11px] font-mono-tabular font-semibold cursor-pointer ${limit === n ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'}`}
                      >
                        {n === 'all' ? 'All' : n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">Answer Reveal</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button type="button" onClick={() => setInstantFeedback(true)} className={`p-2.5 border text-left cursor-pointer ${instantFeedback ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'}`}>
                    <div className={`text-xs font-semibold ${instantFeedback ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'}`}>Instant Reveal</div>
                    <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">Grade on tap + inline explain</div>
                  </button>
                  <button type="button" onClick={() => setInstantFeedback(false)} className={`p-2.5 border text-left cursor-pointer ${!instantFeedback ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'}`}>
                    <div className={`text-xs font-semibold ${!instantFeedback ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'}`}>Exam Mode</div>
                    <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">Timer + negative marking</div>
                  </button>
                </div>
              </div>

              {!instantFeedback && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                      <Clock className="w-3 h-3" />
                      <span>Exam Countdown Timer</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {TIMER_OPTIONS.map((t) => (
                        <button
                          key={t.secPerQ}
                          type="button"
                          onClick={() => setExamSecPerQ(t.secPerQ)}
                          className={`h-8 border text-[11px] font-mono-tabular font-semibold cursor-pointer ${examSecPerQ === t.secPerQ ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'}`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Negative Marking
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SCORING_OPTIONS.map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => setScoringPreset(sc.id)}
                          className={`h-8 border text-[10.5px] font-mono-tabular font-semibold cursor-pointer ${scoringPreset === sc.id ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'}`}
                        >
                          {sc.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        </main>

        {/* Sticky Launch Bar */}
        <div className="fixed bottom-[calc(2.5rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(3.125rem+env(safe-area-inset-bottom,0px))] left-0 right-0 z-30 px-0 sm:px-4 pointer-events-none">
          <div className="pointer-events-auto mx-auto max-w-3xl border-t sm:border border-[var(--border-subtle)] bg-[var(--bg-surface)]/98 backdrop-blur-md px-3.5 py-2 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--text-primary)] font-mono-tabular">{launchCount} {launchCount === 1 ? 'Question' : 'Questions'} Ready</div>
              <div className="text-[10.5px] text-[var(--text-muted)] font-mono-tabular truncate">
                {scopeMasteryStats.masteryPct}% mastered · {!instantFeedback && examSecPerQ > 0 ? `${formatTimer(launchCount * examSecPerQ)} timer` : order}
              </div>
            </div>
            <button
              type="button"
              disabled={launchCount === 0}
              onClick={handleStartQuiz}
              className="h-10 px-4 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Start Quiz</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== SUMMARY SCREEN ====================
  if (screen === 'summary') {
    const updatedScopeStats = (() => {
      const items: Array<{ record?: QuestionMasteryRecord | null }> = [];
      for (const sItem of sessionItems) {
        const doc = documents.find((d) => d.hash === sItem.docHash);
        items.push({ record: doc?.quizProgress?.[sItem.questionKey] });
      }
      return computeMasteryStatsFromItems(items);
    })();
    const missedItems = sessionItems.filter((item) => {
      const choice = selectedChoices[item.id];
      return !choice || !isChoiceMatchingAnswer(choice, item.rawAnswer);
    });
    const reviewItems = summaryFilter === 'missed' ? missedItems : sessionItems;
    const scoreInfo = computeScoringBreakdown(
      sessionStats.correct,
      sessionStats.wrong,
      sessionStats.total,
      sessionScoringPreset
    );

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)]">
        <main className="flex-1 overflow-y-auto pt-[calc(0.875rem+env(safe-area-inset-top,0px))] pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] px-3.5 sm:px-5">
          <div className="max-w-2xl mx-auto space-y-4">
            <section className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-[10.5px] font-mono-tabular uppercase tracking-wider text-[var(--text-muted)]">
                    Session Complete{scoreInfo.preset !== 'none' ? ` · ${scoreInfo.label}` : ''}
                  </div>
                  <h1 className="font-display text-xl font-bold text-[var(--text-primary)] font-mono-tabular mt-0.5">
                    {scoreInfo.preset !== 'none'
                      ? `${scoreInfo.score} / ${scoreInfo.maxScore} Marks`
                      : `${sessionStats.correct} / ${sessionStats.total} Correct`}
                  </h1>
                  {scoreInfo.preset !== 'none' && (
                    <div className="text-[11px] font-mono-tabular text-[var(--text-secondary)] mt-0.5">
                      <span className="text-[var(--success)]">+{scoreInfo.gained}</span>
                      {' · '}
                      <span className="text-[var(--danger)]">−{scoreInfo.deducted}</span>
                      {' · '}
                      {sessionStats.correct}/{sessionStats.total} right
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-2xl font-mono-tabular font-bold text-[var(--accent)] leading-none">{sessionStats.accuracyPct}%</div>
                  <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] mt-0.5">Accuracy</div>
                </div>
              </div>
              <MasteryBar mastered={updatedScopeStats.mastered} learning={updatedScopeStats.learning} weak={updatedScopeStats.weak} total={updatedScopeStats.total} heightClass="h-2" />
              <div className="grid grid-cols-3 gap-2 font-mono-tabular text-xs">
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"><div className="text-[10px] text-[var(--text-muted)]">Correct</div><div className="font-bold text-[var(--success)]">{sessionStats.correct}</div></div>
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"><div className="text-[10px] text-[var(--text-muted)]">Incorrect</div><div className="font-bold text-[var(--danger)]">{sessionStats.wrong}</div></div>
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"><div className="text-[10px] text-[var(--text-muted)]">Skipped</div><div className="font-bold text-[var(--text-secondary)]">{sessionStats.skipped}</div></div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {missedItems.length > 0 && (
                  <button type="button" onClick={() => launchSession(missedItems, true)} className="h-9 px-3.5 bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retry Missed ({missedItems.length})</span>
                  </button>
                )}
                <button type="button" onClick={handleStartQuiz} className="h-9 px-3.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>New Random Set</span>
                </button>
                <button type="button" onClick={() => setScreen('setup')} className="h-9 px-3.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] text-xs font-medium cursor-pointer">
                  Edit Filters
                </button>
              </div>
            </section>

            <section className="border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <div className="px-3.5 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[var(--text-primary)]">Review Questions</h2>
                <div className="flex items-center gap-1 text-[11px] font-mono-tabular">
                  <button type="button" onClick={() => setSummaryFilter('missed')} className={`h-7 px-2 border cursor-pointer ${summaryFilter === 'missed' ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'}`}>Missed ({missedItems.length})</button>
                  <button type="button" onClick={() => setSummaryFilter('all')} className={`h-7 px-2 border cursor-pointer ${summaryFilter === 'all' ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'}`}>All ({sessionItems.length})</button>
                </div>
              </div>
              {reviewItems.length === 0 ? (
                <div className="p-5 text-center text-xs text-[var(--text-secondary)]">Perfect round — zero missed questions.</div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]/70">
                  {reviewItems.map((item) => {
                    const choice = selectedChoices[item.id];
                    const isRight = Boolean(choice && isChoiceMatchingAnswer(choice, item.rawAnswer));
                    return (
                      <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs">
                            <span className={`font-mono-tabular font-bold ${isRight ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{isRight ? '✓' : choice ? '✗' : '–'} Q{item.question.qNo}</span>
                            <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">{item.docTitle} · Ch.{item.sectionIndex + 1} · p.{item.question.page}</span>
                          </div>
                          <div className="text-[11px] font-mono-tabular mt-0.5 text-[var(--text-secondary)]">
                            {choice ? `Picked: ${choice}` : 'Skipped'} · Correct: <strong className="text-[var(--success)]">{item.answerLetter}</strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenQuestionInPdf(item.docHash, item.question.page, item.sectionId, item.question.qNo)}
                          className="h-8 px-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-mono-tabular text-[var(--text-secondary)] hover:text-[var(--accent)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <FileText className="w-3 h-3" />
                          <span>PDF</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    );
  }

  // ==================== ACTIVE QUIZ RUNNER ====================
  if (!activeItem) return null;
  const docRec = documents.find((d) => d.hash === activeItem.docHash);
  const liveRecord = docRec?.quizProgress?.[activeItem.questionKey];
  const liveStatus = getMasteryStatus(liveRecord);
  const isBookmarked = Boolean(docRec?.bookmarkedQuestions?.includes(activeItem.questionKey));
  const pickedChoice = selectedChoices[activeItem.id] ?? null;
  const eliminatedSet = new Set(eliminatedByItem[activeItem.id] ?? []);
  const isGraded = gradedIds.has(activeItem.id);
  const isForcedRaw = forceRawIds.has(activeItem.id);
  const hasMedia = Boolean(activeBlock && activeBlock.mediaSlices.length > 0);
  const hasParsedOptions = Boolean(activeBlock && activeBlock.options.length > 0);
  const autoShowRaw = Boolean(activeBlock && !hasParsedOptions && activeBlock.rawSlices.length > 0);
  const showRawSlices = isForcedRaw || autoShowRaw;
  const displaySlices = showRawSlices ? activeBlock?.rawSlices ?? [] : hasMedia ? activeBlock?.mediaSlices ?? [] : [];
  const fallbackLabels = activeItem.answerLetter === 'E' ? [...FALLBACK_LABELS, 'E'] : FALLBACK_LABELS;
  const isPickCorrect = Boolean(pickedChoice && isChoiceMatchingAnswer(pickedChoice, activeItem.rawAnswer));
  const pageLabel =
    activeBlock && activeBlock.spannedPages.length > 1
      ? `pp.${activeBlock.spannedPages[0]}–${activeBlock.spannedPages[activeBlock.spannedPages.length - 1]}`
      : `p.${activeItem.question.page}`;
  const progressPct = ((currentIndex + 1) / Math.max(1, sessionItems.length)) * 100;

  const explanationSlice: ReflowPdfSlice | null = activeItem.question.linkedExplanationPage
    ? (() => {
        const y0 = Math.max(0, (activeItem.question.linkedExplanationYNorm ?? 0.05) - 0.02);
        const y1 = expandFullExplanation ? 0.96 : Math.min(0.96, y0 + 0.45);
        return {
          page: activeItem.question.linkedExplanationPage,
          x0Norm: 0.03,
          y0Norm: y0,
          x1Norm: 0.97,
          y1Norm: Math.max(y0 + 0.12, y1),
          kind: 'question',
        };
      })()
    : null;

  const goPrev = () => setCurrentIndex((i) => Math.max(0, i - 1));
  const goNext = () => setCurrentIndex((i) => Math.min(sessionItems.length - 1, i + 1));

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)]">
      {/* Compact Top Bar */}
      <header className="shrink-0 pt-[env(safe-area-inset-top,0px)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="max-w-2xl mx-auto h-11 px-3 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <span className="font-mono-tabular text-xs font-bold text-[var(--text-primary)] shrink-0">
              {currentIndex + 1}/{sessionItems.length}
            </span>
            <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">
              {activeItem.docTitle} · Ch.{activeItem.sectionIndex + 1}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0 font-mono-tabular text-[11px]">
            {!sessionInstantFeedback && examTotalSec > 0 && (
              <span className={`px-1.5 py-0.5 border font-semibold inline-flex items-center gap-1 ${examTimeLeftSec <= 60 ? 'border-[var(--danger)] text-[var(--danger)] bg-[var(--danger-soft)]' : 'border-[var(--border-subtle)] text-[var(--text-primary)] bg-[var(--bg-canvas)]'}`}>
                <Clock className="w-3 h-3" />
                {formatTimer(examTimeLeftSec)}
              </span>
            )}
            {sessionInstantFeedback && (
              <>
                <span className="px-1 text-[var(--success)] font-semibold">✓{sessionStats.correct}</span>
                <span className="px-1 text-[var(--danger)] font-semibold">✗{sessionStats.wrong}</span>
              </>
            )}
            <button type="button" onClick={() => handleToggleBookmark(activeItem)} aria-label="Bookmark" className={`w-7 h-7 flex items-center justify-center cursor-pointer ${isBookmarked ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`}>
              <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
            </button>
            <button type="button" onClick={handlePauseQuiz} title="Pause & save progress" aria-label="Pause quiz" className="w-7 h-7 flex items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] cursor-pointer">
              <Pause className="w-3 h-3" />
            </button>
            <button type="button" onClick={handleFinishSession} className="h-7 px-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer">
              End
            </button>
          </div>
        </div>
        <div className="w-full h-[2px] bg-[var(--border-subtle)]/50">
          <div className="h-full bg-[var(--accent)] transition-all duration-150" style={{ width: `${progressPct}%` }} />
        </div>
      </header>

      {/* Scrollable Question Body with Swipe Prev/Next */}
      <div
        ref={quizScrollRef}
        onTouchStart={(e) => {
          const t = e.touches[0];
          swipeStartRef.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          const start = swipeStartRef.current;
          swipeStartRef.current = null;
          if (!start) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.45) {
            if (dx < 0 && currentIndex < sessionItems.length - 1) goNext();
            else if (dx > 0 && currentIndex > 0) goPrev();
          }
        }}
        className="flex-1 min-h-0 overflow-y-auto px-4 pt-3.5 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]"
      >
        <div className="max-w-2xl mx-auto space-y-3.5">
          {/* Metadata & controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono-tabular text-xs font-bold text-[var(--accent)]">Q{activeItem.question.qNo}</span>
              <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">{pageLabel}</span>
              <span className={`px-1.5 py-0.5 text-[10px] font-mono-tabular font-semibold border ${statusBadgeClass(liveStatus)}`}>{statusLabel(liveStatus)}</span>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button type="button" onClick={() => onUpdateSettings({ readerFontSize: Math.max(13, fontSize - 1) })} disabled={fontSize <= 13} className="w-7 h-7 flex items-center justify-center text-[var(--text-muted)] disabled:opacity-30 cursor-pointer"><span className="text-[11px] font-semibold">A−</span></button>
              <button type="button" onClick={() => onUpdateSettings({ readerFontSize: Math.min(22, fontSize + 1) })} disabled={fontSize >= 22} className="w-7 h-7 flex items-center justify-center text-[var(--text-muted)] disabled:opacity-30 cursor-pointer"><span className="text-xs font-semibold">A+</span></button>
              {isDarkTheme && (
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ dimMediaInDarkMode: !settings.dimMediaInDarkMode })}
                  title="Toggle dark-mode diagram inversion"
                  aria-label="Toggle dark-mode diagram inversion"
                  className={`w-7 h-7 flex items-center justify-center cursor-pointer ${settings.dimMediaInDarkMode ? 'text-[var(--accent)] bg-[var(--accent-soft)]' : 'text-[var(--text-muted)]'}`}
                >
                  <Contrast className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setForceRawIds((prev) => { const next = new Set(prev); next.has(activeItem.id) ? next.delete(activeItem.id) : next.add(activeItem.id); return next; })}
                title="Toggle original PDF crop"
                className={`w-8 h-8 flex items-center justify-center cursor-pointer ${isForcedRaw ? 'text-[var(--accent)] bg-[var(--accent-soft)]' : 'text-[var(--text-secondary)]'}`}
              >
                <Table2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {loadError ? (
            <div className="border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-xs text-[var(--danger)]">{loadError}</div>
          ) : isLoadingQuestion && !activeBlock ? (
            <p className="text-xs font-mono-tabular text-[var(--text-muted)] py-6">Loading question...</p>
          ) : (
            <>
              {activeBlock?.stem && !isForcedRaw && (
                <p className="text-[var(--text-primary)] font-medium leading-[1.58] tracking-[-0.005em]" style={{ fontSize: `${fontSize}px` }}>
                  {activeBlock.stem}
                </p>
              )}

              {!showRawSlices && activeBlock && activeBlock.extraLines.length > 0 && (
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <tbody className="divide-y divide-[var(--border-subtle)]/70">
                      {activeBlock.extraLines.map((row, rIdx) => {
                        const cells = row.split(/\s*\|\s*/).map((c) => c.trim()).filter(Boolean);
                        return (
                          <tr key={`${activeItem.id}-r-${rIdx}`}>
                            {cells.map((cell, cIdx) => (
                              <td key={`${activeItem.id}-c-${rIdx}-${cIdx}`} className="px-2.5 py-1.5 text-[var(--text-primary)] align-top border-r last:border-r-0 border-[var(--border-subtle)]/50" style={{ fontSize: `${Math.max(12.5, fontSize - 2)}px` }}>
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

              {activePdfDoc && displaySlices.length > 0 && (
                <div className="space-y-1.5">
                  {displaySlices.map((slice, idx) => (
                    <QuestionVisualSnippet
                      key={`${activeItem.id}-s-${slice.page}-${idx}-${slice.y0Norm.toFixed(3)}`}
                      pdfDoc={activePdfDoc}
                      slice={slice}
                      invertInDarkMode={invertMedia}
                      onZoom={setLightboxSlice}
                    />
                  ))}
                </div>
              )}

              {/* Interactive Options with Distractor Strikethrough (× button or long-press) */}
              {hasParsedOptions && !isForcedRaw ? (
                <div className="space-y-2 pt-1" role="radiogroup" aria-label="Answer choices">
                  {activeBlock!.options.map((opt) => {
                    const isPicked = pickedChoice === opt.label;
                    const isEliminated = eliminatedSet.has(opt.label);
                    const isCorrectOpt = isChoiceMatchingAnswer(opt.label, activeItem.rawAnswer);
                    const revealNow = isGraded && sessionInstantFeedback;

                    let cardCls = 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]';
                    let badgeCls = 'text-[var(--accent)] border-[var(--border-subtle)] bg-[var(--bg-canvas)]';

                    if (revealNow) {
                      if (isCorrectOpt) {
                        cardCls = 'border-[var(--success)] bg-[var(--success)]/12 text-[var(--text-primary)] font-semibold';
                        badgeCls = 'border-[var(--success)] bg-[var(--success)] text-[var(--accent-fg)]';
                      } else if (isPicked && !isCorrectOpt) {
                        cardCls = 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--text-primary)]';
                        badgeCls = 'border-[var(--danger)] bg-[var(--danger)] text-[var(--danger-fg)]';
                      } else {
                        cardCls = 'border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)] text-[var(--text-muted)] opacity-70';
                        badgeCls = 'border-[var(--border-subtle)]/60 text-[var(--text-muted)]';
                      }
                    } else if (isPicked) {
                      cardCls = 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold';
                      badgeCls = 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]';
                    } else if (isEliminated) {
                      cardCls = 'border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)] text-[var(--text-muted)] opacity-55';
                    } else {
                      cardCls += ' hover:border-[var(--accent)]';
                    }

                    return (
                      <div key={`${activeItem.id}-opt-${opt.label}`} className="flex items-stretch gap-1">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={isPicked}
                          disabled={revealNow}
                          onPointerDown={() => {
                            if (revealNow) return;
                            longPressTriggeredRef.current = false;
                            longPressTimerRef.current = window.setTimeout(() => {
                              longPressTriggeredRef.current = true;
                              toggleEliminateOption(activeItem.id, opt.label);
                            }, 420);
                          }}
                          onPointerUp={() => {
                            if (longPressTimerRef.current !== null) {
                              window.clearTimeout(longPressTimerRef.current);
                              longPressTimerRef.current = null;
                            }
                          }}
                          onPointerCancel={() => {
                            if (longPressTimerRef.current !== null) {
                              window.clearTimeout(longPressTimerRef.current);
                              longPressTimerRef.current = null;
                            }
                          }}
                          onClick={() => handlePickChoice(activeItem, opt.label)}
                          className={`flex-1 min-w-0 px-3 py-2.5 border text-left flex items-start gap-2.5 leading-[1.46] transition-colors cursor-pointer disabled:cursor-default ${cardCls}`}
                          style={{ fontSize: `${Math.max(13.5, fontSize - 1)}px` }}
                        >
                          <span className={`w-6 h-6 shrink-0 mt-0.5 border font-mono-tabular text-xs font-bold flex items-center justify-center ${badgeCls}`}>
                            {revealNow && isCorrectOpt ? <Check className="w-3.5 h-3.5" strokeWidth={2.5} /> : revealNow && isPicked && !isCorrectOpt ? <X className="w-3.5 h-3.5" strokeWidth={2.5} /> : opt.label}
                          </span>
                          <span className={`flex-1 min-w-0 pt-0.5 ${isEliminated && !revealNow && !isPicked ? 'line-through' : ''}`}>
                            {opt.text}
                          </span>
                        </button>
                        {!revealNow && (
                          <button
                            type="button"
                            onClick={() => toggleEliminateOption(activeItem.id, opt.label)}
                            aria-label={isEliminated ? `Undo strike on ${opt.label}` : `Cross out option ${opt.label}`}
                            title={isEliminated ? 'Restore option' : 'Cross out distractor (or long-press)'}
                            className={`w-8 shrink-0 border flex items-center justify-center cursor-pointer transition-colors ${isEliminated ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
                          >
                            <Strikethrough className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] font-mono-tabular text-[var(--text-muted)]">Select your answer:</div>
                  <div className={`grid gap-2 ${fallbackLabels.length === 5 ? 'grid-cols-5' : 'grid-cols-4'}`}>
                    {fallbackLabels.map((lbl) => {
                      const isPicked = pickedChoice === lbl;
                      const isCorrectOpt = isChoiceMatchingAnswer(lbl, activeItem.rawAnswer);
                      const revealNow = isGraded && sessionInstantFeedback;
                      let cls = 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)]';
                      if (revealNow) {
                        cls = isCorrectOpt ? 'border-[var(--success)] bg-[var(--success)] text-[var(--accent-fg)]' : isPicked ? 'border-[var(--danger)] bg-[var(--danger)] text-[var(--danger-fg)]' : 'border-[var(--border-subtle)]/50 bg-[var(--bg-canvas)] text-[var(--text-muted)] opacity-60';
                      } else if (isPicked) {
                        cls = 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]';
                      }
                      return (
                        <button key={lbl} type="button" disabled={revealNow} onClick={() => handlePickChoice(activeItem, lbl)} className={`h-11 border font-mono-tabular text-sm font-bold flex items-center justify-center cursor-pointer disabled:cursor-default ${cls}`}>
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Feedback Banner + Inline Explanation Toggle */}
              {isGraded && sessionInstantFeedback && (
                <div className="space-y-2">
                  <div className={`border px-3 py-2.5 flex items-center justify-between gap-2 text-xs ${isPickCorrect ? 'border-[var(--success)]/70 bg-[var(--success)]/10 text-[var(--success)]' : 'border-[var(--danger)]/70 bg-[var(--danger-soft)] text-[var(--danger)]'}`}>
                    <div className="min-w-0 font-medium">
                      {isPickCorrect ? (
                        <span>Correct! <span className="font-mono-tabular opacity-85">· Streak {liveRecord?.streak ?? 1}{(liveRecord?.streak ?? 1) >= 2 ? ' (Mastered)' : ' (1 more)'}</span></span>
                      ) : (
                        <span>{pickedChoice ? 'Not quite.' : 'Revealed.'} <strong className="font-mono-tabular">Correct: {activeItem.answerLetter}</strong></span>
                      )}
                    </div>
                    {activeItem.question.linkedExplanationPage ? (
                      <button
                        type="button"
                        onClick={() => setShowInlineExplanation((v) => !v)}
                        className="h-7 px-2.5 border border-current/40 bg-[var(--bg-canvas)]/75 text-[11px] font-semibold shrink-0 cursor-pointer"
                      >
                        {showInlineExplanation ? 'Hide Explain' : `Explain (p.${activeItem.question.linkedExplanationPage})`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenQuestionInPdf(activeItem.docHash, activeItem.question.page, activeItem.sectionId, activeItem.question.qNo)}
                        className="h-7 px-2.5 border border-current/40 bg-[var(--bg-canvas)]/75 text-[11px] font-semibold shrink-0 cursor-pointer"
                      >
                        Open PDF
                      </button>
                    )}
                  </div>

                  {/* Inline Explanation Crop (stays inside Quiz Mode!) */}
                  {showInlineExplanation && explanationSlice && activePdfDoc && (
                    <div className="border border-[var(--accent)]/60 bg-[var(--bg-surface)] p-2 space-y-2">
                      <div className="flex items-center justify-between gap-2 px-1">
                        <span className="text-[11px] font-mono-tabular font-semibold text-[var(--accent)]">
                          Explanation · p.{activeItem.question.linkedExplanationPage}
                        </span>
                        <div className="flex items-center gap-1.5 text-[11px] font-mono-tabular">
                          <button type="button" onClick={() => setExpandFullExplanation((v) => !v)} className="px-2 py-0.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] cursor-pointer">
                            {expandFullExplanation ? 'Compact' : 'More'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenQuestionInPdf(activeItem.docHash, activeItem.question.linkedExplanationPage!, activeItem.sectionId, activeItem.question.qNo)}
                            className="px-2 py-0.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] cursor-pointer"
                          >
                            Open PDF
                          </button>
                        </div>
                      </div>
                      <QuestionVisualSnippet
                        pdfDoc={activePdfDoc}
                        slice={explanationSlice}
                        invertInDarkMode={invertMedia}
                        onZoom={setLightboxSlice}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Inline Per-Question Note / Mnemonic */}
              {(() => {
                const existingNote = docRec?.questionNotes?.[activeItem.questionKey] ?? '';
                if (!isNoteEditorOpen && !existingNote) {
                  return (
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)] pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setNoteDraft('');
                          setIsNoteEditorOpen(true);
                        }}
                        className="h-8 px-2 text-[var(--text-muted)] hover:text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <StickyNote className="w-3.5 h-3.5" />
                        <span>Add Note</span>
                      </button>
                      {!isGraded && sessionInstantFeedback ? (
                        <button type="button" onClick={() => handleRevealWithoutGuess(activeItem)} className="h-8 px-2.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer">
                          <Eye className="w-3.5 h-3.5" />
                          <span>Show Answer</span>
                        </button>
                      ) : (
                        <span>Swipe ←/→ · tap × to cross out</span>
                      )}
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono-tabular text-[var(--accent)]">
                        <span className="inline-flex items-center gap-1 font-semibold">
                          <StickyNote className="w-3 h-3" />
                          Note / Mnemonic
                        </span>
                        {isNoteEditorOpen ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setIsNoteEditorOpen(false)}
                              className="px-2 py-0.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveActiveNote(activeItem, noteDraft)}
                              className="px-2 py-0.5 bg-[var(--accent)] text-[var(--accent-fg)] font-semibold cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setNoteDraft(existingNote);
                              setIsNoteEditorOpen(true);
                            }}
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                      </div>
                      {isNoteEditorOpen ? (
                        <textarea
                          rows={2}
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="Write a 1-line mnemonic or high-yield takeaway..."
                          className="w-full p-2 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] resize-none"
                        />
                      ) : (
                        <p className="text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-snug">
                          {existingNote}
                        </p>
                      )}
                    </div>
                    {!isGraded && sessionInstantFeedback && (
                      <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)]">
                        <span>Swipe ←/→ · tap × to cross out</span>
                        <button type="button" onClick={() => handleRevealWithoutGuess(activeItem)} className="h-8 px-2.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer">
                          <Eye className="w-3.5 h-3.5" />
                          <span>Show Answer</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </div>
      </div>

      {/* Bottom Quiz Nav Bar */}
      <footer className="fixed bottom-[calc(2.5rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(3.125rem+env(safe-area-inset-bottom,0px))] left-0 right-0 z-30 px-0 sm:px-4 pointer-events-none">
        <div className="pointer-events-auto mx-auto max-w-2xl border-t sm:border border-[var(--border-subtle)] bg-[var(--bg-surface)]/98 backdrop-blur-md px-3 py-2 flex items-center justify-between gap-2">
          <button type="button" disabled={currentIndex === 0} onClick={goPrev} className="h-9 px-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35">
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">{sessionStats.answered}/{sessionItems.length} answered</span>
          {currentIndex < sessionItems.length - 1 ? (
            <button type="button" onClick={goNext} className={`h-9 px-3.5 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${isGraded || pickedChoice ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'}`}>
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button type="button" onClick={handleFinishSession} className="h-9 px-3.5 bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
              <span>{sessionInstantFeedback ? 'View Results' : 'Finish & Grade'}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </footer>

      {lightboxSlice && activePdfDoc && (
        <ImageLightbox
          pdfDoc={activePdfDoc}
          slice={lightboxSlice}
          initialInvert={invertMedia}
          onClose={() => setLightboxSlice(null)}
        />
      )}
    </div>
  );
};
