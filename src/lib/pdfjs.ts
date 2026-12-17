// Lightweight typed wrapper around PDF.js loaded from CDN (with jsDelivr fallback)

export interface PdfViewport {
  width: number;
  height: number;
  scale: number;
  transform: number[];
}

export interface PdfTextItem {
  str: string;
  dir?: string;
  width: number;
  height: number;
  transform: [number, number, number, number, number, number];
  fontName: string;
  hasEOL?: boolean;
}

export interface PdfTextContent {
  items: PdfTextItem[];
  styles: Record<string, { fontFamily?: string; ascent?: number; descent?: number }>;
}

export interface PdfRenderTask {
  promise: Promise<void>;
  cancel: () => void;
}

export interface PdfPageProxy {
  pageNumber: number;
  getViewport: (params: { scale: number; rotation?: number }) => PdfViewport;
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewport;
    transform?: number[];
  }) => PdfRenderTask;
  getTextContent: () => Promise<PdfTextContent>;
  cleanup: () => void;
}

export interface PdfOutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items?: PdfOutlineItem[];
}

export interface PdfDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
  getOutline: () => Promise<PdfOutlineItem[] | null>;
  getDestination: (dest: string) => Promise<unknown[] | null>;
  getPageIndex: (ref: unknown) => Promise<number>;
  destroy: () => Promise<void>;
}

export interface PdfJsLib {
  GlobalWorkerOptions: {
    workerSrc: string;
  };
  getDocument: (src: {
    data?: Uint8Array;
    url?: string;
    cMapUrl?: string;
    cMapPacked?: boolean;
    disableAutoFetch?: boolean;
    disableStream?: boolean;
  }) => {
    promise: Promise<PdfDocumentProxy>;
    destroy: () => Promise<void>;
  };
}

declare global {
  interface Window {
    pdfjsLib?: PdfJsLib;
  }
}

const CDNJS_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
const JSDELIVR_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build';

let loadPromise: Promise<PdfJsLib> | null = null;

function injectScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

export async function getPdfJs(): Promise<PdfJsLib> {
  if (window.pdfjsLib) {
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${CDNJS_BASE}/pdf.worker.min.js`;
    }
    return window.pdfjsLib;
  }

  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        await injectScript(`${CDNJS_BASE}/pdf.min.js`);
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${CDNJS_BASE}/pdf.worker.min.js`;
          return window.pdfjsLib;
        }
      } catch {
        // Fallback to jsDelivr CDN
      }

      await injectScript(`${JSDELIVR_BASE}/pdf.min.js`);
      if (!window.pdfjsLib) {
        throw new Error('Unable to load PDF.js from CDN. Check network access.');
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${JSDELIVR_BASE}/pdf.worker.min.js`;
      return window.pdfjsLib;
    })();
  }

  return loadPromise;
}

export async function openPdfDocumentFromBuffer(buffer: ArrayBuffer): Promise<PdfDocumentProxy> {
  const pdfjs = await getPdfJs();
  // Clone slice so PDF.js worker transfer never detaches the caller's ArrayBuffer
  const copy = new Uint8Array(buffer.slice(0));
  const loadingTask = pdfjs.getDocument({
    data: copy,
    cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/',
    cMapPacked: true,
  });
  return loadingTask.promise;
}
