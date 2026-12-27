import React, { useEffect, useRef, useState } from 'react';
import { Contrast, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { PdfDocumentProxy, PdfRenderTask } from '../lib/pdfjs';
import { ReflowPdfSlice } from '../lib/textReflow';

interface ImageLightboxProps {
  pdfDoc: PdfDocumentProxy;
  slice: ReflowPdfSlice;
  initialInvert?: boolean;
  onClose: () => void;
}

/**
 * Full-screen pinch-to-zoom & pan lightbox for embedded medical diagrams, audiograms,
 * X-rays, and tables cropped from PDF pages in Reader Mode or Quiz Mode.
 */
export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  pdfDoc,
  slice,
  initialInvert = false,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [invert, setInvert] = useState(initialInvert);

  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const lastTapRef = useRef<number>(0);

  // Lock Escape key to dismiss cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Render crisp high-resolution crop (up to 3.5x scale, capped for mobile RAM)
  useEffect(() => {
    let cancelled = false;
    let task: PdfRenderTask | null = null;
    let offscreen: HTMLCanvasElement | null = null;

    const renderHighRes = async () => {
      try {
        const page = await pdfDoc.getPage(slice.page);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseVp = page.getViewport({ scale: 1.0 });
        const xSpan = Math.max(0.25, Math.min(1, slice.x1Norm - slice.x0Norm));
        const targetW = Math.min(1600, Math.max(900, window.innerWidth * 2));
        const scale = Math.min(3.5, targetW / (baseVp.width * xSpan));
        const vp = page.getViewport({ scale });

        offscreen = document.createElement('canvas');
        offscreen.width = Math.max(1, Math.floor(vp.width));
        offscreen.height = Math.max(1, Math.floor(vp.height));
        const offCtx = offscreen.getContext('2d', { alpha: false });
        if (!offCtx) return;
        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

        task = page.render({ canvasContext: offCtx, viewport: vp });
        await task.promise;
        if (cancelled) return;

        const cropX = Math.max(0, Math.floor(slice.x0Norm * offscreen.width));
        const cropW = Math.max(1, Math.min(offscreen.width - cropX, Math.floor(xSpan * offscreen.width)));
        const cropY = Math.max(0, Math.floor(slice.y0Norm * offscreen.height));
        const ySpan = Math.max(0.03, slice.y1Norm - slice.y0Norm);
        const cropH = Math.max(1, Math.min(offscreen.height - cropY, Math.ceil(ySpan * offscreen.height)));

        canvas.width = cropW;
        canvas.height = cropH;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.drawImage(offscreen, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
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

    renderHighRes();
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, slice.page, slice.x0Norm, slice.y0Norm, slice.x1Norm, slice.y1Norm]);

  const clampZoom = (z: number) => Math.max(1, Math.min(4.5, Number(z.toFixed(2))));

  const handleReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = { startDist: Math.hypot(dx, dy) || 1, startZoom: zoom };
      dragRef.current = null;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapRef.current < 280) {
        if (zoom > 1.2) handleReset();
        else setZoom(2.2);
        lastTapRef.current = 0;
        return;
      }
      lastTapRef.current = now;
      if (zoom > 1.05) {
        dragRef.current = {
          startX: e.touches[0].clientX,
          startY: e.touches[0].clientY,
          origX: pan.x,
          origY: pan.y,
        };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const next = clampZoom((dist / pinchRef.current.startDist) * pinchRef.current.startZoom);
      setZoom(next);
      if (next <= 1.02) setPan({ x: 0, y: 0 });
    } else if (e.touches.length === 1 && dragRef.current) {
      const dx = e.touches[0].clientX - dragRef.current.startX;
      const dy = e.touches[0].clientY - dragRef.current.startY;
      setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current = null;
    dragRef.current = null;
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/95 flex flex-col select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Zoomable diagram viewer"
    >
      {/* Top Toolbar */}
      <div className="shrink-0 pt-[env(safe-area-inset-top,0px)] border-b border-white/15 bg-black/80 px-3">
        <div className="h-12 flex items-center justify-between gap-2 text-white">
          <span className="text-xs font-mono-tabular text-white/80">
            Page {slice.page} · {Math.round(zoom * 100)}%
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const next = clampZoom(zoom - 0.5);
                setZoom(next);
                if (next <= 1.02) setPan({ x: 0, y: 0 });
              }}
              aria-label="Zoom out"
              className="w-9 h-9 border border-white/20 flex items-center justify-center hover:bg-white/10 cursor-pointer"
            >
              <Minus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(clampZoom(zoom + 0.5))}
              aria-label="Zoom in"
              className="w-9 h-9 border border-white/20 flex items-center justify-center hover:bg-white/10 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset zoom"
              className="w-9 h-9 border border-white/20 flex items-center justify-center hover:bg-white/10 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setInvert((v) => !v)}
              aria-label="Invert colors"
              title="Invert colors"
              className={`w-9 h-9 border flex items-center justify-center cursor-pointer ${
                invert ? 'border-sky-400 bg-sky-500/25 text-sky-300' : 'border-white/20 hover:bg-white/10'
              }`}
            >
              <Contrast className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close diagram"
              className="w-9 h-9 ml-1 border border-white/30 bg-white/10 flex items-center justify-center hover:bg-white/20 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Zoom Stage */}
      <div
        className="flex-1 min-h-0 flex items-center justify-center overflow-hidden p-3 touch-none"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget && zoom <= 1.05) onClose();
        }}
      >
        <div
          className="bg-white transition-transform duration-75"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          }}
        >
          <canvas
            ref={canvasRef}
            style={
              invert ? { filter: 'invert(0.9) hue-rotate(180deg) brightness(0.95)' } : undefined
            }
            className={`block max-w-[96vw] max-h-[80vh] w-auto h-auto transition-opacity ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </div>
      </div>

      <div className="shrink-0 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] pt-1.5 text-center text-[11px] font-mono-tabular text-white/55">
        Pinch or double-tap to zoom · tap outside to close
      </div>
    </div>
  );
};
