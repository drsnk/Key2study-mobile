import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { PdfDocumentProxy, PdfRenderTask } from '../lib/pdfjs';
import { suppressRasterWatermarksOnCanvas } from '../lib/watermarkRemover';
import { detectPageHorizontalBounds, HorizontalBounds } from '../lib/textReflow';
import {
  AnnotationStroke,
  AnnotationTool,
  ExplanationAnchor,
  QuestionAnchor,
  SelectionRole,
  StrokePoint,
} from '../types';

interface PdfPageCanvasProps {
  pdfDoc: PdfDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  shouldRender: boolean;
  questionsOnPage: QuestionAnchor[];
  explanationsOnPage?: ExplanationAnchor[];
  activeQuestionKey: string | null;
  bookmarkedKeys?: Set<string>;
  revealedInlineKeys?: Set<string>;
  flashHighlight: {
    page: number;
    qNo: string;
    kind?: 'question' | 'explanation';
    nonce: number;
  } | null;
  strokes: AnnotationStroke[];
  tool: AnnotationTool;
  penColor: string;
  highlighterColor: string;
  pencilInstantInk: boolean;
  stylusDetected?: boolean;
  suppressRasterWatermarks?: boolean;
  cropHeaderFooter?: boolean;
  cropSideMargins?: boolean;
  cropTopFrac?: number;
  cropBottomFrac?: number;
  isFirstPage?: boolean;
  isLastPage?: boolean;
  allowHorizontalScroll?: boolean;
  selectionRole?: SelectionRole | null;
  onSelectQuestion: (anchor: QuestionAnchor) => void;
  onSelectRevealedAnswer?: (anchor: QuestionAnchor) => void;
  onStylusDetected?: () => void;
  onUpdateStrokes: (pageNumber: number, nextStrokes: AnnotationStroke[]) => void;
  onPageDimensions?: (pageNumber: number, naturalWidth: number, naturalHeight: number) => void;
  onRegionSelected?: (
    pageNumber: number,
    box: { x0: number; y0: number; x1: number; y1: number }
  ) => void;
}

function drawStrokesOnContext(
  ctx: CanvasRenderingContext2D,
  strokes: AnnotationStroke[],
  width: number,
  height: number,
  scale: number
) {
  ctx.clearRect(0, 0, width, height);
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.save();
    ctx.lineCap = stroke.tool === 'highlighter' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;

    if (stroke.tool === 'highlighter') {
      ctx.globalAlpha = 0.34;
      ctx.globalCompositeOperation = 'multiply';
    } else {
      ctx.globalAlpha = 0.92;
      ctx.globalCompositeOperation = 'source-over';
    }

    const pts = stroke.points;
    if (pts.length === 1) {
      const p = pts[0];
      ctx.fillStyle = stroke.color;
      ctx.beginPath();
      const r = (stroke.width * scale * (0.6 + p.pressure * 0.6)) / 2;
      ctx.arc(p.x * width, p.y * height, Math.max(1, r), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    if (stroke.tool === 'highlighter') {
      ctx.lineWidth = stroke.width * scale;
      ctx.beginPath();
      ctx.moveTo(pts[0].x * width, pts[0].y * height);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x * width, pts[i].y * height);
      }
      ctx.stroke();
    } else {
      // Pressure-aware variable-width pen rendering (Apple Pencil & touch)
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const avgPressure = (p0.pressure + p1.pressure) / 2;
        ctx.lineWidth = Math.max(1, stroke.width * scale * (0.55 + avgPressure * 0.75));
        ctx.beginPath();
        ctx.moveTo(p0.x * width, p0.y * height);
        ctx.lineTo(p1.x * width, p1.y * height);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

function pointNearStroke(
  nx: number,
  ny: number,
  stroke: AnnotationStroke,
  thresholdNorm: number
): boolean {
  for (const pt of stroke.points) {
    const dx = pt.x - nx;
    const dy = pt.y - ny;
    if (dx * dx + dy * dy <= thresholdNorm * thresholdNorm) {
      return true;
    }
  }
  return false;
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    width,
    height,
    scale,
    shouldRender,
    questionsOnPage,
    explanationsOnPage = [],
    activeQuestionKey,
    bookmarkedKeys,
    revealedInlineKeys,
    flashHighlight,
    strokes,
    tool,
    penColor,
    highlighterColor,
    pencilInstantInk,
    stylusDetected = false,
    suppressRasterWatermarks = false,
    cropHeaderFooter = false,
    cropSideMargins = true,
    cropTopFrac = 0,
    cropBottomFrac = 0,
    isFirstPage = false,
    isLastPage = false,
    selectionRole = null,
    onSelectQuestion,
    onSelectRevealedAnswer,
    onStylusDetected,
    onUpdateStrokes,
    onPageDimensions,
    onRegionSelected,
  }) => {
    const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const renderTaskRef = useRef<PdfRenderTask | null>(null);
    const activeStrokeRef = useRef<AnnotationStroke | null>(null);
    const activePointerIdRef = useRef<number | null>(null);
    const activePenPointerIdRef = useRef<number | null>(null);
    const penTouchActionTimerRef = useRef<number | null>(null);
    const strokesRef = useRef<AnnotationStroke[]>(strokes);
    strokesRef.current = strokes;

    // Auto-detected blank left/right PDF margin fractions so text fills phone width sharply
    const [sideBounds, setSideBounds] = useState<HorizontalBounds>({ leftFrac: 0, rightFrac: 0 });
    const detectedSideBoundsRef = useRef<boolean>(false);

    useEffect(() => {
      detectedSideBoundsRef.current = false;
      setSideBounds({ leftFrac: 0, rightFrac: 0 });
    }, [pdfDoc, pageNumber]);

    const effectiveSideActive = cropHeaderFooter && cropSideMargins;
    const visibleXFrac = effectiveSideActive
      ? Math.max(0.72, 1 - sideBounds.leftFrac - sideBounds.rightFrac)
      : 1;
    const innerWidth = Math.max(1, Math.floor(width / visibleXFrac));
    const innerHeight = Math.max(1, Math.floor(height / visibleXFrac));
    const renderScale = scale / visibleXFrac;

    // Temporary drag rectangle while user selects a PDF section role (Contents, Title, Answer Key, Explanation)
    const [dragRect, setDragRect] = useState<{
      x0: number;
      y0: number;
      x1: number;
      y1: number;
    } | null>(null);
    const dragPointerIdRef = useRef<number | null>(null);

    const lastRenderedScaleRef = useRef<number>(0);

    // Free GPU canvas backing store only on unmount
    useEffect(() => {
      return () => {
        const c = pdfCanvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
      };
    }, []);

    // Virtualized PDF.js Canvas Rendering: only renders when within visible ± 2 buffer pages.
    // Double-buffers via an offscreen canvas so zooming in/out scales the existing frame smoothly
    // with zero white flash or layout jump, then atomically swaps in the sharp hi-DPI render.
    useEffect(() => {
      if (!shouldRender) {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore cancellation errors
          }
          renderTaskRef.current = null;
        }
        lastRenderedScaleRef.current = 0;
        const c = pdfCanvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
        return;
      }

      let cancelled = false;
      let timerId: number | null = null;
      let offscreen: HTMLCanvasElement | null = null;

      const render = async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const canvas = pdfCanvasRef.current;
          if (!canvas) return;

          // Report exact natural dimensions in case pages mix portrait/landscape orientations
          const baseViewport = page.getViewport({ scale: 1.0 });
          onPageDimensions?.(pageNumber, baseViewport.width, baseViewport.height);

          let activeBounds = sideBounds;
          if (cropHeaderFooter && cropSideMargins && !detectedSideBoundsRef.current) {
            detectedSideBoundsRef.current = true;
            const detected = await detectPageHorizontalBounds(
              page,
              baseViewport.width,
              baseViewport.height,
              cropTopFrac,
              cropBottomFrac
            );
            if (!cancelled) {
              activeBounds = detected;
              setSideBounds(detected);
            }
          }

          const localSideActive = cropHeaderFooter && cropSideMargins;
          const localVisibleXFrac = localSideActive
            ? Math.max(0.72, 1 - activeBounds.leftFrac - activeBounds.rightFrac)
            : 1;
          const targetRenderScale = scale / localVisibleXFrac;

          // Cap DPR at 2 and total canvas area at 4 MP so iPadOS Safari never blanks pages under RAM pressure
          const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
          const viewport = page.getViewport({ scale: targetRenderScale });
          const maxAreaPx = 4_000_000;
          const rawArea = Math.max(1, viewport.width * viewport.height * rawDpr * rawDpr);
          const areaScale = rawArea > maxAreaPx ? Math.sqrt(maxAreaPx / rawArea) : 1;
          const dpr = Math.max(0.75, rawDpr * areaScale);
          const targetW = Math.max(1, Math.floor(viewport.width * dpr));
          const targetH = Math.max(1, Math.floor(viewport.height * dpr));

          // Render into offscreen canvas so the visible canvas never clears white during zoom
          offscreen = document.createElement('canvas');
          offscreen.width = targetW;
          offscreen.height = targetH;
          const offCtx = offscreen.getContext('2d', { alpha: false });
          if (!offCtx) return;

          offCtx.fillStyle = '#ffffff';
          offCtx.fillRect(0, 0, targetW, targetH);

          const task = page.render({
            canvasContext: offCtx,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          renderTaskRef.current = task;
          await task.promise;
          if (cancelled) return;

          if (suppressRasterWatermarks) {
            suppressRasterWatermarksOnCanvas(offscreen);
          }

          const liveCanvas = pdfCanvasRef.current;
          if (liveCanvas && !cancelled) {
            if (liveCanvas.width !== targetW || liveCanvas.height !== targetH) {
              liveCanvas.width = targetW;
              liveCanvas.height = targetH;
            }
            const liveCtx = liveCanvas.getContext('2d', { alpha: false });
            if (liveCtx) {
              liveCtx.drawImage(offscreen, 0, 0);
            }
            lastRenderedScaleRef.current = targetRenderScale;
          }

          if (renderTaskRef.current === task) {
            renderTaskRef.current = null;
          }
        } catch (err) {
          // Ignore RenderingCancelledException on fast scrolls/pinches
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.toLowerCase().includes('cancel')) {
            console.warn(`Page ${pageNumber} render error:`, err);
          }
        } finally {
          if (offscreen) {
            offscreen.width = 0;
            offscreen.height = 0;
            offscreen = null;
          }
        }
      };

      // If this page already has a sharp frame and only zoom changed, coalesce rapid pinch frames
      const isZoomRescale =
        lastRenderedScaleRef.current > 0 && lastRenderedScaleRef.current !== renderScale;
      if (isZoomRescale) {
        timerId = window.setTimeout(render, 70);
      } else {
        render();
      }

      return () => {
        cancelled = true;
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }
      };
    }, [
      pdfDoc,
      pageNumber,
      scale,
      renderScale,
      shouldRender,
      suppressRasterWatermarks,
      cropHeaderFooter,
      cropSideMargins,
      cropTopFrac,
      cropBottomFrac,
      sideBounds,
    ]);

    // Redraw annotation strokes whenever strokes or dimensions change
    const redrawInk = useCallback(
      (extraStroke?: AnnotationStroke | null) => {
        const canvas = inkCanvasRef.current;
        if (!canvas || !shouldRender) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = Math.max(1, Math.floor(innerWidth * dpr));
        const targetH = Math.max(1, Math.floor(innerHeight * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.save();
        ctx.scale(dpr, dpr);
        const list = extraStroke ? [...strokesRef.current, extraStroke] : strokesRef.current;
        drawStrokesOnContext(ctx, list, innerWidth, innerHeight, renderScale);
        ctx.restore();
      },
      [shouldRender, innerWidth, innerHeight, renderScale]
    );

    useEffect(() => {
      redrawInk(activeStrokeRef.current);
    }, [strokes, redrawInk]);

    // When a stylus is connected/detected (and Stylus Mode is enabled), fingers strictly
    // scroll, pan, and pinch-to-zoom (never ink/erase) with palm rejection. When disconnected,
    // the pen/highlighter/eraser tools work normally with fingers or mouse too.
    const fingerScrollOnly = pencilInstantInk && stylusDetected;
    const isInkInteractive = tool !== 'pan';

    // Lock native touch-action to vertical pan ('pan-y') at EVERY zoom level so pages
    // scroll 100% natively on iPadOS & Android with ZERO left-right wobble.
    // Two-finger pinch-zoom and intentional horizontal pan when zoomed in are handled by ReaderView.
    const pageScrollTouchAction = 'pan-y';
    const defaultCanvasTouchAction =
      isInkInteractive && !fingerScrollOnly ? 'none' : pageScrollTouchAction;

    const restoreTouchActionNow = useCallback(() => {
      if (penTouchActionTimerRef.current !== null) {
        window.clearTimeout(penTouchActionTimerRef.current);
        penTouchActionTimerRef.current = null;
      }
      const canvas = inkCanvasRef.current;
      if (canvas && activePenPointerIdRef.current === null) {
        canvas.style.touchAction = defaultCanvasTouchAction;
      }
    }, [defaultCanvasTouchAction]);

    const engagePenTouchAction = useCallback(
      (autoRestoreMs?: number) => {
        if (penTouchActionTimerRef.current !== null) {
          window.clearTimeout(penTouchActionTimerRef.current);
          penTouchActionTimerRef.current = null;
        }
        const canvas = inkCanvasRef.current;
        if (canvas) {
          canvas.style.touchAction = 'none';
        }
        if (autoRestoreMs && autoRestoreMs > 0) {
          penTouchActionTimerRef.current = window.setTimeout(() => {
            penTouchActionTimerRef.current = null;
            const c = inkCanvasRef.current;
            if (c && activePenPointerIdRef.current === null) {
              c.style.touchAction = defaultCanvasTouchAction;
            }
          }, autoRestoreMs);
        }
      },
      [defaultCanvasTouchAction]
    );

    useEffect(() => {
      const canvas = inkCanvasRef.current;
      if (canvas && activePenPointerIdRef.current === null) {
        canvas.style.touchAction = defaultCanvasTouchAction;
      }
      return () => {
        if (penTouchActionTimerRef.current !== null) {
          window.clearTimeout(penTouchActionTimerRef.current);
          penTouchActionTimerRef.current = null;
        }
      };
    }, [defaultCanvasTouchAction]);

    // On iPadOS Safari & Android tablets, NEVER call preventDefault() on normal finger touches.
    // Only prevent native scroll for stylus touches or a palm resting simultaneously while writing.
    useEffect(() => {
      const canvas = inkCanvasRef.current;
      if (!canvas || !shouldRender) return;

      const handleStylusTouch = (e: TouchEvent) => {
        let isStylus = false;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i] as Touch & { touchType?: string };
          if (t.touchType === 'stylus') {
            isStylus = true;
            break;
          }
        }
        if (!isStylus) {
          for (let i = 0; i < e.touches.length; i++) {
            const t = e.touches[i] as Touch & { touchType?: string };
            if (t.touchType === 'stylus') {
              isStylus = true;
              break;
            }
          }
        }

        if (isStylus) {
          engagePenTouchAction(250);
          onStylusDetected?.();
          e.preventDefault();
          return;
        }

        // Palm rejection ONLY while the stylus tip is actively drawing right now
        if (activePenPointerIdRef.current !== null) {
          e.preventDefault();
          return;
        }

        // Normal finger touch: ensure touch-action is never stuck on 'none'
        if (fingerScrollOnly && canvas.style.touchAction !== pageScrollTouchAction) {
          restoreTouchActionNow();
        }
      };

      canvas.addEventListener('touchstart', handleStylusTouch, { passive: false });
      canvas.addEventListener('touchmove', handleStylusTouch, { passive: false });
      return () => {
        canvas.removeEventListener('touchstart', handleStylusTouch);
        canvas.removeEventListener('touchmove', handleStylusTouch);
      };
    }, [
      shouldRender,
      fingerScrollOnly,
      pageScrollTouchAction,
      engagePenTouchAction,
      restoreTouchActionNow,
      onStylusDetected,
    ]);

    // Pointer Events for Apple Pencil, Android Stylus (S Pen / USI), Touch, and Mouse Annotation
    const getEffectiveTool = (e: React.PointerEvent<HTMLCanvasElement>): AnnotationTool => {
      if (e.pointerType === 'pen') {
        onStylusDetected?.();
        // Stylus automatically draws immediately even on first detection
        return tool !== 'pan' ? tool : 'pen';
      }
      if (e.pointerType === 'touch') {
        // When Stylus Mode is active (or while stylus is actively down), fingers ONLY scroll/pan/zoom
        if (fingerScrollOnly || activePenPointerIdRef.current !== null) {
          return 'pan';
        }
        return tool;
      }
      // Mouse / trackpad
      return tool;
    };

    const getNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
      return { x, y, pressure };
    };

    const handlePointerEnter = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === 'pen') {
        engagePenTouchAction(200);
        onStylusDetected?.();
      }
    };

    const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === 'pen' && activePenPointerIdRef.current === null) {
        restoreTouchActionNow();
      }
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === 'touch' && fingerScrollOnly) {
        restoreTouchActionNow();
        return;
      }

      const effectiveTool = getEffectiveTool(e);
      if (effectiveTool === 'pan') return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      if (e.pointerType === 'pen') {
        activePenPointerIdRef.current = e.pointerId;
        engagePenTouchAction();
      }

      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      activePointerIdRef.current = e.pointerId;

      const pt = getNormalizedPoint(e);

      if (effectiveTool === 'eraser') {
        const filtered = strokesRef.current.filter((s) => !pointNearStroke(pt.x, pt.y, s, 0.025));
        if (filtered.length !== strokesRef.current.length) {
          onUpdateStrokes(pageNumber, filtered);
        }
        return;
      }

      const newStroke: AnnotationStroke = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tool: effectiveTool,
        color: effectiveTool === 'highlighter' ? highlighterColor : penColor,
        width: effectiveTool === 'highlighter' ? 16 : 2.4,
        points: [pt],
      };
      activeStrokeRef.current = newStroke;
      redrawInk(newStroke);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Automatically detect hovering Android S Pen / Apple Pencil Hover before touchdown
      if (e.pointerType === 'pen' && activePointerIdRef.current !== e.pointerId) {
        engagePenTouchAction(200);
        onStylusDetected?.();
        return;
      }
      if (activePointerIdRef.current !== e.pointerId) return;
      const effectiveTool = getEffectiveTool(e);
      if (effectiveTool === 'pan') return;

      e.preventDefault();
      const pt = getNormalizedPoint(e);

      if (effectiveTool === 'eraser') {
        const filtered = strokesRef.current.filter((s) => !pointNearStroke(pt.x, pt.y, s, 0.025));
        if (filtered.length !== strokesRef.current.length) {
          onUpdateStrokes(pageNumber, filtered);
        }
        return;
      }

      const curr = activeStrokeRef.current;
      if (!curr) return;
      const last = curr.points[curr.points.length - 1];
      const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
      if (dist < 0.0025) return; // Decimate redundant micro-points for compact IndexedDB storage

      curr.points.push(pt);
      redrawInk(curr);
    };

    const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === 'pen' || activePenPointerIdRef.current === e.pointerId) {
        activePenPointerIdRef.current = null;
        restoreTouchActionNow();
      }
      if (activePointerIdRef.current !== e.pointerId) return;
      activePointerIdRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const curr = activeStrokeRef.current;
      if (curr) {
        activeStrokeRef.current = null;
        onUpdateStrokes(pageNumber, [...strokesRef.current, curr]);
      }
    };

    const topFrac = cropHeaderFooter ? Math.max(0, Math.min(0.25, cropTopFrac)) : 0;
    const bottomFrac = cropHeaderFooter ? Math.max(0, Math.min(0.25, cropBottomFrac)) : 0;
    const visibleFrac = Math.max(0.5, 1 - topFrac - bottomFrac);
    const croppedHeightPx = Math.max(1, Math.floor(innerHeight * visibleFrac));
    const topCropPx = Math.round(topFrac * innerHeight);
    const leftCropPx = effectiveSideActive ? Math.round(sideBounds.leftFrac * innerWidth) : 0;

    return (
      <div
        data-page-number={pageNumber}
        className={`relative mx-auto overflow-hidden bg-[var(--bg-pdf-page)] select-none shrink-0 ${
          cropHeaderFooter
            ? `border-x-0 sm:border-x border-[var(--border-subtle)] ${isFirstPage ? 'border-t' : ''} ${
                isLastPage ? 'border-b mb-2 sm:mb-4' : 'mb-0'
              }`
            : 'mb-1.5 sm:mb-3 border-y sm:border border-[var(--border-subtle)]'
        }`}
        style={{
          width: `${Math.floor(width)}px`,
          height: `${croppedHeightPx}px`,
          touchAction: pageScrollTouchAction,
        }}
      >
        {shouldRender ? (
          <>
          <div
            className="relative"
            style={{
              width: `${innerWidth}px`,
              height: `${innerHeight}px`,
              marginTop: cropHeaderFooter ? `-${topCropPx}px` : undefined,
              marginLeft: leftCropPx > 0 ? `-${leftCropPx}px` : undefined,
            }}
          >
            {/* Rendered PDF Page Canvas */}
            <canvas
              ref={pdfCanvasRef}
              className="pdf-page-canvas block w-full h-full pointer-events-none"
            />

            {/* Annotation Ink & Highlighter Overlay Canvas */}
            <canvas
              ref={inkCanvasRef}
              onPointerEnter={handlePointerEnter}
              onPointerLeave={handlePointerLeave}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishPointer}
              onPointerCancel={finishPointer}
              onLostPointerCapture={finishPointer}
              style={{
                touchAction: defaultCanvasTouchAction,
              }}
              className={`absolute inset-0 w-full h-full z-10 ${
                isInkInteractive
                  ? tool === 'eraser'
                    ? 'cursor-cell'
                    : 'cursor-crosshair'
                  : ''
              }`}
            />

            {/* Question Highlight Flashes */}
            {questionsOnPage.map((q) => {
              const qKey = `${pageNumber}:${q.qNo}`;
              const isFlashing =
                flashHighlight?.page === pageNumber &&
                flashHighlight.qNo === q.qNo &&
                (flashHighlight.kind ?? 'question') === 'question';
              if (!isFlashing) return null;
              const rawTopPx = Math.max(0, q.yNorm * innerHeight);
              const heightPx = Math.max(36, q.heightNorm * innerHeight);

              return (
                <div
                  key={`flash-q-${qKey}-${flashHighlight.nonce}`}
                  className="absolute left-2 right-2 z-20 pointer-events-none border-2 border-[var(--highlight-border)] bg-[var(--highlight-flash)] animate-question-flash"
                  style={{
                    top: `${rawTopPx}px`,
                    height: `${Math.max(24, Math.min(innerHeight - rawTopPx - 4, heightPx))}px`,
                  }}
                />
              );
            })}

            {/* Explanation Highlight Flash (triggered from Answer Key Exp button or E shortcut) */}
            {explanationsOnPage.map((exp) => {
              const expKey = `${pageNumber}:${exp.qNo}`;
              const isFlashing =
                flashHighlight?.page === pageNumber &&
                flashHighlight.qNo === exp.qNo &&
                flashHighlight.kind === 'explanation';
              if (!isFlashing) return null;

              const topPx = Math.max(0, exp.yNorm * innerHeight);
              const heightPx = Math.max(40, exp.heightNorm * innerHeight);

              return (
                <div
                  key={`flash-e-${expKey}-${flashHighlight.nonce}`}
                  className="absolute left-2 right-2 z-20 pointer-events-none border-2 border-[var(--highlight-border)] bg-[var(--highlight-flash)] animate-question-flash"
                  style={{
                    top: `${topPx}px`,
                    height: `${Math.max(24, Math.min(innerHeight - topPx - 4, heightPx))}px`,
                  }}
                />
              );
            })}

            {/* Non-intrusive PDF Region Selection Layer (mounted ONLY while picking TOC / Title / Answer Key / Explanation) */}
            {selectionRole && (
              <div
                onPointerDown={(e) => {
                  if (e.button !== 0 && e.pointerType === 'mouse') return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragPointerIdRef.current = e.pointerId;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect({ x0: x, y0: y, x1: x, y1: y });
                }}
                onPointerMove={(e) => {
                  if (dragPointerIdRef.current !== e.pointerId) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect((prev) => (prev ? { ...prev, x1: x, y1: y } : null));
                }}
                onPointerUp={(e) => {
                  if (dragPointerIdRef.current !== e.pointerId) return;
                  dragPointerIdRef.current = null;
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect((prev) => {
                    if (prev) {
                      onRegionSelected?.(pageNumber, {
                        x0: prev.x0,
                        y0: prev.y0,
                        x1: x,
                        y1: y,
                      });
                    }
                    return null;
                  });
                }}
                onPointerCancel={() => {
                  dragPointerIdRef.current = null;
                  setDragRect(null);
                }}
                className="absolute inset-0 z-30 cursor-crosshair touch-none"
              >
                {dragRect && (
                  <div
                    className="absolute border-2 border-[var(--accent)] bg-[var(--highlight-flash)] pointer-events-none"
                    style={{
                      left: `${Math.min(dragRect.x0, dragRect.x1) * 100}%`,
                      top: `${Math.min(dragRect.y0, dragRect.y1) * 100}%`,
                      width: `${Math.max(0.5, Math.abs(dragRect.x1 - dragRect.x0) * 100)}%`,
                      height: `${Math.max(0.5, Math.abs(dragRect.y1 - dragRect.y0) * 100)}%`,
                    }}
                  />
                )}
              </div>
            )}
          </div>

          {/* Clickable left-edge compact question badges (stay pinned to visible left edge even when side margins are cropped) */}
          {tool === 'pan' &&
            !selectionRole &&
            questionsOnPage.map((q) => {
              const qKey = `${pageNumber}:${q.qNo}`;
              const bookmarkSecId = q.linkedAnswerSectionId ?? q.sectionId ?? '';
              const compositeKey = `${bookmarkSecId}:${q.numericNo}`;
              const isBookmarked =
                Boolean(bookmarkSecId && bookmarkedKeys?.has(compositeKey));
              const isInlineRevealed = Boolean(revealedInlineKeys?.has(compositeKey));
              const isActive = activeQuestionKey === qKey;
              const rawTopPx = q.yNorm * innerHeight - (cropHeaderFooter ? topCropPx : 0);
              const badgeTopPx = Math.max(2, Math.min(croppedHeightPx - 24, rawTopPx));

              return (
                <button
                  key={`badge-${qKey}`}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isInlineRevealed && onSelectRevealedAnswer) {
                      onSelectRevealedAnswer(q);
                    } else {
                      onSelectQuestion(q);
                    }
                  }}
                  title={
                    isInlineRevealed
                      ? q.linkedAnswer
                        ? `Q.${q.qNo}: ${q.linkedAnswer} · Tap for explanation`
                        : `Q.${q.qNo} · Tap for explanation`
                      : isBookmarked
                      ? `Bookmarked · Select Q.${q.qNo}`
                      : `Select Q.${q.qNo}`
                  }
                  style={{ top: `${badgeTopPx}px` }}
                  className={`absolute left-0.5 z-20 min-w-[26px] h-[22px] sm:min-w-[30px] sm:h-[24px] px-1 text-[9.5px] sm:text-[10.5px] font-mono-tabular font-semibold leading-none tracking-tight border transition-colors cursor-pointer inline-flex items-center justify-center gap-0.5 after:content-[''] after:absolute after:-inset-2 ${
                    isInlineRevealed
                      ? `bg-[var(--success)] text-[var(--accent-fg)] border-[var(--success)] ${
                          isActive ? 'outline-2 outline-[var(--accent)] -outline-offset-2' : ''
                        }`
                      : isActive
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                      : isBookmarked
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]'
                      : 'bg-[var(--bg-canvas)]/95 text-[var(--text-primary)] border-[var(--border-strong)]/60 hover:border-[var(--accent)] hover:text-[var(--accent)]'
                  }`}
                >
                  {isBookmarked && (
                    <Bookmark className="w-2 h-2 fill-current shrink-0" aria-hidden="true" />
                  )}
                  <span className="max-w-[72px] truncate">
                    {isInlineRevealed ? q.linkedAnswer || '—' : `Q${q.qNo}`}
                  </span>
                </button>
              );
            })}
          </>
        ) : (
          /* Off-screen lightweight placeholder while canvas is destroyed to conserve iPadOS RAM */
          <div className="w-full h-full flex items-center justify-center bg-[var(--bg-surface)] text-xs font-mono-tabular text-[var(--text-muted)]">
            Page {pageNumber}
          </div>
        )}
      </div>
    );
  }
);

PdfPageCanvas.displayName = 'PdfPageCanvas';
