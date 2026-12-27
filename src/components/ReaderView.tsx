import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerUpLeft,
  Eraser,
  Eye,
  EyeOff,
  GripHorizontal,
  Hand,
  Highlighter,
  KeyRound,
  Pencil,
  PenTool,
  SlidersHorizontal,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { openPdfDocumentFromBuffer, PdfDocumentProxy } from '../lib/pdfjs';
import {
  PARSER_VERSION,
  extractAnswersFromPinnedPage,
  inspectSelectedPdfRegion,
  linkSectionQuestionsAndAnswers,
  parsePdfQuestionBank,
} from '../lib/pdfParser';
import {
  getDocumentAnnotations,
  getFileBuffer,
  recordQuestionAttempt,
  savePageAnnotations,
  saveQuestionNote,
  triggerHapticFeedback,
  updateDocumentMeta,
} from '../lib/storage';
import {
  AnnotationStroke,
  AnnotationTool,
  AnswerKeyEntry,
  AppSettings,
  DocumentRecord,
  ExplanationAnchor,
  ParsedDocumentMap,
  QuestionAnchor,
  SectionCalibrationProfile,
  SelectionRole,
} from '../types';
import { PdfPageCanvas } from './PdfPageCanvas';
import { AnswerKeyPanel } from './AnswerKeyPanel';
import { ReflowReaderPane } from './ReflowReaderPane';
import { SectionPickerSheet } from './SectionPickerSheet';

export interface ReaderJumpTarget {
  page: number;
  sectionId: string;
  qNo: string;
  nonce: number;
}

interface ReaderViewProps {
  docRecord: DocumentRecord;
  settings: AppSettings;
  isActiveTab: boolean;
  pendingJumpTarget?: ReaderJumpTarget | null;
  onJumpTargetConsumed?: () => void;
  onUpdateDocument: (updated: DocumentRecord) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

const PEN_COLORS = ['#1d6fc2', '#d63b2f', '#1c8c3a', '#171717', '#f1f5f9'];
const HIGHLIGHTER_COLORS = ['#ffe066', '#74c0fc', '#ffa8a8'];

function formatSectionDisplayTitle(title: string, idx: number): string {
  const trimmedTitle = title.trim();
  const strippedTitle = trimmedTitle
    .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
    .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
    .trim();
  const displayTitle =
    strippedTitle.length >= 3 && /[A-Za-z]{3}/.test(strippedTitle)
      ? strippedTitle
      : trimmedTitle;
  return `${idx + 1}. ${displayTitle}`;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  docRecord,
  settings,
  isActiveTab,
  pendingJumpTarget,
  onJumpTargetConsumed,
  onUpdateDocument,
  onUpdateSettings,
}) => {
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isReparsing, setIsReparsing] = useState(false);

  // Page natural dimensions (at scale = 1.0)
  const [pageSizes, setPageSizes] = useState<Array<{ width: number; height: number }>>([]);
  const [zoom, setZoom] = useState<number>(docRecord.zoom || 1);
  const [autoFitWidth, setAutoFitWidth] = useState<boolean>(true);
  const [paneInnerWidth, setPaneInnerWidth] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(docRecord.lastScrollPage || 1);

  // Virtualization: set of currently visible pages from IntersectionObserver
  const [visiblePages, setVisiblePages] = useState<Set<number>>(
    () => new Set([docRecord.lastScrollPage || 1])
  );

  // Vertical split pane state (PDF above, Answer Key below — hidden by default)
  const [bottomSplitRatio, setBottomSplitRatio] = useState<number>(0.56);
  const [isRightOpen, setIsRightOpen] = useState<boolean>(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false);
  const reopenAfterSelectRef = useRef<boolean>(false);
  const [isToolbarVisible, setIsToolbarVisible] = useState<boolean>(true);
  const [bottomSheetMode, setBottomSheetMode] = useState<'sections' | 'display' | null>(null);
  const [isSideDockCollapsed, setIsSideDockCollapsed] = useState<boolean>(false);

  // Active section, question highlight & spoiler reveal state
  const [parsedMap, setParsedMap] = useState<ParsedDocumentMap | null>(docRecord.parsedMap);
  const [manualPins, setManualPins] = useState<Record<string, number[]>>(
    docRecord.manualAnswerPages || {}
  );
  const [activeSectionId, setActiveSectionId] = useState<string>(
    docRecord.parsedMap?.sections[0]?.id ?? 'sec-1'
  );
  const [autoFollow, setAutoFollow] = useState<boolean>(settings.autoFollowSection);
  const [activeQNo, setActiveQNo] = useState<string | null>(null);
  const [activeQuestionKey, setActiveQuestionKey] = useState<string | null>(null);
  const [activeExplanationKey, setActiveExplanationKey] = useState<string | null>(null);
  const [flashHighlight, setFlashHighlight] = useState<{
    page: number;
    qNo: string;
    kind?: 'question' | 'explanation';
    nonce: number;
  } | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [inlineRevealedKeys, setInlineRevealedKeys] = useState<Set<string>>(() => new Set());
  const [bookmarkedQuestions, setBookmarkedQuestions] = useState<string[]>(
    docRecord.bookmarkedQuestions ?? []
  );
  const [showBookmarksOnly, setShowBookmarksOnly] = useState<boolean>(false);
  const [bookmarkScope, setBookmarkScope] = useState<'all' | 'section'>('all');
  const [isShuffled, setIsShuffled] = useState<boolean>(false);
  const [shuffledOrderKeys, setShuffledOrderKeys] = useState<string[]>([]);
  const [calibration, setCalibration] = useState<SectionCalibrationProfile>(
    docRecord.calibration ?? { tocRegions: [] }
  );
  const [selectionRole, setSelectionRole] = useState<SelectionRole | null>(null);

  // Annotation state
  const [tool, setTool] = useState<AnnotationTool>('pan');

  // Ensure interaction falls back to pan whenever annotation tools setting is disabled
  useEffect(() => {
    if (!settings.showAnnotationTools && tool !== 'pan') {
      setTool('pan');
    }
  }, [settings.showAnnotationTools, tool]);

  // Draggable Left/Right Floating Action Stack state
  const sideDockEdge = settings.sideDockEdge ?? 'right';
  const sideDockYRatio = settings.sideDockYRatio ?? 0.54;
  const sideDockRef = useRef<HTMLDivElement | null>(null);
  const [dockDragState, setDockDragState] = useState<{
    x: number;
    y: number;
    edge: 'left' | 'right';
  } | null>(null);
  const dockDragStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
    dockWidth: number;
    dockHeight: number;
  } | null>(null);
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0]);
  const [highlighterColor, setHighlighterColor] = useState<string>(HIGHLIGHTER_COLORS[0]);
  const [annotationsByPage, setAnnotationsByPage] = useState<Record<number, AnnotationStroke[]>>(
    {}
  );
  const [stylusDetected, setStylusDetected] = useState<boolean>(false);
  const stylusDetectedRef = useRef<boolean>(false);
  stylusDetectedRef.current = stylusDetected;
  const activePenPointerIdRef = useRef<number | null>(null);
  const lastStylusActivityRef = useRef<number>(0);
  const stylusIdleTimerRef = useRef<number | null>(null);
  const pencilInstantInkRef = useRef<boolean>(settings.pencilInstantInk);
  pencilInstantInkRef.current = settings.pencilInstantInk;

  const markStylusDisconnected = useCallback(() => {
    if (stylusIdleTimerRef.current !== null) {
      window.clearTimeout(stylusIdleTimerRef.current);
      stylusIdleTimerRef.current = null;
    }
    activePenPointerIdRef.current = null;
    setStylusDetected(false);
  }, []);

  const markStylusDetected = useCallback(() => {
    lastStylusActivityRef.current = Date.now();
    if (stylusIdleTimerRef.current !== null) {
      window.clearTimeout(stylusIdleTimerRef.current);
    }
    // Revert to Pen icon automatically if stylus stays inactive/disconnected for 3 minutes
    stylusIdleTimerRef.current = window.setTimeout(() => {
      stylusIdleTimerRef.current = null;
      if (activePenPointerIdRef.current === null) {
        setStylusDetected(false);
      }
    }, 180_000);

    setStylusDetected((prev) => (prev ? prev : true));

    // Automatically enable Stylus Mode whenever an Apple Pencil or Android stylus is detected
    if (!pencilInstantInkRef.current) {
      onUpdateSettings({ pencilInstantInk: true });
    }
  }, [onUpdateSettings]);

  // Automatically detect Apple Pencil / Android Stylus (S Pen / USI) connect & disconnect
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        if (e.type === 'pointerdown') {
          activePenPointerIdRef.current = e.pointerId;
        } else if (e.type === 'pointerup' || e.type === 'pointercancel') {
          if (activePenPointerIdRef.current === e.pointerId) {
            activePenPointerIdRef.current = null;
          }
        } else if (e.type === 'pointermove' && e.buttons === 0) {
          if (activePenPointerIdRef.current === e.pointerId) {
            activePenPointerIdRef.current = null;
          }
        }
        markStylusDetected();
        return;
      }

      // If user interacts only with fingers/mouse for >45s with no stylus activity, assume stylus disconnected
      if (
        e.type === 'pointerdown' &&
        stylusDetectedRef.current &&
        activePenPointerIdRef.current === null &&
        Date.now() - lastStylusActivityRef.current > 45_000
      ) {
        markStylusDisconnected();
      }
    };
    const onTouch = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') {
          markStylusDetected();
          break;
        }
      }
    };
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        stylusDetectedRef.current &&
        activePenPointerIdRef.current === null &&
        Date.now() - lastStylusActivityRef.current > 30_000
      ) {
        markStylusDisconnected();
      }
    };
    const clearPen = () => {
      activePenPointerIdRef.current = null;
    };
    window.addEventListener('pointerdown', onPointer, { passive: true });
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerup', onPointer, { passive: true });
    window.addEventListener('pointercancel', onPointer, { passive: true });
    window.addEventListener('touchstart', onTouch, { passive: true });
    window.addEventListener('blur', clearPen);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (stylusIdleTimerRef.current !== null) {
        window.clearTimeout(stylusIdleTimerRef.current);
        stylusIdleTimerRef.current = null;
      }
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerup', onPointer);
      window.removeEventListener('pointercancel', onPointer);
      window.removeEventListener('touchstart', onTouch);
      window.removeEventListener('blur', clearPen);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [markStylusDetected, markStylusDisconnected]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const pageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const zoomAnchorRef = useRef<{
    page: number;
    pageYFrac: number;
    focalY: number;
    pageXFrac: number;
    focalX: number;
  } | null>(null);
  const pinchStateRef = useRef<{
    initialDist: number;
    initialZoom: number;
    anchor: {
      page: number;
      pageYFrac: number;
      focalY: number;
      pageXFrac: number;
      focalX: number;
    } | null;
  } | null>(null);
  const touchAxisLockRef = useRef<{
    startX: number;
    startY: number;
    startScrollLeft: number;
    panStartX: number;
    panStartScrollLeft: number;
    axis: 'x' | 'y' | null;
    releasedAt: number;
  } | null>(null);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const hasRestoredScrollRef = useRef<boolean>(false);
  const programmaticScrollLockUntilRef = useRef<number>(0);
  const currentYNormRef = useRef<number>(0);
  const lastScrollTopRef = useRef<number>(0);
  const scrollDeltaAccumRef = useRef<number>(0);
  const pointerTapRef = useRef<{ x: number; y: number; time: number } | null>(null);

  // Sync external spoiler / auto-follow settings
  useEffect(() => {
    setAutoFollow(settings.autoFollowSection);
  }, [settings.autoFollowSection]);

  // Load PDF binary from IndexedDB + annotations + clean up pdfDoc.destroy() on unmount!
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfDocumentProxy | null = null;
    hasRestoredScrollRef.current = false;

    const load = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const buffer = await getFileBuffer(docRecord.hash);
        if (!buffer) {
          throw new Error('PDF file binary not found in local IndexedDB storage.');
        }

        loadedDoc = await openPdfDocumentFromBuffer(buffer);
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        // Measure first page as fast baseline for all page slots, then refine asynchronously
        const p1 = await loadedDoc.getPage(1);
        const vp1 = p1.getViewport({ scale: 1.0 });
        p1.cleanup();

        const initialSizes = Array.from({ length: loadedDoc.numPages }, () => ({
          width: vp1.width,
          height: vp1.height,
        }));

        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        setPageSizes(initialSizes);
        setPdfDoc(loadedDoc);

        // Load saved annotations for this SHA-256 document
        const savedAnns = await getDocumentAnnotations(docRecord.hash);
        if (!cancelled) {
          setAnnotationsByPage(savedAnns);
        }

        // If document wasn't parsed yet, run parser once and cache in IndexedDB
        const needsInitialParse = !docRecord.parsedMap;
        const needsBackgroundUpgrade =
          Boolean(docRecord.parsedMap) && (docRecord.parsedMap?.version ?? 0) < PARSER_VERSION;

        if (needsInitialParse) {
          const map = await parsePdfQuestionBank(loadedDoc, undefined, docRecord.calibration);
          if (!cancelled) {
            setParsedMap(map);
            if (map.sections[0]) setActiveSectionId(map.sections[0].id);
            const updated = await updateDocumentMeta(docRecord.hash, {
              parsedMap: map,
              pageCount: loadedDoc.numPages,
              sectionCount: map.sections.length,
              answerCount: map.totalAnswers,
            });
            if (updated) onUpdateDocument(updated);
          }
        }

        // Fit width immediately on initial load so PDF fills 100% of phone screen width
        if (scrollPaneRef.current) {
          const cs = window.getComputedStyle(scrollPaneRef.current);
          const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
          const avail = Math.max(200, Math.floor(scrollPaneRef.current.clientWidth - padX));
          const fitScale = Math.min(3.0, Math.max(0.25, Math.floor((avail / vp1.width) * 1000) / 1000));
          setPaneInnerWidth(avail);
          setZoom(fitScale);
        }

        setIsLoading(false);

        // Non-blocking background refresh when an older cached map needs the updated parser
        if (needsBackgroundUpgrade && loadedDoc && !cancelled) {
          const activeDoc = loadedDoc;
          const savedPins = docRecord.manualAnswerPages || {};
          const savedCalibration = docRecord.calibration;
          setIsReparsing(true);
          (async () => {
            try {
              const freshMap = await parsePdfQuestionBank(activeDoc, undefined, savedCalibration);
              if (cancelled) return;

              // Re-apply any manually pinned answer key pages on top of the fresh map
              const pinEntries = Object.entries(savedPins).filter(([, pages]) => pages.length > 0);
              let finalMap = freshMap;
              if (pinEntries.length > 0) {
                const pinnedBySec = new Map<string, { lastPage: number; entries: AnswerKeyEntry[] }>();
                for (const [secId, pages] of pinEntries) {
                  const collected: AnswerKeyEntry[] = [];
                  for (const pageNum of pages) {
                    if (cancelled) return;
                    const extracted = await extractAnswersFromPinnedPage(
                      activeDoc,
                      pageNum,
                      savedCalibration
                    );
                    collected.push(...extracted);
                  }
                  if (collected.length > 0) {
                    pinnedBySec.set(secId, {
                      lastPage: pages[pages.length - 1],
                      entries: collected,
                    });
                  }
                }
                if (pinnedBySec.size > 0) {
                  const mergedSections = freshMap.sections.map((sec) => {
                    const pinData = pinnedBySec.get(sec.id);
                    if (!pinData) return sec;
                    const merged = new Map<number, AnswerKeyEntry>();
                    for (const a of sec.answers) merged.set(a.numericNo, a);
                    for (const a of pinData.entries) {
                      merged.set(a.numericNo, { ...a, sectionId: sec.id });
                    }
                    return {
                      ...sec,
                      answerKeyPage: pinData.lastPage,
                      isManualPin: true,
                      answers: Array.from(merged.values()).sort(
                        (a, b) => a.numericNo - b.numericNo
                      ),
                    };
                  });
                  const linked = linkSectionQuestionsAndAnswers(mergedSections);
                  finalMap = {
                    ...freshMap,
                    sections: linked,
                    totalAnswers: linked.reduce((sum, s) => sum + s.answers.length, 0),
                  };
                }
              }

              if (cancelled) return;
              setParsedMap(finalMap);
              setActiveSectionId((prev) =>
                finalMap.sections.some((s) => s.id === prev)
                  ? prev
                  : finalMap.sections[0]?.id ?? prev
              );
              const updated = await updateDocumentMeta(docRecord.hash, {
                parsedMap: finalMap,
                pageCount: activeDoc.numPages,
                sectionCount: finalMap.sections.length,
                answerCount: finalMap.totalAnswers,
              });
              if (!cancelled && updated) onUpdateDocument(updated);
            } catch {
              // Ignore cancellation or transient background re-index errors
            } finally {
              if (!cancelled) setIsReparsing(false);
            }
          })();
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to open PDF document.');
          setIsLoading(false);
        }
      }
    };

    load();

    return () => {
      cancelled = true;
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
      }
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRecord.hash]);

  // Restore saved scroll position once pages are mounted
  useEffect(() => {
    if (!pdfDoc || isLoading || hasRestoredScrollRef.current || pageSizes.length === 0) return;
    hasRestoredScrollRef.current = true;
    const targetPage = Math.max(1, Math.min(pdfDoc.numPages, docRecord.lastScrollPage || 1));
    requestAnimationFrame(() => {
      const pane = scrollPaneRef.current;
      const el = pageWrapperRefs.current.get(targetPage);
      if (pane && el) {
        const nextTop =
          docRecord.lastScrollY > 0 ? docRecord.lastScrollY : Math.max(0, el.offsetTop - 112);
        pane.scrollTop = nextTop;
        lastScrollTopRef.current = nextTop;
      }
    });
  }, [pdfDoc, isLoading, pageSizes.length, docRecord.lastScrollPage, docRecord.lastScrollY]);

  // Exact question jump & flash highlight when navigating from Quiz Mode
  useEffect(() => {
    if (!pendingJumpTarget || !pdfDoc || isLoading || pageSizes.length === 0) return;
    const { page, sectionId, qNo, nonce } = pendingJumpTarget;
    const clampedPage = Math.max(1, Math.min(pdfDoc.numPages, page));
    if (sectionId && parsedMap?.sections.some((s) => s.id === sectionId)) {
      setActiveSectionId(sectionId);
    }
    setActiveQNo(qNo);
    setActiveQuestionKey(`${clampedPage}:${qNo}`);
    setFlashHighlight({ page: clampedPage, qNo, kind: 'question', nonce });
    const targetSec = parsedMap?.sections.find((s) => s.id === sectionId);
    const targetAnchor = targetSec?.questions.find((q) => q.page === clampedPage && q.qNo === qNo);
    const yNorm = targetAnchor?.yNorm ?? 0;

    requestAnimationFrame(() => {
      const pane = scrollPaneRef.current;
      const el = pageWrapperRefs.current.get(clampedPage);
      if (pane && el) {
        const nextTop = Math.max(0, el.offsetTop + el.offsetHeight * yNorm - 88);
        pane.scrollTo({ top: nextTop, behavior: 'auto' });
        lastScrollTopRef.current = nextTop;
      }
    });
    onJumpTargetConsumed?.();
  }, [pendingJumpTarget, pdfDoc, isLoading, pageSizes.length, parsedMap, onJumpTargetConsumed]);

  // IntersectionObserver for Virtualized Canvas Rendering (fires once pages are mounted after isLoading becomes false)
  useEffect(() => {
    const root = scrollPaneRef.current;
    if (!root || !pdfDoc || isLoading || pageSizes.length === 0) return;

    const visibleSet = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const pAttr = (entry.target as HTMLElement).dataset.pageSlot;
          if (!pAttr) continue;
          const pNum = parseInt(pAttr, 10);
          if (entry.isIntersecting) {
            if (!visibleSet.has(pNum)) {
              visibleSet.add(pNum);
              changed = true;
            }
          } else {
            if (visibleSet.has(pNum)) {
              visibleSet.delete(pNum);
              changed = true;
            }
          }
        }
        if (changed) {
          setVisiblePages(new Set(visibleSet));
        }
      },
      {
        root,
        rootMargin: '900px 0px 900px 0px',
        threshold: 0.01,
      }
    );

    for (const el of pageWrapperRefs.current.values()) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [pdfDoc, pageSizes.length, isLoading]);

  // Compute rendered page set:
  // - Up to 25 pages: render the entire document seamlessly so you can scroll freely without placeholders.
  // - Large PDFs (>25 pages): virtualize around visible pages + currentPage with ±2 buffer pages for smooth iPadOS RAM usage.
  const renderedPages = useMemo(() => {
    const set = new Set<number>();
    const maxP = pageSizes.length;
    if (maxP <= 25) {
      for (let p = 1; p <= maxP; p++) set.add(p);
      return set;
    }

    const addWindow = (p: number) => {
      for (let offset = -2; offset <= 2; offset++) {
        const candidate = p + offset;
        if (candidate >= 1 && candidate <= maxP) {
          set.add(candidate);
        }
      }
    };

    addWindow(currentPage);
    for (const p of visiblePages) {
      addWindow(p);
    }
    return set;
  }, [visiblePages, currentPage, pageSizes.length]);

  const handlePageDimensions = useCallback(
    (pageNumber: number, naturalW: number, naturalH: number) => {
      setPageSizes((prev) => {
        const existing = prev[pageNumber - 1];
        if (
          !existing ||
          (Math.abs(existing.width - naturalW) < 1 && Math.abs(existing.height - naturalH) < 1)
        ) {
          return prev;
        }
        const next = prev.slice();
        next[pageNumber - 1] = { width: naturalW, height: naturalH };
        return next;
      });
    },
    []
  );

  // Always normalize canonical two-way Question n <-> Answer Key n links (including cached IndexedDB docs)
  const sections = useMemo(
    () => (parsedMap ? linkSectionQuestionsAndAnswers(parsedMap.sections) : []),
    [parsedMap]
  );

  const bookmarkedSet = useMemo(() => new Set(bookmarkedQuestions), [bookmarkedQuestions]);

  // Unified ordered list of navigable questions across all sections keyed by canonical Question n
  const allNavItems = useMemo(() => {
    const items: Array<{
      sectionId: string;
      sectionIndex: number;
      numericNo: number;
      qNo: string;
      question?: QuestionAnchor;
      answer?: AnswerKeyEntry;
    }> = [];

    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const sec = sections[sIdx];
      const qMap = new Map<number, QuestionAnchor>();
      const aMap = new Map<number, AnswerKeyEntry>();
      const numSet = new Set<number>();

      for (const q of sec.questions) {
        qMap.set(q.numericNo, q);
        numSet.add(q.numericNo);
      }
      for (const a of sec.answers) {
        aMap.set(a.numericNo, a);
        numSet.add(a.numericNo);
      }

      const sortedNums = Array.from(numSet).sort((a, b) => a - b);
      for (const n of sortedNums) {
        items.push({
          sectionId: sec.id,
          sectionIndex: sIdx,
          numericNo: n,
          qNo: String(n),
          question: qMap.get(n),
          answer: aMap.get(n),
        });
      }
    }

    return items;
  }, [sections]);

  // All questions across the document eligible for no-repeat retention shuffling
  const documentQuestionItems = useMemo(() => {
    const anchored = allNavItems.filter(
      (item) => item.question !== undefined || item.answer?.linkedPage !== undefined
    );
    return anchored.length > 0 ? anchored : allNavItems;
  }, [allNavItems]);

  // Active navigation list: randomized no-repeat deck when Shuffled, Bookmarks when filtered, else sequential
  const navItems = useMemo(() => {
    if (isShuffled && shuffledOrderKeys.length > 0) {
      const byKey = new Map<string, (typeof allNavItems)[number]>();
      for (const item of allNavItems) {
        byKey.set(`${item.sectionId}:${item.numericNo}`, item);
      }
      const ordered: typeof allNavItems = [];
      for (const key of shuffledOrderKeys) {
        const item = byKey.get(key);
        if (item) ordered.push(item);
      }
      if (ordered.length > 0) return ordered;
    }
    if (!showBookmarksOnly) return allNavItems;
    return allNavItems.filter((item) => {
      if (!bookmarkedSet.has(`${item.sectionId}:${item.numericNo}`)) return false;
      if (bookmarkScope === 'section' && item.sectionId !== activeSectionId) return false;
      return true;
    });
  }, [
    isShuffled,
    shuffledOrderKeys,
    allNavItems,
    showBookmarksOnly,
    bookmarkedSet,
    bookmarkScope,
    activeSectionId,
  ]);

  const activeNumericNo = useMemo(() => {
    if (!activeQNo) return null;
    const parsed = parseInt(activeQNo, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }, [activeQNo]);

  const activeNavIndex = useMemo(() => {
    if (activeNumericNo === null || navItems.length === 0) return -1;
    const exact = navItems.findIndex(
      (item) => item.sectionId === activeSectionId && item.numericNo === activeNumericNo
    );
    if (exact >= 0) return exact;
    return navItems.findIndex((item) => item.numericNo === activeNumericNo);
  }, [navItems, activeSectionId, activeNumericNo]);

  // Questions indexed by page number for quick lookup during rendering
  const questionsByPage = useMemo(() => {
    const map = new Map<number, QuestionAnchor[]>();
    for (const sec of sections) {
      for (const q of sec.questions) {
        const list = map.get(q.page) || [];
        list.push(q);
        map.set(q.page, list);
      }
    }
    return map;
  }, [sections]);

  // Explanations indexed by page number for bidirectional Explanation <-> Question jump markers
  const explanationsByPage = useMemo(() => {
    const map = new Map<number, ExplanationAnchor[]>();
    for (const sec of sections) {
      for (const exp of sec.explanations ?? []) {
        const list = map.get(exp.page) || [];
        list.push(exp);
        map.set(exp.page, list);
      }
    }
    return map;
  }, [sections]);

  const cropTopFrac = settings.cropHeaderFooter
    ? Math.max(0, Math.min(0.25, (settings.cropTopPct ?? 7) / 100))
    : 0;
  const cropBottomFrac = settings.cropHeaderFooter
    ? Math.max(0, Math.min(0.25, (settings.cropBottomPct ?? 7) / 100))
    : 0;
  const visiblePageFrac = Math.max(0.5, 1 - cropTopFrac - cropBottomFrac);

  // Track current page, automatic section switching, and persist scroll position
  const handlePdfScroll = useCallback(() => {
    const pane = scrollPaneRef.current;
    if (!pane || pageSizes.length === 0) return;

    // Preserve horizontal stability when a zoomed-in vertical finger swipe is active (including momentum)
    const axisLock = touchAxisLockRef.current;
    if (axisLock?.axis === 'y') {
      if (axisLock.releasedAt === 0 || Date.now() - axisLock.releasedAt < 450) {
        if (Math.abs(pane.scrollLeft - axisLock.startScrollLeft) > 0.5) {
          pane.scrollLeft = axisLock.startScrollLeft;
        }
      } else {
        touchAxisLockRef.current = null;
      }
    }

    const scrollTop = pane.scrollTop;

    // Auto-hide reader toolbar on downward scroll; reveal on upward scroll or near top
    if (
      tool === 'pan' &&
      selectionRole === null &&
      Date.now() >= programmaticScrollLockUntilRef.current
    ) {
      const delta = scrollTop - lastScrollTopRef.current;
      lastScrollTopRef.current = scrollTop;
      if (scrollTop <= 28) {
        setIsToolbarVisible(true);
        scrollDeltaAccumRef.current = 0;
      } else {
        if (
          (delta > 0 && scrollDeltaAccumRef.current < 0) ||
          (delta < 0 && scrollDeltaAccumRef.current > 0)
        ) {
          scrollDeltaAccumRef.current = delta;
        } else {
          scrollDeltaAccumRef.current += delta;
        }
        if (scrollDeltaAccumRef.current > 24) {
          setIsToolbarVisible(false);
        } else if (scrollDeltaAccumRef.current < -18) {
          setIsToolbarVisible(true);
        }
      }
    } else {
      lastScrollTopRef.current = scrollTop;
      scrollDeltaAccumRef.current = 0;
    }

    const viewportProbeY = scrollTop + pane.clientHeight * 0.25;

    // Locate page covering the upper-quarter reading probe line
    let detectedPage = 1;
    let yNormInPage = 0;
    for (let p = 1; p <= pageSizes.length; p++) {
      const el = pageWrapperRefs.current.get(p);
      if (!el) continue;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (viewportProbeY >= top && viewportProbeY <= bottom + 20) {
        detectedPage = p;
        const relY = Math.min(1, Math.max(0, (viewportProbeY - top) / Math.max(1, el.offsetHeight)));
        yNormInPage = Math.min(1, Math.max(0, cropTopFrac + relY * visiblePageFrac));
        break;
      }
      if (top <= viewportProbeY) {
        detectedPage = p;
      }
    }

    currentYNormRef.current = yNormInPage;

    if (detectedPage !== currentPage) {
      setCurrentPage(detectedPage);
    }

    // Automatic Section Switching as user scrolls vertically through PDF
    // Pause briefly during programmatic question/section jumps so smooth scroll doesn't bounce activeSectionId
    if (
      autoFollow &&
      sections.length > 0 &&
      Date.now() >= programmaticScrollLockUntilRef.current
    ) {
      let matched = sections[0];
      for (const sec of sections) {
        if (
          detectedPage > sec.startPage ||
          (detectedPage === sec.startPage && yNormInPage >= Math.max(0, sec.startYNorm - 0.06))
        ) {
          matched = sec;
        } else {
          break;
        }
      }
      if (matched && matched.id !== activeSectionId) {
        setActiveSectionId(matched.id);
      }
    }

    // Debounce saving reading progress in IndexedDB
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
    }
    scrollSaveTimerRef.current = window.setTimeout(() => {
      updateDocumentMeta(docRecord.hash, {
        lastScrollPage: detectedPage,
        lastScrollY: Math.round(scrollTop),
        zoom,
      }).then((updated) => {
        if (updated) onUpdateDocument(updated);
      });
    }, 500);
  }, [
    pageSizes.length,
    currentPage,
    autoFollow,
    sections,
    activeSectionId,
    docRecord.hash,
    zoom,
    onUpdateDocument,
    cropTopFrac,
    visiblePageFrac,
    tool,
    selectionRole,
  ]);

  const readMode = settings.readMode ?? 'pdf';
  const readerFontSize = settings.readerFontSize ?? 16;
  const cropSideMargins = settings.cropSideMargins !== false;

  const showFloatingToolbar =
    isToolbarVisible ||
    isRightOpen ||
    readMode === 'reader' ||
    bottomSheetMode !== null ||
    tool !== 'pan' ||
    selectionRole !== null ||
    isLoading ||
    Boolean(loadError);

  // Smooth jump to specific (page, yNorm) in PDF pane
  const scrollToPageY = useCallback(
    (pageNumber: number, yNorm = 0) => {
      const pane = scrollPaneRef.current;
      const el = pageWrapperRefs.current.get(pageNumber);
      if (!pane || !el) return;
      programmaticScrollLockUntilRef.current = Date.now() + 750;
      currentYNormRef.current = yNorm;
      const croppedRelY = Math.min(1, Math.max(0, (yNorm - cropTopFrac) / visiblePageFrac));
      const topClearance = 36;
      const targetTop = Math.max(0, el.offsetTop + croppedRelY * el.offsetHeight - topClearance);
      pane.scrollTo({ top: targetTop, behavior: 'smooth' });
      setCurrentPage(pageNumber);
    },
    [cropTopFrac, visiblePageFrac]
  );

  // Canonical Question n navigation: links both PDF Question n and Answer Key n in one place
  const navigateToQuestion = useCallback(
    (sectionId: string, numericNo: number) => {
      const sec = sections.find((s) => s.id === sectionId) ?? sections[0];
      if (!sec) return;

      const qNoStr = String(numericNo);
      const ansInSec = sec.answers.find((a) => a.numericNo === numericNo);

      // Resolve target QuestionAnchor by canonical Question n
      let qAnchor = sec.questions.find((q) => q.numericNo === numericNo);
      if (!qAnchor && ansInSec?.linkedSectionId) {
        const linkedSec = sections.find((s) => s.id === ansInSec.linkedSectionId);
        qAnchor = linkedSec?.questions.find((q) => q.numericNo === numericNo);
      }
      if (!qAnchor) {
        const globalMatches: QuestionAnchor[] = [];
        for (const s of sections) {
          const hit = s.questions.find((q) => q.numericNo === numericNo);
          if (hit) globalMatches.push(hit);
        }
        if (globalMatches.length === 1) {
          qAnchor = globalMatches[0];
        }
      }

      // Resolve which section owns the Answer Key row for Question n
      const targetPanelSectionId = ansInSec
        ? sec.id
        : qAnchor?.linkedAnswerSectionId ?? sec.id;

      programmaticScrollLockUntilRef.current = Date.now() + 750;
      if (targetPanelSectionId !== activeSectionId) {
        setActiveSectionId(targetPanelSectionId);
      }
      setActiveQNo(qNoStr);
      setActiveExplanationKey(null);

      if (qAnchor) {
        setActiveQuestionKey(`${qAnchor.page}:${qAnchor.qNo}`);
        scrollToPageY(qAnchor.page, qAnchor.yNorm);
        setFlashHighlight({
          page: qAnchor.page,
          qNo: qAnchor.qNo,
          kind: 'question',
          nonce: Date.now(),
        });
      } else if (ansInSec?.linkedPage !== undefined) {
        setActiveQuestionKey(`${ansInSec.linkedPage}:${qNoStr}`);
        scrollToPageY(ansInSec.linkedPage, ansInSec.linkedYNorm ?? 0);
        setFlashHighlight({
          page: ansInSec.linkedPage,
          qNo: qNoStr,
          kind: 'question',
          nonce: Date.now(),
        });
      } else {
        setActiveQuestionKey(null);
        scrollToPageY(sec.startPage, sec.startYNorm);
      }
    },
    [sections, activeSectionId, scrollToPageY]
  );

  // Canonical Explanation n navigation: resolves mapped ExplanationAnchor and scrolls PDF directly to it
  const navigateToExplanation = useCallback(
    (sectionId: string, numericNo: number): boolean => {
      const sec = sections.find((s) => s.id === sectionId) ?? sections[0];
      if (!sec) return false;

      const qNoStr = String(numericNo);
      const ansInSec = sec.answers.find((a) => a.numericNo === numericNo);
      const qInSec = sec.questions.find((q) => q.numericNo === numericNo);

      let expAnchor = sec.explanations?.find((e) => e.numericNo === numericNo);
      const targetExpSecId =
        ansInSec?.linkedExplanationSectionId ?? qInSec?.linkedExplanationSectionId;
      if (!expAnchor && targetExpSecId) {
        const linkedSec = sections.find((s) => s.id === targetExpSecId);
        expAnchor = linkedSec?.explanations?.find((e) => e.numericNo === numericNo);
      }
      if (!expAnchor) {
        const globalMatches: ExplanationAnchor[] = [];
        for (const s of sections) {
          const hit = s.explanations?.find((e) => e.numericNo === numericNo);
          if (hit) globalMatches.push(hit);
        }
        if (globalMatches.length === 1) {
          expAnchor = globalMatches[0];
        }
      }

      const fallbackPage =
        ansInSec?.linkedExplanationPage ??
        qInSec?.linkedExplanationPage ??
        sec.explanationStartPage;
      const fallbackY =
        ansInSec?.linkedExplanationYNorm ?? qInSec?.linkedExplanationYNorm ?? 0;

      if (!expAnchor && fallbackPage === undefined) {
        return false;
      }

      const targetPanelSectionId = ansInSec
        ? sec.id
        : qInSec?.linkedAnswerSectionId ?? sec.id;

      programmaticScrollLockUntilRef.current = Date.now() + 750;
      if (targetPanelSectionId !== activeSectionId) {
        setActiveSectionId(targetPanelSectionId);
      }
      setActiveQNo(qNoStr);
      setActiveQuestionKey(null);

      if (expAnchor) {
        setActiveExplanationKey(`${expAnchor.page}:${expAnchor.qNo}`);
        scrollToPageY(expAnchor.page, expAnchor.yNorm);
        setFlashHighlight({
          page: expAnchor.page,
          qNo: expAnchor.qNo,
          kind: 'explanation',
          nonce: Date.now(),
        });
        return true;
      }

      if (fallbackPage !== undefined) {
        setActiveExplanationKey(`${fallbackPage}:${qNoStr}`);
        scrollToPageY(fallbackPage, fallbackY);
        setFlashHighlight({
          page: fallbackPage,
          qNo: qNoStr,
          kind: 'explanation',
          nonce: Date.now(),
        });
        return true;
      }

      return false;
    },
    [sections, activeSectionId, scrollToPageY]
  );

  // Right-to-Left Jump: Tap Answer Key row n -> scroll left PDF to Question n & flash highlight border
  const handleClickAnswerRow = useCallback(
    (entry: AnswerKeyEntry, sectionIdOverride?: string) => {
      navigateToQuestion(sectionIdOverride ?? entry.sectionId ?? activeSectionId, entry.numericNo);
    },
    [navigateToQuestion, activeSectionId]
  );

  // Right-to-Left Jump: Tap Exp button on Answer Key row n -> scroll left PDF to mapped Explanation n
  const handleClickExplanationRow = useCallback(
    (entry: AnswerKeyEntry, sectionIdOverride?: string) => {
      navigateToExplanation(
        sectionIdOverride ?? entry.sectionId ?? activeSectionId,
        entry.numericNo
      );
    },
    [navigateToExplanation, activeSectionId]
  );

  // Toggle question bookmark and persist per-document in IndexedDB
  const handleToggleBookmark = useCallback(
    (sectionId: string, numericNo: number) => {
      const key = `${sectionId}:${numericNo}`;
      setBookmarkedQuestions((prev) => {
        const exists = prev.includes(key);
        const next = exists ? prev.filter((k) => k !== key) : [...prev, key];
        updateDocumentMeta(docRecord.hash, { bookmarkedQuestions: next }).then((updated) => {
          if (updated) onUpdateDocument(updated);
        });
        return next;
      });
    },
    [docRecord.hash, onUpdateDocument]
  );

  // Resolve either the currently selected question or the nearest visible question in the viewport
  const resolveTargetQuestion = useCallback((): {
    sectionId: string;
    numericNo: number;
    question?: QuestionAnchor;
  } | null => {
    if (activeNumericNo !== null) {
      const sec = sections.find((s) => s.id === activeSectionId);
      const q = sec?.questions.find((item) => item.numericNo === activeNumericNo);
      return { sectionId: activeSectionId, numericNo: activeNumericNo, question: q };
    }

    const currPos = currentPage + currentYNormRef.current;
    let best: {
      sectionId: string;
      numericNo: number;
      question: QuestionAnchor;
      dist: number;
    } | null = null;
    for (const sec of sections) {
      for (const q of sec.questions) {
        const dist = Math.abs(q.page + q.yNorm - currPos);
        if (!best || dist < best.dist) {
          best = {
            sectionId: q.linkedAnswerSectionId ?? q.sectionId ?? sec.id,
            numericNo: q.numericNo,
            question: q,
            dist,
          };
        }
      }
    }

    return best
      ? { sectionId: best.sectionId, numericNo: best.numericNo, question: best.question }
      : null;
  }, [activeNumericNo, activeSectionId, currentPage, sections]);

  // Bookmark active question (or nearest visible question on current page)
  const toggleActiveQuestionBookmark = useCallback(() => {
    const target = resolveTargetQuestion();
    if (!target) return;
    handleToggleBookmark(target.sectionId, target.numericNo);
    if (activeNumericNo === null) {
      setActiveSectionId(target.sectionId);
      setActiveQNo(String(target.numericNo));
      if (target.question) {
        setActiveQuestionKey(`${target.question.page}:${target.numericNo}`);
      }
    }
  }, [resolveTargetQuestion, handleToggleBookmark, activeNumericNo]);

  // Reveal Answer inline by transforming the question number box (Q{n}) into its Answer Key
  const toggleActiveQuestionReveal = useCallback(() => {
    const target = resolveTargetQuestion();
    if (!target) return;
    if (activeNumericNo === null) {
      setActiveSectionId(target.sectionId);
      setActiveQNo(String(target.numericNo));
      if (target.question) {
        setActiveQuestionKey(`${target.question.page}:${target.numericNo}`);
      }
    }
    const key = `${target.sectionId}:${target.numericNo}`;
    setInlineRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setRevealedKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, [resolveTargetQuestion, activeNumericNo]);

  // Hardware shortcut (E): Toggle smoothly between the active Question n and its mapped Explanation n
  const toggleQuestionExplanation = useCallback(() => {
    if (activeNumericNo !== null) {
      if (activeExplanationKey) {
        navigateToQuestion(activeSectionId, activeNumericNo);
      } else {
        navigateToExplanation(activeSectionId, activeNumericNo);
      }
      return;
    }

    // No explicit active question yet: infer nearest visible Question or Explanation in viewport
    const currPos = currentPage + currentYNormRef.current;
    let bestExp: { sectionId: string; numericNo: number; dist: number } | null = null;
    let bestQ: { sectionId: string; numericNo: number; dist: number } | null = null;
    let fallbackQ: { sectionId: string; numericNo: number; dist: number } | null = null;

    for (const sec of sections) {
      for (const exp of sec.explanations ?? []) {
        const dist = Math.abs(exp.page + exp.yNorm - currPos);
        if (!bestExp || dist < bestExp.dist) {
          bestExp = {
            sectionId: exp.linkedQuestionSectionId ?? exp.sectionId ?? sec.id,
            numericNo: exp.numericNo,
            dist,
          };
        }
      }
      for (const q of sec.questions) {
        const dist = Math.abs(q.page + q.yNorm - currPos);
        const secIdForQ = q.linkedAnswerSectionId ?? q.sectionId ?? sec.id;
        if (q.linkedExplanationPage !== undefined) {
          if (!bestQ || dist < bestQ.dist) {
            bestQ = {
              sectionId: secIdForQ,
              numericNo: q.numericNo,
              dist,
            };
          }
        } else if (sec.explanationStartPage !== undefined) {
          if (!fallbackQ || dist < fallbackQ.dist) {
            fallbackQ = {
              sectionId: secIdForQ,
              numericNo: q.numericNo,
              dist,
            };
          }
        }
      }
    }

    if (bestExp && (!bestQ || bestExp.dist < bestQ.dist) && bestExp.dist < 1.5) {
      navigateToQuestion(bestExp.sectionId, bestExp.numericNo);
    } else if (bestQ) {
      navigateToExplanation(bestQ.sectionId, bestQ.numericNo);
    } else if (fallbackQ) {
      navigateToExplanation(fallbackQ.sectionId, fallbackQ.numericNo);
    }
  }, [
    activeNumericNo,
    activeExplanationKey,
    activeSectionId,
    currentPage,
    sections,
    navigateToQuestion,
    navigateToExplanation,
  ]);

  // Left-to-Right Highlight: Tap Question n marker on PDF -> switch to linked Answer Key section & center row n
  const handleSelectQuestionOnPage = useCallback(
    (anchor: QuestionAnchor) => {
      let targetSectionId = anchor.linkedAnswerSectionId;

      if (!targetSectionId) {
        const owningSection =
          sections.find((sec) => sec.id === anchor.sectionId) ??
          sections.find((sec) =>
            sec.questions.some((q) => q.page === anchor.page && q.numericNo === anchor.numericNo)
          );
        if (owningSection?.answers.some((a) => a.numericNo === anchor.numericNo)) {
          targetSectionId = owningSection.id;
        } else {
          const sectionsWithKey = sections.filter((sec) =>
            sec.answers.some((a) => a.numericNo === anchor.numericNo)
          );
          if (sectionsWithKey.length === 1) {
            targetSectionId = sectionsWithKey[0].id;
          } else {
            targetSectionId = owningSection?.id ?? activeSectionId;
          }
        }
      }

      programmaticScrollLockUntilRef.current = Date.now() + 500;
      if (targetSectionId && targetSectionId !== activeSectionId) {
        setActiveSectionId(targetSectionId);
      }
      const canonicalQNo = String(anchor.numericNo);
      setActiveQNo(canonicalQNo);
      setActiveExplanationKey(null);
      setActiveQuestionKey(`${anchor.page}:${canonicalQNo}`);
      setFlashHighlight({
        page: anchor.page,
        qNo: canonicalQNo,
        kind: 'question',
        nonce: Date.now(),
      });
    },
    [sections, activeSectionId]
  );

  // Tapping an already-revealed answer box on the PDF leads directly to its Explanation
  const handleSelectRevealedAnswerOnPage = useCallback(
    (anchor: QuestionAnchor) => {
      const targetSecId =
        anchor.linkedAnswerSectionId ?? anchor.sectionId ?? activeSectionId;
      const jumped = navigateToExplanation(targetSecId, anchor.numericNo);
      if (!jumped) {
        handleSelectQuestionOnPage(anchor);
      }
    },
    [activeSectionId, navigateToExplanation, handleSelectQuestionOnPage]
  );

  // Unified Previous / Next Question stepping (supports buttons + J/K/↑/↓, seamless across sections)
  const stepQuestion = useCallback(
    (direction: 1 | -1) => {
      if (navItems.length === 0) return;

      let targetIdx: number;
      if (activeNavIndex >= 0) {
        targetIdx = activeNavIndex + direction;
        if (targetIdx < 0 || targetIdx >= navItems.length) return;
      } else if (isShuffled) {
        targetIdx = direction === 1 ? 0 : navItems.length - 1;
      } else {
        // Start from the question nearest to the current PDF viewport scroll position
        const currPos = currentPage + currentYNormRef.current;
        if (direction === 1) {
          const nextByPos = navItems.findIndex((item) => {
            const p = item.question?.page ?? item.answer?.linkedPage;
            const y = item.question?.yNorm ?? item.answer?.linkedYNorm ?? 0;
            return p !== undefined && p + y >= currPos + 0.015;
          });
          if (nextByPos >= 0) {
            targetIdx = nextByPos;
          } else {
            const firstInSec = navItems.findIndex((item) => item.sectionId === activeSectionId);
            targetIdx = firstInSec >= 0 ? firstInSec : 0;
          }
        } else {
          let prevByPos = -1;
          for (let i = navItems.length - 1; i >= 0; i--) {
            const item = navItems[i];
            const p = item.question?.page ?? item.answer?.linkedPage;
            const y = item.question?.yNorm ?? item.answer?.linkedYNorm ?? 0;
            if (p !== undefined && p + y <= currPos - 0.015) {
              prevByPos = i;
              break;
            }
          }
          if (prevByPos >= 0) {
            targetIdx = prevByPos;
          } else {
            const firstInSec = navItems.findIndex((item) => item.sectionId === activeSectionId);
            targetIdx = firstInSec > 0 ? firstInSec - 1 : 0;
          }
        }
      }

      const target = navItems[targetIdx];
      if (target) {
        navigateToQuestion(target.sectionId, target.numericNo);
      }
    },
    [navItems, activeNavIndex, isShuffled, currentPage, activeSectionId, navigateToQuestion]
  );

  // Toggle Fisher-Yates no-repeat shuffle across all questions in the document
  const handleToggleShuffle = useCallback(() => {
    if (isShuffled) {
      setIsShuffled(false);
      setShuffledOrderKeys([]);
      return;
    }
    if (documentQuestionItems.length === 0) return;

    const keys = documentQuestionItems.map((item) => `${item.sectionId}:${item.numericNo}`);
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [keys[i], keys[j]] = [keys[j], keys[i]];
    }

    if (showBookmarksOnly) {
      setShowBookmarksOnly(false);
    }
    setShuffledOrderKeys(keys);
    setIsShuffled(true);

    const firstKey = keys[0];
    const firstItem = documentQuestionItems.find(
      (item) => `${item.sectionId}:${item.numericNo}` === firstKey
    );
    if (firstItem) {
      navigateToQuestion(firstItem.sectionId, firstItem.numericNo);
    }
  }, [isShuffled, documentQuestionItems, showBookmarksOnly, navigateToQuestion]);

  const canPrevQuestion =
    navItems.length > 0 && (activeNavIndex === -1 ? true : activeNavIndex > 0);
  const canNextQuestion =
    navItems.length > 0 &&
    (activeNavIndex === -1 ? true : activeNavIndex < navItems.length - 1);

  const questionPositionLabel = useMemo(() => {
    if (isShuffled) {
      if (navItems.length === 0) return '0 Shuffled';
      if (activeNavIndex >= 0) {
        return `Shuffle ${activeNavIndex + 1}/${navItems.length}`;
      }
      return `${navItems.length} Shuffled`;
    }
    if (showBookmarksOnly) {
      if (navItems.length === 0) return '0 Saved';
      if (activeNavIndex >= 0) {
        return `Q${navItems[activeNavIndex].numericNo} · ${activeNavIndex + 1}/${navItems.length}`;
      }
      return `${navItems.length} Saved`;
    }
    if (navItems.length === 0) return '—';
    const secItems = navItems.filter((item) => item.sectionId === activeSectionId);
    if (activeNumericNo !== null) {
      const idxInSec = secItems.findIndex((item) => item.numericNo === activeNumericNo);
      if (idxInSec >= 0) {
        return `Q${activeNumericNo} · ${idxInSec + 1}/${secItems.length}`;
      }
      return `Q${activeNumericNo}`;
    }
    return secItems.length > 0 ? `${secItems.length} Qs` : `${navItems.length} Qs`;
  }, [isShuffled, showBookmarksOnly, navItems, activeNavIndex, activeSectionId, activeNumericNo]);

  // Manual Section Dropdown Selection
  const handleSelectSection = useCallback(
    (sectionId: string, manual: boolean) => {
      setActiveSectionId(sectionId);
      const sec = sections.find((s) => s.id === sectionId);
      if (sec && manual) {
        scrollToPageY(sec.startPage, sec.startYNorm);
      }
    },
    [sections, scrollToPageY]
  );

  // Pin a specific PDF page as manual Answer Key for the active section
  const handlePinAnswerPage = useCallback(
    async (sectionId: string, pageNumber: number) => {
      if (!pdfDoc || !parsedMap) return;
      const extracted = await extractAnswersFromPinnedPage(pdfDoc, pageNumber, calibration);

      const prevPins = manualPins[sectionId] || [];
      const nextPinsForSec = prevPins.includes(pageNumber)
        ? prevPins
        : [...prevPins, pageNumber];
      const nextManualPins = { ...manualPins, [sectionId]: nextPinsForSec };
      setManualPins(nextManualPins);

      const rawNextSections = parsedMap.sections.map((sec) => {
        if (sec.id !== sectionId) return sec;
        const mergedMap = new Map<number, AnswerKeyEntry>();
        for (const a of sec.answers) mergedMap.set(a.numericNo, a);
        for (const a of extracted) mergedMap.set(a.numericNo, { ...a, sectionId: sec.id });
        return {
          ...sec,
          answerKeyPage: pageNumber,
          isManualPin: true,
          answers: Array.from(mergedMap.values()).sort((a, b) => a.numericNo - b.numericNo),
        };
      });

      const nextSections = linkSectionQuestionsAndAnswers(rawNextSections);
      const nextParsedMap: ParsedDocumentMap = {
        ...parsedMap,
        sections: nextSections,
        totalAnswers: nextSections.reduce((sum, s) => sum + s.answers.length, 0),
      };
      setParsedMap(nextParsedMap);

      const updated = await updateDocumentMeta(docRecord.hash, {
        parsedMap: nextParsedMap,
        answerCount: nextParsedMap.totalAnswers,
        manualAnswerPages: nextManualPins,
      });
      if (updated) onUpdateDocument(updated);
    },
    [pdfDoc, parsedMap, manualPins, calibration, docRecord.hash, onUpdateDocument]
  );

  const handleUnpinAnswerPage = useCallback(
    async (sectionId: string, pageNumber: number) => {
      if (!parsedMap) return;
      const nextPinsForSec = (manualPins[sectionId] || []).filter((p) => p !== pageNumber);
      const nextManualPins = { ...manualPins, [sectionId]: nextPinsForSec };
      setManualPins(nextManualPins);

      const rawNextSections = parsedMap.sections.map((sec) => {
        if (sec.id !== sectionId) return sec;
        return {
          ...sec,
          answers: sec.answers.filter((a) => a.sourcePage !== pageNumber),
        };
      });
      const nextSections = linkSectionQuestionsAndAnswers(rawNextSections);
      const nextParsedMap: ParsedDocumentMap = {
        ...parsedMap,
        sections: nextSections,
        totalAnswers: nextSections.reduce((sum, s) => sum + s.answers.length, 0),
      };
      setParsedMap(nextParsedMap);

      const updated = await updateDocumentMeta(docRecord.hash, {
        parsedMap: nextParsedMap,
        answerCount: nextParsedMap.totalAnswers,
        manualAnswerPages: nextManualPins,
      });
      if (updated) onUpdateDocument(updated);
    },
    [parsedMap, manualPins, docRecord.hash, onUpdateDocument]
  );

  const reparseWithCalibration = useCallback(
    async (nextCalibration: SectionCalibrationProfile) => {
      if (!pdfDoc) return;
      setIsReparsing(true);
      try {
        const freshMap = await parsePdfQuestionBank(pdfDoc, undefined, nextCalibration);
        setParsedMap(freshMap);
        if (freshMap.sections[0]) setActiveSectionId(freshMap.sections[0].id);
        const updated = await updateDocumentMeta(docRecord.hash, {
          parsedMap: freshMap,
          sectionCount: freshMap.sections.length,
          answerCount: freshMap.totalAnswers,
          manualAnswerPages: {},
          calibration: nextCalibration,
        });
        setManualPins({});
        if (updated) onUpdateDocument(updated);
      } finally {
        setIsReparsing(false);
      }
    },
    [pdfDoc, docRecord.hash, onUpdateDocument]
  );

  const handleReparseDocument = useCallback(async () => {
    await reparseWithCalibration(calibration);
  }, [reparseWithCalibration, calibration]);

  const handleStartSelectRole = useCallback(
    (role: SelectionRole | null) => {
      setSelectionRole(role);
      if (role !== null && isRightOpen) {
        reopenAfterSelectRef.current = true;
        setIsRightOpen(false);
      } else if (role === null && reopenAfterSelectRef.current) {
        reopenAfterSelectRef.current = false;
        setIsRightOpen(true);
      }
    },
    [isRightOpen]
  );

  const handleRegionSelected = useCallback(
    async (
      pageNumber: number,
      box: { x0: number; y0: number; x1: number; y1: number }
    ) => {
      if (!pdfDoc || !selectionRole) return;
      const role = selectionRole;
      setSelectionRole(null);
      if (reopenAfterSelectRef.current) {
        reopenAfterSelectRef.current = false;
        setIsRightOpen(true);
      }

      const inspected = await inspectSelectedPdfRegion(pdfDoc, role, pageNumber, box);
      let nextCalibration: SectionCalibrationProfile;
      if (role === 'toc') {
        const filtered = calibration.tocRegions.filter((r) => r.page !== pageNumber);
        nextCalibration = {
          ...calibration,
          tocRegions: [...filtered, inspected].sort((a, b) => a.page - b.page),
        };
      } else if (role === 'title') {
        nextCalibration = { ...calibration, titleSample: inspected };
      } else if (role === 'answerKey') {
        nextCalibration = { ...calibration, answerKeySample: inspected };
      } else if (role === 'correctAnswer') {
        nextCalibration = { ...calibration, correctAnswerSample: inspected };
      } else {
        nextCalibration = { ...calibration, explanationSample: inspected };
      }

      setCalibration(nextCalibration);
      await reparseWithCalibration(nextCalibration);
    },
    [pdfDoc, selectionRole, calibration, reparseWithCalibration]
  );

  const handleClearCalibrationRole = useCallback(
    async (role: SelectionRole, page?: number) => {
      let nextCalibration: SectionCalibrationProfile;
      if (role === 'toc') {
        nextCalibration = {
          ...calibration,
          tocRegions:
            page !== undefined
              ? calibration.tocRegions.filter((r) => r.page !== page)
              : [],
        };
      } else if (role === 'title') {
        nextCalibration = { ...calibration, titleSample: undefined };
      } else if (role === 'answerKey') {
        nextCalibration = { ...calibration, answerKeySample: undefined };
      } else if (role === 'correctAnswer') {
        nextCalibration = { ...calibration, correctAnswerSample: undefined };
      } else {
        nextCalibration = { ...calibration, explanationSample: undefined };
      }

      setCalibration(nextCalibration);
      await reparseWithCalibration(nextCalibration);
    },
    [calibration, reparseWithCalibration]
  );

  // Save page annotations to IndexedDB
  const handleUpdateStrokes = useCallback(
    (pageNumber: number, nextStrokes: AnnotationStroke[]) => {
      setAnnotationsByPage((prev) => ({ ...prev, [pageNumber]: nextStrokes }));
      savePageAnnotations(docRecord.hash, pageNumber, nextStrokes).catch((err) =>
        console.warn('Failed to persist annotations:', err)
      );
    },
    [docRecord.hash]
  );

  const handleUndoPageStroke = useCallback(() => {
    const curr = annotationsByPage[currentPage] || [];
    if (curr.length === 0) return;
    handleUpdateStrokes(currentPage, curr.slice(0, -1));
  }, [annotationsByPage, currentPage, handleUpdateStrokes]);

  const handleClearPageStrokes = useCallback(() => {
    const curr = annotationsByPage[currentPage] || [];
    if (curr.length === 0) return;
    handleUpdateStrokes(currentPage, []);
  }, [annotationsByPage, currentPage, handleUpdateStrokes]);

  // Measure scroll pane inner content width (excluding padding)
  const measurePaneInnerWidth = useCallback(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return 0;
    const cs = window.getComputedStyle(pane);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    return Math.max(200, Math.floor(pane.clientWidth - padX));
  }, []);

  const basePageWidth = pageSizes[0]?.width || 612;
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const pageCountRef = useRef<number>(pageSizes.length);
  pageCountRef.current = pageSizes.length;

  // Capture exact page & fractional focal coordinates under (clientX, clientY) — or viewport center —
  // so zooming in/out NEVER jumps pages.
  const captureZoomAnchor = useCallback((clientX?: number, clientY?: number) => {
    const pane = scrollPaneRef.current;
    const total = pageCountRef.current;
    if (!pane || total === 0) return null;

    const paneRect = pane.getBoundingClientRect();
    const focalX = clientX !== undefined ? clientX - paneRect.left : pane.clientWidth / 2;
    const focalY = clientY !== undefined ? clientY - paneRect.top : pane.clientHeight / 2;
    const targetClientX = paneRect.left + focalX;
    const targetClientY = paneRect.top + focalY;

    let bestPage = 1;
    let bestRect: DOMRect | null = null;
    let bestDist = Infinity;

    for (let p = 1; p <= total; p++) {
      const el = pageWrapperRefs.current.get(p);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (targetClientY >= rect.top && targetClientY <= rect.bottom) {
        bestPage = p;
        bestRect = rect;
        bestDist = 0;
        break;
      }
      const dist =
        targetClientY < rect.top ? rect.top - targetClientY : targetClientY - rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = p;
        bestRect = rect;
      }
    }

    if (!bestRect) return null;

    const anchor = {
      page: bestPage,
      pageYFrac: (targetClientY - bestRect.top) / Math.max(1, bestRect.height),
      focalY,
      pageXFrac: (targetClientX - bestRect.left) / Math.max(1, bestRect.width),
      focalX,
    };
    zoomAnchorRef.current = anchor;
    return anchor;
  }, []);

  // Zoom controls
  const applyZoomValue = useCallback(
    (next: number, clientX?: number, clientY?: number, reuseExistingAnchor = false) => {
      const clamped = Math.min(3.0, Math.max(0.25, Number(next.toFixed(3))));
      if (clamped === zoomRef.current) return;
      if (!reuseExistingAnchor && hasRestoredScrollRef.current) {
        captureZoomAnchor(clientX, clientY);
      }
      setZoom(clamped);
    },
    [captureZoomAnchor]
  );

  const adjustZoom = useCallback(
    (next: number, clientX?: number, clientY?: number, reuseExistingAnchor = false) => {
      setAutoFitWidth(false);
      applyZoomValue(next, clientX, clientY, reuseExistingAnchor);
    },
    [applyZoomValue]
  );

  const computeFitWidthZoom = useCallback(
    (measuredAvail?: number) => {
      const avail = measuredAvail ?? measurePaneInnerWidth();
      if (avail <= 0) return;
      // Floor to 3 decimals so zoom matches full viewport width closely without horizontal overflow
      const floored = Math.floor((avail / basePageWidth) * 1000) / 1000;
      const clamped = Math.min(3.0, Math.max(0.25, floored));
      if (clamped !== zoomRef.current) {
        if (hasRestoredScrollRef.current && !zoomAnchorRef.current) {
          captureZoomAnchor();
        }
        setZoom(clamped);
      }
    },
    [measurePaneInnerWidth, basePageWidth, captureZoomAnchor]
  );

  const handleToggleFitWidth = useCallback(() => {
    if (hasRestoredScrollRef.current) {
      captureZoomAnchor();
    }
    setAutoFitWidth((prev) => {
      const next = !prev;
      if (next) {
        const avail = measurePaneInnerWidth();
        if (avail > 0) setPaneInnerWidth(avail);
        computeFitWidthZoom(avail);
      }
      return next;
    });
  }, [measurePaneInnerWidth, computeFitWidthZoom, captureZoomAnchor]);

  // Continuously observe scroll pane width so Fit-to-Width and horizontal-overflow locking stay exact
  useEffect(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return;

    const syncPaneWidth = () => {
      const avail = measurePaneInnerWidth();
      if (avail > 0) {
        setPaneInnerWidth((prev) => (prev === avail ? prev : avail));
        if (autoFitWidth) {
          computeFitWidthZoom(avail);
        }
      }
    };

    syncPaneWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncPaneWidth);
    ro.observe(pane);

    return () => ro.disconnect();
  }, [autoFitWidth, measurePaneInnerWidth, computeFitWidthZoom, isRightOpen]);

  const maxRenderedWidth = useMemo(() => {
    if (autoFitWidth) return 0;
    let maxW = 0;
    for (const s of pageSizes) {
      const w = Math.floor(s.width * zoom);
      if (w > maxW) maxW = w;
    }
    return maxW;
  }, [autoFitWidth, pageSizes, zoom]);

  const allowHorizontalScroll =
    !autoFitWidth && paneInnerWidth > 0 && maxRenderedWidth > paneInnerWidth;

  // Synchronously restore focal scroll position BEFORE browser paint after every zoom/width update
  useLayoutEffect(() => {
    const pane = scrollPaneRef.current;
    const anchor = zoomAnchorRef.current;
    if (!pane || !anchor) return;

    const el = pageWrapperRefs.current.get(anchor.page);
    if (el) {
      const paneRect = pane.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();

      const currentAnchorViewportY = elRect.top - paneRect.top + anchor.pageYFrac * elRect.height;
      const deltaY = currentAnchorViewportY - anchor.focalY;
      const maxScrollTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
      const nextScrollTop = Math.max(0, Math.min(maxScrollTop, pane.scrollTop + deltaY));
      if (Math.abs(nextScrollTop - pane.scrollTop) > 0.5) {
        pane.scrollTop = nextScrollTop;
      }

      if (allowHorizontalScroll) {
        const currentAnchorViewportX =
          elRect.left - paneRect.left + anchor.pageXFrac * elRect.width;
        const deltaX = currentAnchorViewportX - anchor.focalX;
        const maxScrollLeft = Math.max(0, pane.scrollWidth - pane.clientWidth);
        const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, pane.scrollLeft + deltaX));
        if (Math.abs(nextScrollLeft - pane.scrollLeft) > 0.5) {
          pane.scrollLeft = nextScrollLeft;
        }
      } else if (pane.scrollLeft !== 0) {
        pane.scrollLeft = 0;
      }

      programmaticScrollLockUntilRef.current = Math.max(
        programmaticScrollLockUntilRef.current,
        Date.now() + 250
      );
    }

    if (!pinchStateRef.current) {
      zoomAnchorRef.current = null;
    }
  }, [zoom, autoFitWidth, paneInnerWidth, allowHorizontalScroll]);

  // Ensure zero stale horizontal scroll offset whenever pages fit horizontally in the pane
  useEffect(() => {
    if (!allowHorizontalScroll && scrollPaneRef.current && scrollPaneRef.current.scrollLeft !== 0) {
      scrollPaneRef.current.scrollLeft = 0;
    }
  }, [allowHorizontalScroll]);

  // Two-finger Pinch-to-Zoom, Palm Rejection & Zero-Wobble Vertical Scroll at ALL zoom levels
  const allowHorizontalScrollRef = useRef<boolean>(allowHorizontalScroll);
  allowHorizontalScrollRef.current = allowHorizontalScroll;

  useEffect(() => {
    const pane = scrollPaneRef.current;
    if (!pane) return;

    const getFingerTouches = (touches: TouchList) => {
      const fingers: Touch[] = [];
      let hasStylus = false;
      for (let i = 0; i < touches.length; i++) {
        const t = touches[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') {
          hasStylus = true;
        } else {
          fingers.push(t);
        }
      }
      return { fingers, hasStylus };
    };

    const onTouchStart = (e: TouchEvent) => {
      const { fingers, hasStylus } = getFingerTouches(e.touches);
      if (hasStylus || activePenPointerIdRef.current !== null) {
        if (hasStylus) markStylusDetected();
        pinchStateRef.current = null;
        zoomAnchorRef.current = null;
        touchAxisLockRef.current = null;
        return;
      }
      if (fingers.length === 2) {
        const dx = fingers[0].clientX - fingers[1].clientX;
        const dy = fingers[0].clientY - fingers[1].clientY;
        const midX = (fingers[0].clientX + fingers[1].clientX) / 2;
        const midY = (fingers[0].clientY + fingers[1].clientY) / 2;
        const anchor = captureZoomAnchor(midX, midY);
        pinchStateRef.current = {
          initialDist: Math.hypot(dx, dy),
          initialZoom: zoomRef.current,
          anchor,
        };
        touchAxisLockRef.current = null;
      } else if (fingers.length === 1) {
        pinchStateRef.current = null;
        zoomAnchorRef.current = null;
        touchAxisLockRef.current = {
          startX: fingers[0].clientX,
          startY: fingers[0].clientY,
          startScrollLeft: pane.scrollLeft,
          panStartX: fingers[0].clientX,
          panStartScrollLeft: pane.scrollLeft,
          axis: allowHorizontalScrollRef.current ? null : 'y',
          releasedAt: 0,
        };
      } else {
        pinchStateRef.current = null;
        zoomAnchorRef.current = null;
        touchAxisLockRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const { fingers, hasStylus } = getFingerTouches(e.touches);
      if (hasStylus || activePenPointerIdRef.current !== null) {
        pinchStateRef.current = null;
        zoomAnchorRef.current = null;
        touchAxisLockRef.current = null;
        return;
      }
      if (fingers.length === 2 && pinchStateRef.current) {
        e.preventDefault();
        const dx = fingers[0].clientX - fingers[1].clientX;
        const dy = fingers[0].clientY - fingers[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (pinchStateRef.current.initialDist > 10) {
          const midX = (fingers[0].clientX + fingers[1].clientX) / 2;
          const midY = (fingers[0].clientY + fingers[1].clientY) / 2;
          if (pinchStateRef.current.anchor) {
            const paneRect = pane.getBoundingClientRect();
            pinchStateRef.current.anchor.focalX = midX - paneRect.left;
            pinchStateRef.current.anchor.focalY = midY - paneRect.top;
            zoomAnchorRef.current = pinchStateRef.current.anchor;
          }
          const ratio = dist / pinchStateRef.current.initialDist;
          adjustZoom(pinchStateRef.current.initialZoom * ratio, midX, midY, true);
        }
        return;
      }
      if (fingers.length === 1 && touchAxisLockRef.current) {
        const lock = touchAxisLockRef.current;
        if (!allowHorizontalScrollRef.current) {
          lock.axis = 'y';
          if (pane.scrollLeft !== 0) pane.scrollLeft = 0;
          return;
        }
        if (lock.axis === null) {
          const dx = fingers[0].clientX - lock.startX;
          const dy = fingers[0].clientY - lock.startY;
          if (Math.hypot(dx, dy) > 8) {
            if (Math.abs(dx) > Math.abs(dy) * 1.45) {
              lock.axis = 'x';
              lock.panStartX = fingers[0].clientX;
              lock.panStartScrollLeft = pane.scrollLeft;
            } else {
              lock.axis = 'y';
            }
          }
        }
        if (lock.axis === 'x') {
          e.preventDefault();
          const maxLeft = Math.max(0, pane.scrollWidth - pane.clientWidth);
          const nextLeft = lock.panStartScrollLeft - (fingers[0].clientX - lock.panStartX);
          pane.scrollLeft = Math.max(0, Math.min(maxLeft, nextLeft));
        } else if (lock.axis === 'y' && Math.abs(pane.scrollLeft - lock.startScrollLeft) > 0.5) {
          pane.scrollLeft = lock.startScrollLeft;
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const { fingers } = getFingerTouches(e.touches);
      if (fingers.length < 2) {
        pinchStateRef.current = null;
      }
      if (fingers.length === 0 && touchAxisLockRef.current) {
        touchAxisLockRef.current.releasedAt = Date.now();
      }
    };

    pane.addEventListener('touchstart', onTouchStart, { passive: true });
    pane.addEventListener('touchmove', onTouchMove, { passive: false });
    pane.addEventListener('touchend', onTouchEnd, { passive: true });
    pane.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      pane.removeEventListener('touchstart', onTouchStart);
      pane.removeEventListener('touchmove', onTouchMove);
      pane.removeEventListener('touchend', onTouchEnd);
      pane.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [adjustZoom, captureZoomAnchor, markStylusDetected]);

  // Trackpad Ctrl/Meta + Wheel zoom (anchored to cursor so page never jumps)
  const handleWheelPdf = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      adjustZoom(zoom + delta, e.clientX, e.clientY);
    }
  };

  // Resizable Vertical Split Pane Divider (PDF above, Answer Key below)
  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingSplit(true);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
    const clamped = Math.min(0.76, Math.max(0.28, ratio));
    setBottomSplitRatio(clamped);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit) return;
    setIsDraggingSplit(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Draggable Side Action Stack handlers (drag vertically along edge or across to switch left/right)
  const handleDockDragPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const container = containerRef.current;
    const dock = sideDockRef.current;
    if (!container || !dock) return;

    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    const containerRect = container.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    const origLeft = dockRect.left - containerRect.left;
    const origTop = dockRect.top - containerRect.top;

    dockDragStartRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origLeft,
      origTop,
      dockWidth: dockRect.width,
      dockHeight: dockRect.height,
    };
    setDockDragState({ x: origLeft, y: origTop, edge: sideDockEdge });
  };

  const handleDockDragPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dockDragStartRef.current;
    const container = containerRef.current;
    if (!start || start.pointerId !== e.pointerId || !container) return;

    const containerRect = container.getBoundingClientRect();
    const minTop = 64;
    const maxTop = Math.max(minTop, containerRect.height - start.dockHeight - 62);
    const minLeft = 8;
    const maxLeft = Math.max(minLeft, containerRect.width - start.dockWidth - 8);

    const nextLeft = Math.min(maxLeft, Math.max(minLeft, start.origLeft + (e.clientX - start.startX)));
    const nextTop = Math.min(maxTop, Math.max(minTop, start.origTop + (e.clientY - start.startY)));
    const nextEdge: 'left' | 'right' =
      nextLeft + start.dockWidth / 2 < containerRect.width / 2 ? 'left' : 'right';

    setDockDragState({ x: nextLeft, y: nextTop, edge: nextEdge });
  };

  const handleDockDragPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dockDragStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    dockDragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const container = containerRef.current;
    if (dockDragState && container) {
      const containerRect = container.getBoundingClientRect();
      const centerYRatio =
        (dockDragState.y + start.dockHeight / 2) / Math.max(1, containerRect.height);
      const clampedRatio = Math.min(0.85, Math.max(0.15, centerYRatio));
      onUpdateSettings({
        sideDockEdge: dockDragState.edge,
        sideDockYRatio: Number(clampedRatio.toFixed(3)),
      });
    }
    setDockDragState(null);
  };

  // Toggle spoiler single-row reveal
  const handleToggleRevealSingle = useCallback((keyId: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(keyId)) next.delete(keyId);
      else next.add(keyId);
      return next;
    });
  }, []);

  // Hardware Keyboard Shortcuts (active only when this Reader tab is visible)
  useEffect(() => {
    if (!isActiveTab) return;

    const handleKeyDown = (e: KeyboardEvent) => {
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

      const key = e.key;

      if (key === 'j' || key === 'J' || key === 'ArrowDown') {
        if (navItems.length === 0) return;
        e.preventDefault();
        stepQuestion(1);
        return;
      }

      if (key === 'k' || key === 'K' || key === 'ArrowUp') {
        if (navItems.length === 0) return;
        e.preventDefault();
        stepQuestion(-1);
        return;
      }

      if ((key === 'e' || key === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleQuestionExplanation();
        return;
      }

      if ((key === 'b' || key === 'B') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleActiveQuestionBookmark();
        return;
      }

      if (key === ' ') {
        e.preventDefault();
        onUpdateSettings({ spoilerMask: !settings.spoilerMask });
        return;
      }

      if (key === 'h' || key === 'H') {
        e.preventDefault();
        setIsRightOpen((v) => !v);
        return;
      }

      if (key === '+' || key === '=') {
        e.preventDefault();
        adjustZoom(zoom + 0.15);
        return;
      }

      if (key === '-') {
        e.preventDefault();
        adjustZoom(zoom - 0.15);
        return;
      }

      if (key === '0') {
        e.preventDefault();
        handleToggleFitWidth();
        return;
      }

      if (key === 'Escape' && selectionRole) {
        e.preventDefault();
        setSelectionRole(null);
        return;
      }

      if ((key === 'r' || key === 'R') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleActiveQuestionReveal();
        return;
      }

      if ((key === 's' || key === 'S') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handleToggleShuffle();
        return;
      }

      if (key === '1') setTool('pan');
      if (settings.showAnnotationTools) {
        if (key === '2') setTool('pen');
        if (key === '3') setTool('highlighter');
        if (key === '4') setTool('eraser');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isActiveTab,
    selectionRole,
    navItems.length,
    stepQuestion,
    toggleQuestionExplanation,
    toggleActiveQuestionBookmark,
    toggleActiveQuestionReveal,
    handleToggleShuffle,
    settings.spoilerMask,
    settings.showAnnotationTools,
    onUpdateSettings,
    zoom,
    adjustZoom,
    handleToggleFitWidth,
  ]);

  const currentPageStrokeCount = (annotationsByPage[currentPage] || []).length;
  const activeCompositeKey =
    activeNumericNo !== null ? `${activeSectionId}:${activeNumericNo}` : null;
  const isActiveAnswerRevealed = Boolean(
    activeCompositeKey && inlineRevealedKeys.has(activeCompositeKey)
  );
  const isActiveBookmarked = Boolean(
    activeCompositeKey && bookmarkedSet.has(activeCompositeKey)
  );

  const activeSectionObj =
    sections.find((s) => s.id === activeSectionId) ?? sections[0] ?? null;
  const activeSectionIdx = activeSectionObj
    ? sections.findIndex((s) => s.id === activeSectionObj.id)
    : -1;
  const activeSectionDisplayTitle = activeSectionObj
    ? formatSectionDisplayTitle(activeSectionObj.title, Math.max(0, activeSectionIdx))
    : 'Chapters';
  const activeSectionQuestions = activeSectionObj?.questions ?? [];

  const handleToggleRevealForQuestion = useCallback(
    (q: QuestionAnchor) => {
      const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
      const key = `${secId}:${q.numericNo}`;
      setActiveSectionId(secId);
      setActiveQNo(String(q.numericNo));
      setActiveQuestionKey(`${q.page}:${q.qNo}`);
      setInlineRevealedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      setRevealedKeys((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    },
    [activeSectionId]
  );

  const handleToggleBookmarkForQuestion = useCallback(
    (q: QuestionAnchor) => {
      const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
      handleToggleBookmark(secId, q.numericNo);
      setActiveSectionId(secId);
      setActiveQNo(String(q.numericNo));
      setActiveQuestionKey(`${q.page}:${q.qNo}`);
    },
    [activeSectionId, handleToggleBookmark]
  );

  const handleViewQuestionInPdf = useCallback(
    (q: QuestionAnchor) => {
      const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
      onUpdateSettings({ readMode: 'pdf' });
      // Wait a tick for PDF scroll pane to mount before jumping cleanly to the question
      window.setTimeout(() => {
        navigateToQuestion(secId, q.numericNo);
      }, 60);
    },
    [activeSectionId, onUpdateSettings, navigateToQuestion]
  );

  const handleJumpExplanationForQuestion = useCallback(
    (q: QuestionAnchor) => {
      const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
      onUpdateSettings({ readMode: 'pdf' });
      window.setTimeout(() => {
        navigateToExplanation(secId, q.numericNo);
      }, 60);
    },
    [activeSectionId, onUpdateSettings, navigateToExplanation]
  );

  return (
    <div
      ref={containerRef}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && e.clientY > window.innerHeight - 140 && !isToolbarVisible) {
          setIsToolbarVisible(true);
        }
      }}
      className="flex-1 flex flex-col min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)] relative"
    >
      {/* PDF / READER PANE (Full screen when Answer Key is hidden; Top pane when Answer Key is open below) */}
      <section
        className={`flex flex-col min-w-0 min-h-0 bg-[var(--bg-pdf-stage)] ${
          !isRightOpen ? 'flex-1 w-full' : 'w-full shrink-0'
        }`}
        style={isRightOpen ? { height: `${bottomSplitRatio * 100}%` } : undefined}
        aria-label={readMode === 'reader' ? 'Readable Question View' : 'PDF Reader'}
      >
        {readMode === 'reader' && pdfDoc && !isLoading && !loadError ? (
          <ReflowReaderPane
            pdfDoc={pdfDoc}
            sectionTitle={activeSectionDisplayTitle}
            questions={activeSectionQuestions}
            activeQuestionKey={activeQuestionKey}
            bookmarkedKeys={bookmarkedSet}
            revealedInlineKeys={inlineRevealedKeys}
            quizProgress={docRecord.quizProgress}
            questionNotes={docRecord.questionNotes}
            invertMediaInDarkMode={settings.theme !== 'light' && Boolean(settings.dimMediaInDarkMode)}
            fontSize={readerFontSize}
            cropTopFrac={cropTopFrac}
            cropBottomFrac={cropBottomFrac}
            bottomInsetClass={
              isRightOpen
                ? 'pb-4'
                : 'pb-[calc(5.75rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]'
            }
            onChangeFontSize={(next) => onUpdateSettings({ readerFontSize: next })}
            onSelectQuestion={handleSelectQuestionOnPage}
            onToggleRevealQuestion={handleToggleRevealForQuestion}
            onAnswerQuestion={(q, choiceLabel, isCorrect) => {
              triggerHapticFeedback(isCorrect ? 'correct' : 'wrong', settings.hapticsEnabled ?? true);
              const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
              const qKey = `${secId}:${q.numericNo}`;
              recordQuestionAttempt(docRecord.hash, qKey, isCorrect, choiceLabel).then((updated) => {
                if (updated) onUpdateDocument(updated);
              });
            }}
            onSaveNote={(q, noteText) => {
              const secId = q.linkedAnswerSectionId ?? q.sectionId ?? activeSectionId;
              const qKey = `${secId}:${q.numericNo}`;
              saveQuestionNote(docRecord.hash, qKey, noteText).then((updated) => {
                if (updated) onUpdateDocument(updated);
              });
            }}
            onToggleBookmarkQuestion={handleToggleBookmarkForQuestion}
            onJumpToExplanation={handleJumpExplanationForQuestion}
            onViewInPdf={handleViewQuestionInPdf}
          />
        ) : (
        /* Continuous Vertical Scroll PDF Container */
        <div
          ref={scrollPaneRef}
          onScroll={handlePdfScroll}
          onWheel={handleWheelPdf}
          onPointerDown={(e) => {
            if (tool !== 'pan' || selectionRole !== null || e.pointerType === 'pen') {
              pointerTapRef.current = null;
              return;
            }
            const target = e.target as HTMLElement | null;
            if (target && target.closest('button, input, select, a, label')) {
              pointerTapRef.current = null;
              return;
            }
            pointerTapRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
          }}
          onPointerUp={(e) => {
            const start = pointerTapRef.current;
            pointerTapRef.current = null;
            if (!start || tool !== 'pan' || selectionRole !== null) return;
            const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
            const dt = Date.now() - start.time;
            if (dist < 8 && dt < 350) {
              setIsToolbarVisible((prev) => !prev);
              scrollDeltaAccumRef.current = 0;
            }
          }}
          style={{
            touchAction: 'pan-y',
          }}
          className={`flex-1 min-h-0 px-0 sm:px-2 md:px-4 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] ${
            isRightOpen ? 'pb-2' : 'pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(6.25rem+env(safe-area-inset-bottom,0px))]'
          } relative overscroll-x-none ${
            allowHorizontalScroll ? 'overflow-auto' : 'overflow-y-auto overflow-x-hidden'
          }`}
        >
          {isLoading ? (
            <div className="h-full flex items-center justify-center text-sm font-mono-tabular text-[var(--text-secondary)]">
              Loading PDF from IndexedDB...
            </div>
          ) : loadError ? (
            <div className="max-w-md mx-auto mt-12 border border-[var(--danger)] bg-[var(--danger-soft)] p-6 text-sm text-[var(--danger)]">
              <p className="font-display font-semibold mb-1">Could Not Open PDF</p>
              <p className="text-xs">{loadError}</p>
            </div>
          ) : (
            pdfDoc && (
              <div
                className={`${
                  allowHorizontalScroll ? 'w-fit min-w-full' : 'w-full'
                } flex flex-col items-center`}
              >
                {pageSizes.map((size, idx) => {
                  const pNum = idx + 1;
                  const rawW = Math.floor(size.width * zoom);
                  const renderedW =
                    autoFitWidth && paneInnerWidth > 0
                      ? Math.min(
                          paneInnerWidth,
                          Math.floor(paneInnerWidth * (size.width / basePageWidth))
                        )
                      : rawW;
                  const pageScale = renderedW / size.width;
                  const renderedH = Math.floor(size.height * pageScale);
                  const shouldRender = renderedPages.has(pNum);

                  return (
                    <div
                      key={pNum}
                      data-page-slot={pNum}
                      ref={(el) => {
                        if (el) pageWrapperRefs.current.set(pNum, el);
                        else pageWrapperRefs.current.delete(pNum);
                      }}
                    >
                      <PdfPageCanvas
                        pdfDoc={pdfDoc}
                        pageNumber={pNum}
                        width={renderedW}
                        height={renderedH}
                        scale={pageScale}
                        shouldRender={shouldRender}
                        questionsOnPage={questionsByPage.get(pNum) ?? []}
                        explanationsOnPage={explanationsByPage.get(pNum) ?? []}
                        activeQuestionKey={activeQuestionKey}
                        bookmarkedKeys={bookmarkedSet}
                        revealedInlineKeys={inlineRevealedKeys}
                        flashHighlight={flashHighlight}
                        strokes={annotationsByPage[pNum] ?? []}
                        tool={tool}
                        penColor={penColor}
                        highlighterColor={highlighterColor}
                        pencilInstantInk={settings.pencilInstantInk}
                        stylusDetected={stylusDetected}
                        suppressRasterWatermarks={Boolean(docRecord.watermarksRemoved)}
                        cropHeaderFooter={settings.cropHeaderFooter}
                        cropSideMargins={cropSideMargins}
                        cropTopFrac={cropTopFrac}
                        cropBottomFrac={cropBottomFrac}
                        isFirstPage={pNum === 1}
                        isLastPage={pNum === pageSizes.length}
                        allowHorizontalScroll={allowHorizontalScroll}
                        selectionRole={selectionRole}
                        onSelectQuestion={handleSelectQuestionOnPage}
                        onSelectRevealedAnswer={handleSelectRevealedAnswerOnPage}
                        onStylusDetected={markStylusDetected}
                        onUpdateStrokes={handleUpdateStrokes}
                        onPageDimensions={handlePageDimensions}
                        onRegionSelected={handleRegionSelected}
                      />
                    </div>
                  );
                })}
              </div>
            )
          )}
        </div>
        )}
      </section>

      {/* VERTICAL RESIZE HANDLE (PDF above, Answer Key below) */}
      {isRightOpen && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize PDF and Answer Key panes"
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          onPointerCancel={handleSplitPointerUp}
          className={`h-4 -my-1.5 w-full z-20 cursor-row-resize touch-none shrink-0 flex items-center justify-center group ${
            isDraggingSplit ? 'bg-[var(--accent)]/25' : 'hover:bg-[var(--accent)]/10'
          }`}
        >
          <div className="w-full h-[1px] bg-[var(--border-subtle)] relative flex items-center justify-center">
            <span
              className={`w-10 h-1 ${
                isDraggingSplit ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]/60'
              }`}
            />
          </div>
        </div>
      )}

      {/* ANSWER KEY PANE (appears below the questions; hidden by default) */}
      {isRightOpen && (
        <div
          className="w-full min-h-[180px] shrink-0 overflow-hidden pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(5.875rem+env(safe-area-inset-bottom,0px))]"
          style={{ height: `${(1 - bottomSplitRatio) * 100}%` }}
        >
          <AnswerKeyPanel
            sections={sections}
            activeSectionId={activeSectionId}
            autoFollowSection={autoFollow}
            totalPages={pageSizes.length || docRecord.pageCount}
            currentPage={currentPage}
            activeQNo={activeQNo}
            spoilerMask={settings.spoilerMask}
            revealedKeys={revealedKeys}
            bookmarkedKeys={bookmarkedSet}
            showBookmarksOnly={showBookmarksOnly}
            bookmarkScope={bookmarkScope}
            pinnedPagesForSection={manualPins[activeSectionId] || []}
            calibration={calibration}
            selectionRole={selectionRole}
            isReparsing={isReparsing}
            onToggleAutoFollow={() => setAutoFollow((v) => !v)}
            onToggleSpoilerMask={() =>
              onUpdateSettings({ spoilerMask: !settings.spoilerMask })
            }
            onToggleRevealSingle={handleToggleRevealSingle}
            onToggleBookmark={handleToggleBookmark}
            onToggleBookmarksOnly={() => setShowBookmarksOnly((v) => !v)}
            onChangeBookmarkScope={setBookmarkScope}
            onClickAnswerRow={handleClickAnswerRow}
            onClickExplanation={handleClickExplanationRow}
            activeTargetKind={
              activeExplanationKey ? 'explanation' : activeQuestionKey ? 'question' : null
            }
            onPinAnswerPage={handlePinAnswerPage}
            onUnpinAnswerPage={handleUnpinAnswerPage}
            onStartSelectRole={handleStartSelectRole}
            onClearCalibrationRole={handleClearCalibrationRole}
            onReparseDocument={handleReparseDocument}
            onCollapsePane={() => setIsRightOpen(false)}
            questionPositionLabel={questionPositionLabel}
          />
        </div>
      )}

      {/* SLIM COLLAPSIBLE SIDE ACTION RAIL (Drag to reposition, 1-tap collapse for unobstructed reading) */}
      <div
        ref={sideDockRef}
        style={
          dockDragState
            ? { left: `${dockDragState.x}px`, top: `${dockDragState.y}px` }
            : {
                top: `clamp(calc(1.25rem + env(safe-area-inset-top, 0px)), calc(${sideDockYRatio * 100}% - 6.5rem), calc(100% - 21rem - env(safe-area-inset-bottom, 0px)))`,
              }
        }
        className={`fixed z-30 border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/88 backdrop-blur-md flex flex-col divide-y divide-[var(--border-subtle)]/45 select-none transition-[opacity,width] ${
          isSideDockCollapsed ? 'w-7 opacity-75 hover:opacity-100' : 'w-9 sm:w-10 opacity-95'
        } ${
          dockDragState
            ? ''
            : sideDockEdge === 'left'
            ? 'left-0 sm:left-3 border-l-0 sm:border-l'
            : 'right-0 sm:right-3 border-r-0 sm:border-r'
        }`}
        aria-label="Question Navigation Controls"
      >
        {isSideDockCollapsed ? (
          <button
            type="button"
            onClick={() => setIsSideDockCollapsed(false)}
            aria-label="Expand question controls"
            title="Show question controls"
            className="w-full h-11 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
          >
            {sideDockEdge === 'left' ? (
              <ChevronRight className="w-4 h-4" strokeWidth={2} />
            ) : (
              <ChevronLeft className="w-4 h-4" strokeWidth={2} />
            )}
          </button>
        ) : (
          <>
            {/* Compact Top Row: Drag handle + Collapse toggle */}
            <div className="flex items-stretch h-7">
              <div
                role="button"
                tabIndex={0}
                aria-label="Drag to reposition controls"
                title="Drag up/down or across to left/right side"
                onPointerDown={handleDockDragPointerDown}
                onPointerMove={handleDockDragPointerMove}
                onPointerUp={handleDockDragPointerUp}
                onPointerCancel={handleDockDragPointerUp}
                className="flex-1 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-grab active:cursor-grabbing touch-none"
              >
                <GripHorizontal className="w-3.5 h-3.5" strokeWidth={2} />
              </div>
              <button
                type="button"
                onClick={() => setIsSideDockCollapsed(true)}
                aria-label="Hide question controls"
                title="Collapse controls"
                className="w-4 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer"
              >
                {sideDockEdge === 'left' ? (
                  <ChevronLeft className="w-3 h-3" strokeWidth={2.2} />
                ) : (
                  <ChevronRight className="w-3 h-3" strokeWidth={2.2} />
                )}
              </button>
            </div>

            {/* Previous Question */}
            <button
              type="button"
              onClick={() => stepQuestion(-1)}
              disabled={!canPrevQuestion}
              aria-label="Previous question"
              title="Previous question (K / ↑)"
              className="w-full h-9 sm:h-10 flex items-center justify-center text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronUp className="w-4 h-4" strokeWidth={2} />
            </button>

            {/* Next Question */}
            <button
              type="button"
              onClick={() => stepQuestion(1)}
              disabled={!canNextQuestion}
              aria-label="Next question"
              title="Next question (J / ↓)"
              className="w-full h-9 sm:h-10 flex items-center justify-center text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronDown className="w-4 h-4" strokeWidth={2} />
            </button>

            {/* Reveal Answer */}
            <button
              type="button"
              onClick={toggleActiveQuestionReveal}
              aria-pressed={isActiveAnswerRevealed}
              aria-label={isActiveAnswerRevealed ? 'Hide revealed answer' : 'Reveal answer'}
              title={
                isActiveAnswerRevealed
                  ? 'Hide revealed answer in question box (R)'
                  : 'Reveal answer in question box (R)'
              }
              className={`w-full h-9 sm:h-10 flex items-center justify-center transition-colors cursor-pointer ${
                isActiveAnswerRevealed
                  ? 'bg-[var(--success)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              {isActiveAnswerRevealed ? (
                <EyeOff className="w-4 h-4" strokeWidth={2} />
              ) : (
                <Eye className="w-4 h-4" strokeWidth={2} />
              )}
            </button>

            {/* Bookmark Active Question */}
            <button
              type="button"
              onClick={toggleActiveQuestionBookmark}
              aria-pressed={isActiveBookmarked}
              aria-label={isActiveBookmarked ? 'Remove bookmark' : 'Bookmark question'}
              title={isActiveBookmarked ? 'Remove bookmark (B)' : 'Bookmark question (B)'}
              className={`w-full h-9 sm:h-10 flex items-center justify-center transition-colors cursor-pointer ${
                isActiveBookmarked
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              <Bookmark
                className={`w-3.5 h-3.5 ${isActiveBookmarked ? 'fill-current' : ''}`}
                strokeWidth={2}
              />
            </button>

            {/* Jump to Explanation / Back to Question */}
            <button
              type="button"
              onClick={toggleQuestionExplanation}
              disabled={allNavItems.length === 0 && !activeExplanationKey}
              aria-pressed={Boolean(activeExplanationKey)}
              aria-label={
                activeExplanationKey ? 'Back to question' : 'Jump to explanation'
              }
              title={
                activeExplanationKey
                  ? 'Back to question (E)'
                  : 'Jump to explanation (E)'
              }
              className={`w-full h-9 sm:h-10 flex items-center justify-center transition-colors disabled:opacity-35 disabled:pointer-events-none cursor-pointer ${
                activeExplanationKey
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              {activeExplanationKey ? (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-mono-tabular font-bold leading-none">
                  <CornerUpLeft className="w-2.5 h-2.5 shrink-0" strokeWidth={2.25} />
                  <span>Q</span>
                </span>
              ) : (
                <span className="text-[10px] font-mono-tabular font-semibold leading-none">
                  Exp
                </span>
              )}
            </button>
          </>
        )}
      </div>

      {/* BOTTOM-DOCKED SECTION SELECTOR BAR (flush edge-to-edge on mobile, flat borderless controls) */}
      <div
        className={`fixed bottom-[calc(2.5rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(3.125rem+env(safe-area-inset-bottom,0px))] left-0 right-0 sm:left-4 sm:right-4 z-30 pointer-events-none transition-[transform,opacity] duration-200 ease-out ${
          showFloatingToolbar ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'
        }`}
        aria-hidden={!showFloatingToolbar}
      >
        <div
          className={`mx-auto max-w-5xl border-t sm:border border-b-0 border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/96 backdrop-blur-md ${
            showFloatingToolbar ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {/* Active PDF Region Selection Banner (when calibrating TOC / Title / Key / Answer / Explanation) */}
          {selectionRole && (
            <div className="px-3 py-2 border-b border-[var(--accent)] bg-[var(--accent-soft)] flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--accent)] leading-snug">
                Drag on a PDF page to mark{' '}
                {selectionRole === 'toc'
                  ? 'Table of Contents'
                  : selectionRole === 'title'
                  ? 'a Section Title'
                  : selectionRole === 'answerKey'
                  ? 'an Answer Key Table'
                  : selectionRole === 'correctAnswer'
                  ? 'a Correct Answer Indicator'
                  : 'where Explanations start'}
                .
              </span>
              <button
                type="button"
                onClick={() => handleStartSelectRole(null)}
                className="h-8 px-2.5 border border-[var(--accent)] bg-[var(--bg-canvas)] text-xs font-semibold text-[var(--accent)] flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          )}

          {/* Contextual Annotation Tools Bar (only shown when enabled in Settings and in PDF mode) */}
          {settings.showAnnotationTools && readMode === 'pdf' && (
            <div className="h-10 px-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setTool('pan')}
                  aria-pressed={tool === 'pan'}
                  aria-label="Scroll and select questions"
                  title="Scroll & select questions (1)"
                  className={`w-9 h-8 flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
                    tool === 'pan'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={() => setTool('pen')}
                  aria-pressed={tool === 'pen'}
                  aria-label={stylusDetected ? 'Stylus connected — Freehand pen' : 'Freehand pen'}
                  title="Freehand pen (2)"
                  className={`w-9 h-8 flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
                    tool === 'pen'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  {stylusDetected ? (
                    <Pencil className="w-3.5 h-3.5" strokeWidth={2} />
                  ) : (
                    <PenTool className="w-3.5 h-3.5" strokeWidth={2} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setTool('highlighter')}
                  aria-pressed={tool === 'highlighter'}
                  aria-label="Highlighter"
                  title="Highlighter (3)"
                  className={`w-9 h-8 flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
                    tool === 'highlighter'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <Highlighter className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={() => setTool('eraser')}
                  aria-pressed={tool === 'eraser'}
                  aria-label="Stroke eraser"
                  title="Stroke eraser (4)"
                  className={`w-9 h-8 flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
                    tool === 'eraser'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
              </div>

              {(tool === 'pen' || tool === 'highlighter') && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {(tool === 'pen' ? PEN_COLORS : HIGHLIGHTER_COLORS).map((c) => {
                    const selected = (tool === 'pen' ? penColor : highlighterColor) === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() =>
                          tool === 'pen' ? setPenColor(c) : setHighlighterColor(c)
                        }
                        aria-label={`Select color ${c}`}
                        className={`w-5 h-5 border cursor-pointer transition-transform ${
                          selected
                            ? 'border-2 border-[var(--accent)] scale-110'
                            : 'border-[var(--border-strong)]/70'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    );
                  })}
                </div>
              )}

              {currentPageStrokeCount > 0 && (
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleUndoPageStroke}
                    title={`Undo last stroke on page ${currentPage}`}
                    aria-label="Undo last stroke"
                    className="w-8 h-8 flex items-center justify-center text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    onClick={handleClearPageStrokes}
                    title={`Clear all annotations on page ${currentPage}`}
                    aria-label="Clear page annotations"
                    className="w-8 h-8 flex items-center justify-center text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={2} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Main Section Selector Row (borderless flat controls separated by crisp hairlines) */}
          <div className="h-11 px-1 flex items-center justify-between gap-0.5">
            {/* Custom Chapter / Section Picker Trigger */}
            <button
              type="button"
              onClick={() =>
                setBottomSheetMode((prev) => (prev === 'sections' ? null : 'sections'))
              }
              aria-haspopup="dialog"
              aria-expanded={bottomSheetMode === 'sections'}
              aria-label={`Current chapter: ${activeSectionDisplayTitle}. Tap to switch chapters.`}
              className={`flex-1 min-w-0 h-9 px-2.5 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                bottomSheetMode === 'sections'
                  ? 'bg-[var(--accent-soft)]'
                  : 'hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[9.5px] font-mono-tabular font-semibold uppercase tracking-wider text-[var(--text-muted)] leading-none flex items-center gap-1.5 truncate">
                  {isShuffled && navItems.length > 0 ? (
                    <span className="text-[var(--accent)]">
                      Shuffle {activeNavIndex >= 0 ? activeNavIndex + 1 : 0}/{navItems.length}
                    </span>
                  ) : (
                    <>
                      <span className="text-[var(--accent)]">
                        Ch.{Math.max(1, activeSectionIdx + 1)}
                      </span>
                      <span>·</span>
                      <span>
                        p.{currentPage}/{pageSizes.length || docRecord.pageCount}
                      </span>
                    </>
                  )}
                </div>
                <div className="text-xs font-medium text-[var(--text-primary)] leading-tight truncate mt-0.5">
                  {activeSectionObj
                    ? activeSectionObj.title
                        .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
                        .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
                        .trim() || activeSectionObj.title
                    : 'Chapters'}
                </div>
              </div>
              <ChevronUp
                className={`w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                  bottomSheetMode === 'sections' ? 'rotate-180 text-[var(--accent)]' : ''
                }`}
                strokeWidth={2.2}
              />
            </button>

            <span className="w-px h-5 bg-[var(--border-subtle)]/65 shrink-0" aria-hidden="true" />

            {/* Primary Ghost Controls: Reader Mode (T), Quick Display Sheet, Merged Answer Key Icon */}
            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ readMode: readMode === 'reader' ? 'pdf' : 'reader' })
                }
                aria-pressed={readMode === 'reader'}
                aria-label={readMode === 'reader' ? 'Switch to PDF view' : 'Switch to Readable Text view'}
                title={
                  readMode === 'reader'
                    ? 'Reader Mode ON — tap for original PDF'
                    : 'Readable Text Mode (enlarged questions)'
                }
                className={`w-9 h-9 flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  readMode === 'reader'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <Type className="w-4 h-4" strokeWidth={2.1} />
              </button>

              <button
                type="button"
                onClick={() =>
                  setBottomSheetMode((prev) => (prev === 'display' ? null : 'display'))
                }
                aria-haspopup="dialog"
                aria-expanded={bottomSheetMode === 'display'}
                aria-label="Reading and display options"
                title="Crop, side-margin trim, page theme, spoiler mask & shuffle"
                className={`w-9 h-9 flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  bottomSheetMode === 'display'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4" strokeWidth={2} />
              </button>

              {/* Merged Answer Key Icon Button */}
              <button
                type="button"
                onClick={() => setIsRightOpen((v) => !v)}
                aria-expanded={isRightOpen}
                aria-label={isRightOpen ? 'Hide Answer Key' : 'Show Answer Key'}
                title={
                  isRightOpen
                    ? 'Hide Answer Key (H)'
                    : activeQNo
                    ? `Show Answer Key · Q${activeQNo} (H)`
                    : 'Show Answer Key (H)'
                }
                className={`h-9 min-w-[36px] px-2 flex items-center justify-center gap-1 transition-colors cursor-pointer shrink-0 ${
                  isRightOpen
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--accent)]'
                }`}
              >
                <KeyRound className="w-4 h-4 shrink-0" strokeWidth={2} />
                {activeQNo && (
                  <span className="text-[10.5px] font-mono-tabular font-semibold leading-none max-w-[38px] truncate">
                    Q{activeQNo}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Custom Searchable Chapter Picker & Quick Reading/Display Sheet */}
      <SectionPickerSheet
        isOpen={bottomSheetMode !== null}
        mode={bottomSheetMode ?? 'sections'}
        sections={sections}
        activeSectionId={activeSectionId}
        currentPage={currentPage}
        totalPages={pageSizes.length || docRecord.pageCount}
        readMode={readMode}
        readerFontSize={readerFontSize}
        applyThemeToDocument={settings.applyThemeToDocument}
        cropHeaderFooter={settings.cropHeaderFooter}
        cropSideMargins={cropSideMargins}
        spoilerMask={settings.spoilerMask}
        autoFollowSection={autoFollow}
        dimMediaInDarkMode={Boolean(settings.dimMediaInDarkMode)}
        isShuffled={isShuffled}
        canShuffle={documentQuestionItems.length > 0}
        onClose={() => setBottomSheetMode(null)}
        onSelectSection={(secId) => handleSelectSection(secId, true)}
        onChangeReadMode={(mode) => onUpdateSettings({ readMode: mode })}
        onChangeReaderFontSize={(size) => onUpdateSettings({ readerFontSize: size })}
        onToggleThemeDoc={() =>
          onUpdateSettings({ applyThemeToDocument: !settings.applyThemeToDocument })
        }
        onToggleCrop={() =>
          onUpdateSettings({ cropHeaderFooter: !settings.cropHeaderFooter })
        }
        onToggleCropSideMargins={() =>
          onUpdateSettings({ cropSideMargins: !cropSideMargins })
        }
        onToggleSpoilerMask={() =>
          onUpdateSettings({ spoilerMask: !settings.spoilerMask })
        }
        onToggleAutoFollow={() => setAutoFollow((v) => !v)}
        onToggleDimMedia={() =>
          onUpdateSettings({ dimMediaInDarkMode: !settings.dimMediaInDarkMode })
        }
        onToggleShuffle={handleToggleShuffle}
      />
    </div>
  );
};
