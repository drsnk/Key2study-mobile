import { PdfDocumentProxy, PdfPageProxy, PdfTextItem } from './pdfjs';
import { QuestionAnchor } from '../types';

export interface HorizontalBounds {
  leftFrac: number; // 0..0.18 trimmed from left
  rightFrac: number; // 0..0.18 trimmed from right
}

export interface ReflowOption {
  label: string;
  text: string;
}

export interface ReflowPdfSlice {
  page: number;
  x0Norm: number; // 0..1 left edge
  y0Norm: number; // 0..1 top edge
  x1Norm: number; // 0..1 right edge
  y1Norm: number; // 0..1 bottom edge
  kind: 'image' | 'table' | 'question';
}

export interface ReflowQuestionBlock {
  stem: string;
  options: ReflowOption[];
  extraLines: string[];
  hasTableOrDiagram: boolean;
  mediaSlices: ReflowPdfSlice[]; // Detected embedded images & tables (possibly multi-page)
  rawSlices: ReflowPdfSlice[];   // Complete original PDF slice(s) for this question (possibly multi-page)
  spannedPages: number[];
  startYNorm: number;
  endYNorm: number;
}

const DEFAULT_BOUNDS: HorizontalBounds = { leftFrac: 0, rightFrac: 0 };

/**
 * Inspect a PDF page's text bounds and return safe left/right fractional trims
 * so blank page margins disappear and question text renders significantly larger on phones.
 */
export async function detectPageHorizontalBounds(
  page: PdfPageProxy,
  pageWidth: number,
  pageHeight: number,
  cropTopFrac = 0.07,
  cropBottomFrac = 0.07
): Promise<HorizontalBounds> {
  if (!pageWidth || !pageHeight) return DEFAULT_BOUNDS;
  try {
    const content = await page.getTextContent();
    const minY = pageHeight * cropBottomFrac;
    const maxY = pageHeight * (1 - cropTopFrac);

    const leftEdges: number[] = [];
    const rightEdges: number[] = [];

    for (const raw of content.items) {
      const item = raw as PdfTextItem;
      if (!item || typeof item.str !== 'string') continue;
      const trimmed = item.str.trim();
      if (!trimmed) continue;

      const x0 = item.transform[4];
      const y = item.transform[5];
      if (y < minY || y > maxY) continue;
      const width = Math.max(0, item.width || 0);
      const x1 = x0 + width;
      if (x0 < 0 || x1 > pageWidth * 1.02) continue;

      leftEdges.push(x0 / pageWidth);
      rightEdges.push(x1 / pageWidth);
    }

    if (leftEdges.length < 12) return DEFAULT_BOUNDS;

    leftEdges.sort((a, b) => a - b);
    rightEdges.sort((a, b) => a - b);

    const pLow = leftEdges[Math.max(0, Math.floor(leftEdges.length * 0.02))];
    const pHigh = rightEdges[Math.min(rightEdges.length - 1, Math.floor(rightEdges.length * 0.98))];

    const leftTrim = Math.max(0, Math.min(0.14, pLow - 0.022));
    const rightTrim = Math.max(0, Math.min(0.14, (1 - pHigh) - 0.022));

    if (leftTrim + rightTrim < 0.025) return DEFAULT_BOUNDS;

    return {
      leftFrac: Number(leftTrim.toFixed(4)),
      rightFrac: Number(rightTrim.toFixed(4)),
    };
  } catch {
    return DEFAULT_BOUNDS;
  }
}

interface GroupedLine {
  yTopNorm: number;
  yBottomNorm: number;
  xMinFrac: number;
  xMaxFrac: number;
  text: string;
  hasWideGap: boolean;
}

interface RawMediaBox {
  x0Norm: number;
  y0Norm: number;
  x1Norm: number;
  y1Norm: number;
  kind: 'image' | 'table';
}

interface CachedPageData {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  lines: GroupedLine[];
  mediaBoxes: RawMediaBox[];
}

export interface ReflowPageCache {
  pages: Map<number, CachedPageData>;
}

export function createReflowPageCache(): ReflowPageCache {
  return { pages: new Map() };
}

type Matrix6 = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function getOps() {
  const ops = (typeof window !== 'undefined' ? window.pdfjsLib?.OPS : undefined) ?? {};
  return {
    save: ops.save ?? 10,
    restore: ops.restore ?? 11,
    transform: ops.transform ?? 12,
    moveTo: ops.moveTo ?? 13,
    lineTo: ops.lineTo ?? 14,
    rectangle: ops.rectangle ?? 19,
    stroke: ops.stroke ?? 20,
    fill: ops.fill ?? 22,
    eoFill: ops.eoFill ?? 23,
    fillStroke: ops.fillStroke ?? 24,
    eoFillStroke: ops.eoFillStroke ?? 25,
    paintFormXObjectBegin: ops.paintFormXObjectBegin ?? 74,
    paintFormXObjectEnd: ops.paintFormXObjectEnd ?? 75,
    paintImageMaskXObject: ops.paintImageMaskXObject ?? 83,
    paintImageXObject: ops.paintImageXObject ?? 85,
    paintInlineImageXObject: ops.paintInlineImageXObject ?? 86,
    constructPath: ops.constructPath ?? 91,
  };
}

function toTopDownBox(
  pts: Array<[number, number]>,
  pageWidth: number,
  pageHeight: number
): { x0Norm: number; y0Norm: number; x1Norm: number; y1Norm: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    // PDF y goes bottom-to-top; convert to top-down CSS y
    const yTop = pageHeight - y;
    if (yTop < minY) minY = yTop;
    if (yTop > maxY) maxY = yTop;
  }
  return {
    x0Norm: Math.max(0, Math.min(1, minX / pageWidth)),
    y0Norm: Math.max(0, Math.min(1, minY / pageHeight)),
    x1Norm: Math.max(0, Math.min(1, maxX / pageWidth)),
    y1Norm: Math.max(0, Math.min(1, maxY / pageHeight)),
  };
}

/**
 * Cluster raw image & vector table rectangles/borders vertically into clean media bands
 * so embedded diagrams, photos, ECGs, and multi-row tables crop accurately as whole units.
 */
function clusterMediaBoxes(rawBoxes: RawMediaBox[]): RawMediaBox[] {
  if (rawBoxes.length === 0) return [];

  const images = rawBoxes.filter((b) => b.kind === 'image');
  const tablePrims = rawBoxes.filter((b) => b.kind === 'table');

  // Merge overlapping/adjacent image tiles into clean diagram boxes
  const mergedImages: RawMediaBox[] = [];
  const sortedImgs = [...images].sort((a, b) => a.y0Norm - b.y0Norm);
  for (const box of sortedImgs) {
    const prev = mergedImages[mergedImages.length - 1];
    if (prev && box.y0Norm <= prev.y1Norm + 0.015) {
      prev.x0Norm = Math.min(prev.x0Norm, box.x0Norm);
      prev.y0Norm = Math.min(prev.y0Norm, box.y0Norm);
      prev.x1Norm = Math.max(prev.x1Norm, box.x1Norm);
      prev.y1Norm = Math.max(prev.y1Norm, box.y1Norm);
    } else {
      mergedImages.push({ ...box });
    }
  }

  // Cluster vector table cells/rows separated by small gaps (handles split tables gracefully)
  const mergedTables: RawMediaBox[] = [];
  const sortedTables = [...tablePrims].sort((a, b) => a.y0Norm - b.y0Norm);
  for (const box of sortedTables) {
    const prev = mergedTables[mergedTables.length - 1];
    if (prev && box.y0Norm <= prev.y1Norm + 0.025) {
      prev.x0Norm = Math.min(prev.x0Norm, box.x0Norm);
      prev.y0Norm = Math.min(prev.y0Norm, box.y0Norm);
      prev.x1Norm = Math.max(prev.x1Norm, box.x1Norm);
      prev.y1Norm = Math.max(prev.y1Norm, box.y1Norm);
    } else {
      mergedTables.push({ ...box });
    }
  }

  // Filter out single thin horizontal divider rules (no real table height)
  const validTables = mergedTables.filter((t) => {
    const w = t.x1Norm - t.x0Norm;
    const h = t.y1Norm - t.y0Norm;
    return w >= 0.25 && h >= 0.035 && !(w > 0.94 && h > 0.72);
  });

  // Merge images and tables that substantially overlap vertically
  const combined = [...mergedImages, ...validTables].sort((a, b) => a.y0Norm - b.y0Norm);
  const out: RawMediaBox[] = [];
  for (const box of combined) {
    const prev = out[out.length - 1];
    if (prev && box.y0Norm <= prev.y1Norm + 0.008) {
      prev.x0Norm = Math.min(prev.x0Norm, box.x0Norm);
      prev.y0Norm = Math.min(prev.y0Norm, box.y0Norm);
      prev.x1Norm = Math.max(prev.x1Norm, box.x1Norm);
      prev.y1Norm = Math.max(prev.y1Norm, box.y1Norm);
      if (box.kind === 'image') prev.kind = 'image';
    } else {
      out.push({ ...box });
    }
  }

  return out;
}

/**
 * Walk the PDF page operator list to detect exact bounding boxes of embedded images
 * (photos, X-rays, diagrams, screenshots) and vector tables (cell borders / filled headers).
 */
async function detectPageVisualBands(
  page: PdfPageProxy,
  pageWidth: number,
  pageHeight: number
): Promise<RawMediaBox[]> {
  if (!page.getOperatorList || !pageWidth || !pageHeight) return [];
  try {
    const opList = await page.getOperatorList();
    if (!opList || !Array.isArray(opList.fnArray)) return [];
    const OPS = getOps();

    const stack: Matrix6[] = [];
    let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
    const rawBoxes: RawMediaBox[] = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i] as unknown[] | undefined;

      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        const popped = stack.pop();
        if (popped) ctm = popped;
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        const m = args as Matrix6;
        ctm = multiplyMatrix(ctm, m);
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push([...ctm]);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = multiplyMatrix(ctm, args[0] as Matrix6);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        const popped = stack.pop();
        if (popped) ctm = popped;
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject
      ) {
        const box = toTopDownBox(
          [
            applyMatrix(ctm, 0, 0),
            applyMatrix(ctm, 1, 0),
            applyMatrix(ctm, 1, 1),
            applyMatrix(ctm, 0, 1),
          ],
          pageWidth,
          pageHeight
        );
        const w = box.x1Norm - box.x0Norm;
        const h = box.y1Norm - box.y0Norm;
        // Skip tiny icons/bullets/logos and full-page background/watermark layers
        const isTiny = w * pageWidth < 34 || h * pageHeight < 26;
        const isFullPageBg = w > 0.90 && h > 0.84;
        if (!isTiny && !isFullPageBg) {
          rawBoxes.push({ ...box, kind: 'image' });
        }
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const subOps = args[0] as number[] | undefined;
        const subArgs = args[1] as number[] | undefined;
        if (!Array.isArray(subOps) || !Array.isArray(subArgs)) continue;

        let argIdx = 0;
        let lastPt: [number, number] | null = null;
        for (const sop of subOps) {
          if (sop === OPS.rectangle && argIdx + 3 < subArgs.length) {
            const x = subArgs[argIdx++];
            const y = subArgs[argIdx++];
            const w = subArgs[argIdx++];
            const h = subArgs[argIdx++];
            const box = toTopDownBox(
              [
                applyMatrix(ctm, x, y),
                applyMatrix(ctm, x + w, y),
                applyMatrix(ctm, x + w, y + h),
                applyMatrix(ctm, x, y + h),
              ],
              pageWidth,
              pageHeight
            );
            const bw = box.x1Norm - box.x0Norm;
            const bh = box.y1Norm - box.y0Norm;
            // Collect table cells, shaded header bars, and diagram boxes (skip outer page frames & tiny dots)
            if (bw >= 0.08 && bh >= 0.012 && bh <= 0.65 && !(bw > 0.93 && bh > 0.65)) {
              rawBoxes.push({ ...box, kind: 'table' });
            }
          } else if (sop === OPS.moveTo && argIdx + 1 < subArgs.length) {
            const x = subArgs[argIdx++];
            const y = subArgs[argIdx++];
            lastPt = applyMatrix(ctm, x, y);
          } else if (sop === OPS.lineTo && argIdx + 1 < subArgs.length) {
            const x = subArgs[argIdx++];
            const y = subArgs[argIdx++];
            const nextPt = applyMatrix(ctm, x, y);
            if (lastPt) {
              const box = toTopDownBox([lastPt, nextPt], pageWidth, pageHeight);
              const bw = box.x1Norm - box.x0Norm;
              const bh = box.y1Norm - box.y0Norm;
              // Detect wide horizontal table borders (skip tiny dashes & short underlines)
              if (bw >= 0.25 && bh <= 0.008) {
                rawBoxes.push({
                  x0Norm: box.x0Norm,
                  y0Norm: Math.max(0, box.y0Norm - 0.002),
                  x1Norm: box.x1Norm,
                  y1Norm: Math.min(1, box.y1Norm + 0.002),
                  kind: 'table',
                });
              }
            }
            lastPt = nextPt;
          } else if (sop === 15 || sop === 16 || sop === 17) {
            // curveTo (6), curveTo2 (4), curveTo3 (4)
            argIdx += sop === 15 ? 6 : 4;
          }
        }
      }
    }

    return clusterMediaBoxes(rawBoxes);
  } catch {
    return [];
  }
}

function groupPageItemsToLines(
  items: PdfTextItem[],
  pageWidth: number,
  pageHeight: number
): GroupedLine[] {
  const valid = items
    .filter((it) => it && typeof it.str === 'string' && it.str.length > 0)
    .map((it) => {
      const x = it.transform[4];
      const yPdf = it.transform[5];
      const yTop = pageHeight - yPdf;
      const w = Math.max(0, it.width || 0);
      const h = Math.max(6, Math.abs(it.height || it.transform[3] || 10));
      return { str: it.str, x, xEnd: x + w, yTop, h };
    })
    .filter((it) => it.yTop >= -10 && it.yTop <= pageHeight + 10);

  valid.sort((a, b) => a.yTop - b.yTop || a.x - b.x);

  const rawLines: Array<typeof valid> = [];
  for (const it of valid) {
    const lastLine = rawLines[rawLines.length - 1];
    if (lastLine) {
      const refY = lastLine[0].yTop;
      const tol = Math.max(3.5, Math.min(8, lastLine[0].h * 0.55));
      if (Math.abs(it.yTop - refY) <= tol) {
        lastLine.push(it);
        continue;
      }
    }
    rawLines.push([it]);
  }

  return rawLines
    .map((lineItems) => {
      lineItems.sort((a, b) => a.x - b.x);
      let text = '';
      let hasWideGap = false;
      for (let i = 0; i < lineItems.length; i++) {
        const cur = lineItems[i];
        if (i > 0) {
          const prev = lineItems[i - 1];
          const gap = cur.x - prev.xEnd;
          if (gap > pageWidth * 0.085) {
            hasWideGap = true;
            text += '  |  ';
          } else if (gap > Math.max(1.5, cur.h * 0.22) && !text.endsWith(' ') && !cur.str.startsWith(' ')) {
            text += ' ';
          }
        }
        text += cur.str;
      }
      const cleaned = text.replace(/\s+/g, ' ').trim();
      const maxH = Math.max(...lineItems.map((it) => it.h));
      const yTop = lineItems[0].yTop;
      const xMinFrac = Math.max(0, lineItems[0].x / Math.max(1, pageWidth));
      const xMaxFrac = Math.min(1, lineItems[lineItems.length - 1].xEnd / Math.max(1, pageWidth));
      return {
        yTopNorm: Math.min(1, Math.max(0, yTop / Math.max(1, pageHeight))),
        yBottomNorm: Math.min(1, Math.max(0, (yTop + maxH * 1.15) / Math.max(1, pageHeight))),
        xMinFrac,
        xMaxFrac,
        text: cleaned,
        hasWideGap,
      };
    })
    .filter((l) => l.text.length > 0);
}

const STOP_HEADING_RE =
  /^(?:answer\s*keys?|correct\s*answers?|solutions?|explanations?|answers?\s*(?:&|and)\s*explanations?|chapter\s+\d+|section\s+\d+)/i;

const RUNNING_HEADER_FOOTER_RE =
  /^(?:page\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*(?:\/|of)\s*\d+|\d{1,4})$/i;

const UPPER_OPT_START_RE = /^\(?([A-E])[.)]\s+(.*)$/;
const LOWER_OPT_START_RE = /^\(?([a-e])[.)]\s+(.*)$/;
const INLINE_UPPER_OPT_RE = /(?:^|\s|\|)\(?([A-E])[.)]\s+/g;
const DIVIDER_RE = /^[-–—_=·•]{3,}$/;

function isLikelyRunningHeaderFooter(line: GroupedLine): boolean {
  if (line.yTopNorm < 0.055 || line.yTopNorm > 0.945) {
    if (RUNNING_HEADER_FOOTER_RE.test(line.text)) return true;
  }
  return false;
}

function trySplitInlineOptions(text: string): ReflowOption[] | null {
  if (!/(?:\s{2,}|\|\s*)\(?[B-E][.)]\s+/.test(text) || !/^\(?A[.)]\s+/.test(text)) {
    return null;
  }
  const matches = Array.from(text.matchAll(INLINE_UPPER_OPT_RE));
  if (matches.length < 2) return null;
  const out: ReflowOption[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const label = m[1].toUpperCase();
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    out.push({
      label,
      text: text.slice(start, end).replace(/\|\s*$/, '').trim(),
    });
  }
  return out;
}

/**
 * Find where the real MCQ options block begins by prioritizing uppercase A..E sequences
 * near the bottom of the question so lowercase table labels (a., b., c.) stay in the table!
 */
function findOptionsStartIndex(lines: GroupedLine[]): { startIdx: number; useLower: boolean } {
  const candidates: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    if (/^\(?A[.)]\s+/.test(t) || trySplitInlineOptions(t) !== null) {
      candidates.push(i);
    }
  }

  // Prefer the LAST uppercase "A." block that is followed by a "B." (or inline A+B)
  for (let c = candidates.length - 1; c >= 0; c--) {
    const idx = candidates[c];
    if (trySplitInlineOptions(lines[idx].text)) {
      return { startIdx: idx, useLower: false };
    }
    const hasFollowupB = lines.slice(idx + 1, idx + 8).some((l) => /^\(?B[.)]\s+/.test(l.text));
    if (hasFollowupB || idx >= lines.length - 6) {
      return { startIdx: idx, useLower: false };
    }
  }

  // Fallback: check lowercase a./b./c./d. ONLY when no uppercase A block exists
  // AND they are NOT wide-gap table rows
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.hasWideGap) continue;
    if (/^\(?a[.)]\s+/.test(l.text)) {
      const hasFollowupB = lines
        .slice(i + 1, i + 7)
        .some((x) => !x.hasWideGap && /^\(?b[.)]\s+/.test(x.text));
      if (hasFollowupB) {
        return { startIdx: i, useLower: true };
      }
    }
  }

  return { startIdx: -1, useLower: false };
}

interface TaggedLine {
  line: GroupedLine;
  page: number;
}

function isLineInsideVisualBox(line: GroupedLine, page: number, mediaSlices: ReflowPdfSlice[]): boolean {
  const midY = (line.yTopNorm + line.yBottomNorm) / 2;
  return mediaSlices.some(
    (m) => m.page === page && midY >= m.y0Norm - 0.006 && midY <= m.y1Norm + 0.006
  );
}

function parseQuestionTaggedLines(
  tagged: TaggedLine[],
  mediaSlices: ReflowPdfSlice[]
): {
  stem: string;
  options: ReflowOption[];
  extraLines: string[];
  hasTableOrDiagram: boolean;
} {
  const optSearch = findOptionsStartIndex(tagged.map((t) => t.line));
  const stemTagged = optSearch.startIdx >= 0 ? tagged.slice(0, optSearch.startIdx) : tagged;
  const optTagged = optSearch.startIdx >= 0 ? tagged.slice(optSearch.startIdx) : [];

  const stemParts: string[] = [];
  const extraLines: string[] = [];
  let wideGapCount = 0;

  for (const { line, page } of stemTagged) {
    if (DIVIDER_RE.test(line.text)) continue;
    if (line.hasWideGap) wideGapCount++;
    // Skip raw text lines that sit inside a cropped visual table/diagram so they don't duplicate
    if (isLineInsideVisualBox(line, page, mediaSlices)) {
      continue;
    }
    if (line.hasWideGap) {
      extraLines.push(line.text);
    } else {
      stemParts.push(line.text);
    }
  }

  const options: ReflowOption[] = [];
  const optRe = optSearch.useLower ? LOWER_OPT_START_RE : UPPER_OPT_START_RE;
  for (const { line } of optTagged) {
    if (DIVIDER_RE.test(line.text)) continue;
    const inline = !optSearch.useLower ? trySplitInlineOptions(line.text) : null;
    if (inline) {
      options.push(...inline);
      continue;
    }
    const m = line.text.match(optRe);
    if (m && options.length < 6) {
      options.push({ label: m[1].toUpperCase(), text: m[2].trim() });
      continue;
    }
    if (options.length > 0) {
      options[options.length - 1].text += ` ${line.text.replace(/\s*\|\s*/g, ' ').trim()}`;
    }
  }

  let stem = stemParts.join(' ').replace(/\s+/g, ' ').trim();
  stem = stem.replace(/^(?:Q\.?\s*)?\d{1,4}\s*[.):\-–—]\s*/, '');

  const hasKeywordHint =
    /match the|following table|column\s*i|shown in the image|given image|below image|attached image|diagram|figure|x-?ray|histolog|ecg|audiogram|ct\s*scan|mri|identify the/i.test(
      stem
    );

  const hasTableOrDiagram = mediaSlices.length > 0 || wideGapCount >= 2 || hasKeywordHint;

  return { stem, options, extraLines, hasTableOrDiagram };
}

async function loadCachedPageData(
  pdfDoc: PdfDocumentProxy,
  pageNumber: number,
  cache: ReflowPageCache
): Promise<CachedPageData> {
  const existing = cache.pages.get(pageNumber);
  if (existing) return existing;

  const page = await pdfDoc.getPage(pageNumber);
  const vp = page.getViewport({ scale: 1.0 });
  const [content, mediaBoxes] = await Promise.all([
    page.getTextContent(),
    detectPageVisualBands(page, vp.width, vp.height),
  ]);
  const lines = groupPageItemsToLines(
    content.items as PdfTextItem[],
    vp.width,
    vp.height
  );
  const data: CachedPageData = {
    pageNumber,
    pageWidth: vp.width,
    pageHeight: vp.height,
    lines,
    mediaBoxes,
  };
  cache.pages.set(pageNumber, data);
  return data;
}

function getSliceLines(
  data: CachedPageData,
  startYNorm: number,
  endYNorm: number
): { lines: GroupedLine[]; effectiveEndYNorm: number; hitStopHeading: boolean } {
  const out: GroupedLine[] = [];
  let effectiveEnd = endYNorm;
  let hitStopHeading = false;

  for (const l of data.lines) {
    if (l.yTopNorm < startYNorm) continue;
    if (l.yTopNorm >= endYNorm) break;
    if (isLikelyRunningHeaderFooter(l)) continue;
    // Stop cleanly before Answer Key / Solutions / Explanations / next chapter heading
    if (out.length > 0 && STOP_HEADING_RE.test(l.text)) {
      effectiveEnd = Math.min(endYNorm, Math.max(startYNorm + 0.02, l.yTopNorm - 0.004));
      hitStopHeading = true;
      break;
    }
    out.push(l);
  }

  return { lines: out, effectiveEndYNorm: effectiveEnd, hitStopHeading };
}

function getMediaSlicesInBand(
  data: CachedPageData,
  startYNorm: number,
  endYNorm: number
): ReflowPdfSlice[] {
  const pad = 0.008;
  return data.mediaBoxes
    .filter((b) => {
      // Any meaningful overlap with this question's vertical band
      const overlap = Math.min(b.y1Norm, endYNorm) - Math.max(b.y0Norm, startYNorm);
      return overlap > 0.012;
    })
    .map((b) => ({
      page: data.pageNumber,
      x0Norm: Math.max(0, b.x0Norm - 0.02),
      y0Norm: Math.max(startYNorm, b.y0Norm - pad),
      x1Norm: Math.min(1, b.x1Norm + 0.02),
      y1Norm: Math.min(endYNorm, b.y1Norm + pad),
      kind: b.kind,
    }));
}

/**
 * Extract complete, cross-page-aware readable question blocks (with real image & table crops)
 * for all questions on `pageNumber`, automatically pulling continuations from following page(s)
 * when a question, table, image, or option block spills across a page break.
 */
export async function extractPageReflowQuestions(
  pdfDoc: PdfDocumentProxy,
  pageNumber: number,
  questionsOnPage: QuestionAnchor[],
  allQuestionsByPage?: Map<number, QuestionAnchor[]>,
  cropTopFrac = 0.06,
  cropBottomFrac = 0.06,
  cache?: ReflowPageCache
): Promise<Map<string, ReflowQuestionBlock>> {
  const result = new Map<string, ReflowQuestionBlock>();
  if (questionsOnPage.length === 0) return result;

  const pageCache = cache ?? createReflowPageCache();
  const data = await loadCachedPageData(pdfDoc, pageNumber, pageCache);

  const sorted = [...questionsOnPage].sort((a, b) => a.yNorm - b.yNorm);
  // Generous reading band so options/images near top or bottom of a page are never clipped
  const minContentY = Math.min(0.055, Math.max(0.015, cropTopFrac * 0.75));
  const maxContentY = Math.max(0.94, 1 - cropBottomFrac * 0.5);

  for (let i = 0; i < sorted.length; i++) {
    const q = sorted[i];
    const nextQ = sorted[i + 1];
    const startYNorm = Math.max(minContentY, q.yNorm - 0.01);
    // For the LAST question on a page, ALWAYS scan all the way to maxContentY (never cut off at q.heightNorm!)
    const rawEndYNorm = nextQ
      ? Math.max(startYNorm + 0.025, Math.min(maxContentY, nextQ.yNorm - 0.005))
      : maxContentY;

    const primarySlice = getSliceLines(data, startYNorm, rawEndYNorm);
    const taggedLines: TaggedLine[] = primarySlice.lines.map((line) => ({
      line,
      page: pageNumber,
    }));
    const rawSlices: ReflowPdfSlice[] = [
      {
        page: pageNumber,
        x0Norm: 0.02,
        y0Norm: startYNorm,
        x1Norm: 0.98,
        y1Norm: Math.max(startYNorm + 0.03, primarySlice.effectiveEndYNorm),
        kind: 'question',
      },
    ];
    const mediaSlices: ReflowPdfSlice[] = [
      ...getMediaSlicesInBand(data, startYNorm, primarySlice.effectiveEndYNorm),
    ];
    const spannedPages = [pageNumber];

    // Cross-page continuation for the LAST question on this page (up to 2 following pages)
    if (!nextQ && !primarySlice.hitStopHeading) {
      const partialCheck = parseQuestionTaggedLines(taggedLines, mediaSlices);
      const looksIncomplete =
        partialCheck.options.length < 4 ||
        (primarySlice.lines.length === 0 && mediaSlices.length > 0);

      if (looksIncomplete) {
        for (let offset = 1; offset <= 2; offset++) {
          const nextPageNum = pageNumber + offset;
          if (nextPageNum > pdfDoc.numPages) break;

          const nextPageQs = allQuestionsByPage?.get(nextPageNum) ?? [];
          const sortedNextQs = [...nextPageQs].sort((a, b) => a.yNorm - b.yNorm);
          const firstNextQ = sortedNextQs[0];

          // If the next page starts immediately with a new question, no continuation exists
          if (firstNextQ && firstNextQ.yNorm <= minContentY + 0.03) {
            break;
          }

          const contEndLimit = firstNextQ
            ? Math.max(minContentY + 0.02, firstNextQ.yNorm - 0.005)
            : maxContentY;

          const nextData = await loadCachedPageData(pdfDoc, nextPageNum, pageCache);
          const contSlice = getSliceLines(nextData, minContentY, contEndLimit);
          const contMedia = getMediaSlicesInBand(nextData, minContentY, contSlice.effectiveEndYNorm);

          // Skip completely blank continuation bands
          if (contSlice.lines.length === 0 && contMedia.length === 0) {
            if (firstNextQ || contSlice.hitStopHeading) break;
            continue;
          }

          // Guard: ensure top band actually belongs to this question (not a random standalone chapter header)
          const startsWithOption = contSlice.lines.some((l) => /^\(?[A-E][.)]\s+/.test(l.text));
          const hasOnlyHeaderLikeLine =
            contSlice.lines.length === 1 &&
            contMedia.length === 0 &&
            contSlice.lines[0].text.length < 50 &&
            !startsWithOption;
          if (hasOnlyHeaderLikeLine && !firstNextQ) {
            break;
          }

          for (const line of contSlice.lines) {
            taggedLines.push({ line, page: nextPageNum });
          }
          mediaSlices.push(...contMedia);
          rawSlices.push({
            page: nextPageNum,
            x0Norm: 0.02,
            y0Norm: minContentY,
            x1Norm: 0.98,
            y1Norm: Math.max(minContentY + 0.03, contSlice.effectiveEndYNorm),
            kind: 'question',
          });
          spannedPages.push(nextPageNum);

          // Stop once we hit the next question anchor, a stop heading, or have collected all 4 options
          const updatedCheck = parseQuestionTaggedLines(taggedLines, mediaSlices);
          if (firstNextQ || contSlice.hitStopHeading || updatedCheck.options.length >= 4) {
            break;
          }
        }
      }
    }

    const parsed = parseQuestionTaggedLines(taggedLines, mediaSlices);

    // Compute clean fallback slice if keywords indicate a table/image that wasn't caught by operatorList
    let finalMediaSlices = mediaSlices;
    if (
      finalMediaSlices.length === 0 &&
      parsed.hasTableOrDiagram &&
      parsed.extraLines.length === 0
    ) {
      finalMediaSlices = rawSlices;
    }

    result.set(`${pageNumber}:${q.qNo}`, {
      ...parsed,
      mediaSlices: finalMediaSlices,
      rawSlices,
      spannedPages,
      startYNorm,
      endYNorm: primarySlice.effectiveEndYNorm,
    });
  }

  return result;
}
