import { PdfDocumentProxy, PdfOutlineItem } from './pdfjs';
import {
  AnswerKeyEntry,
  ExplanationAnchor,
  ParsedDocumentMap,
  ParsedSection,
  QuestionAnchor,
  SectionCalibrationProfile,
  SelectedPdfRegion,
  SelectionRole,
} from '../types';

export const PARSER_VERSION = 8;

export interface TextSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  isBold: boolean;
}

export interface PageLine {
  page: number;
  y: number; // Top-down PDF points
  x: number; // Leftmost x of the line
  maxX: number;
  fontSize: number;
  isBold: boolean;
  text: string;
  spans: TextSpan[];
  pageWidth: number;
  pageHeight: number;
}

interface RawSectionBoundary {
  title: string;
  page: number;
  y: number;
  pageHeight: number;
  source: 'toc' | 'outline' | 'heading' | 'calibrated';
}

interface TocEntry {
  title: string;
  normalized: string;
  printedPage?: number;
  tocPage: number;
  tocY: number;
}

const SECTION_HEADING_RE =
  /^(?:chapter|section|unit|part|module|topic|block|paper|set|test)\s+(?:\d{1,3}|[IVXLCM]{1,6}|[A-Z])(?:\s*$|[\s:.\-–—]+.{0,80}$)/i;

const ANSWER_KEY_HEADING_RE =
  /^(?:answer\s*keys?|answers?\s*(?:sheet|table|grid)?|correct\s*answers?|key\s*to\s*(?:questions?|answers?)|self[- ]assessment\s*key)\b/i;

const EXPLANATION_HEADING_RE =
  /^(?:explanations?|detailed\s*(?:solutions?|explanations?|answers?)|solutions?|rationales?|discussions?|hints?\s*(?:&|and)\s*solutions?|answer\s*explanations?|comments?)\b/i;

const TOC_HEADING_RE = /^(?:table\s+of\s+contents|contents|index|syllabus|topics)\b/i;

const TABLE_HEADER_TOKEN_RE =
  /^(?:q\.?\s*no\.?|q\.?|q\s*#|ques(?:tion)?(?:\s*(?:no\.?|#))?|item(?:\s*(?:no\.?|#))?|s\.?\s*no\.?|no\.?|#|ans(?:wer)?s?\.?|key|opt(?:ion)?|correct(?:\s*(?:ans(?:wer)?s?|opt(?:ion)?|choice|key))?|right\s*ans(?:wer)?|best\s*ans(?:wer)?)$/i;

const QUESTION_COL_HEADER_RE =
  /^(?:q\.?\s*no\.?|q\.?|q\s*#|ques(?:tion)?(?:\s*(?:no\.?|#))?|item(?:\s*(?:no\.?|#))?|s\.?\s*no\.?|no\.?|#)$/i;

const ANSWER_COL_HEADER_RE =
  /^(?:correct\s*(?:ans(?:wer)?s?|opt(?:ion)?|choice|key)|right\s*ans(?:wer)?|best\s*ans(?:wer)?|ans(?:wer)?s?\.?|key|correct|opt(?:ion)?)$/i;

const QUESTION_START_RE =
  /^(?:(?:Q\.?\s*(?:No\.?\s*)?[-–—]?|Ques(?:tion)?\.?\s*(?:No\.?\s*)?#?\s*|#)\s*0*(\d{1,4})\s*(?:[.):\-–—]\s*|\s+)|[([]\s*0*(\d{1,4})\s*[)\]]\s*|0*(\d{1,4})\s*[.):]\s+)(\S.*)$/i;
const QUESTION_STANDALONE_RE =
  /^(?:Q\.?\s*(?:No\.?\s*)?[-–—]?|Ques(?:tion)?\.?\s*(?:No\.?\s*)?#?\s*|#)\s*0*(\d{1,4})\s*[.):\-–—]?$/i;
const QUESTION_BARE_SPAN_RE =
  /^(?:(?:Q\.?\s*(?:No\.?\s*)?[-–—]?|Ques(?:tion)?\.?\s*(?:No\.?\s*)?#?\s*|#)\s*0*(\d{1,4})\s*[.):\-–—]?|[([]\s*0*(\d{1,4})\s*[)\]]|0*(\d{1,4})\s*[.):]?)$/i;

const VALID_ANSWER_TOKEN_RE =
  /^(?:[A-E]|[1-5]|TRUE|FALSE|T|F|[A-E](?:[,/&][A-E]){1,3})$/i;

function isFontBold(fontName: string, fontFamily?: string): boolean {
  const combined = `${fontName} ${fontFamily || ''}`.toLowerCase();
  if (/(bold|black|heavy|semibold|demi|medi)/.test(combined)) return true;
  if (/(?:^|[-_])b(?:old)?$/i.test(fontName)) return true;
  return false;
}

function cleanSectionTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return trimmed;
  // Strip redundant leading serial/chapter column number ("3 Fingerprint...", "1.Basics...", "12 - Toxicology")
  // when a real title (>= 3 letters) remains so the Chapter Selector never shows double numbers.
  const stripped = trimmed
    .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
    .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
    .trim();
  if (stripped.length >= 3 && /[A-Za-z]{3}/.test(stripped)) {
    return stripped;
  }
  return trimmed;
}

function normalizeTitleForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\.{2,}.*$/, '')
    .replace(
      /^(?:chapter|section|unit|part|module|topic|block|lesson|ch\.?|sec\.?)\s*[a-z0-9ivxlcm]+[\s:.\-–—]*/i,
      ''
    )
    .replace(/^\d{1,3}\s*[.):\-–—]\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function computeTitleSimilarity(tocNorm: string, lineText: string): number {
  const lineNorm = normalizeTitleForMatch(lineText);
  const rawLower = lineText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!tocNorm || (!lineNorm && !rawLower)) return 0;

  if (lineNorm === tocNorm || rawLower === tocNorm) return 1.0;

  // Check strong substring containment when titles have prefixes/subtitles
  if (tocNorm.length >= 4 && (lineNorm.includes(tocNorm) || rawLower.includes(tocNorm))) {
    const ratio = tocNorm.length / Math.max(lineNorm.length, rawLower.length, 1);
    if (ratio >= 0.55) return 0.9;
    return 0.78;
  }

  if (lineNorm.length >= 4 && tocNorm.includes(lineNorm)) {
    const ratio = lineNorm.length / tocNorm.length;
    if (ratio >= 0.72) return 0.85;
  }

  // Token overlap (Jaccard / recall)
  const tocTokens = tocNorm.split(/\s+/).filter((t) => t.length > 1);
  const lineTokens = lineNorm.split(/\s+/).filter((t) => t.length > 1);
  if (tocTokens.length === 0 || lineTokens.length === 0) return 0;

  const lineSet = new Set(lineTokens);
  let matched = 0;
  for (const t of tocTokens) {
    if (lineSet.has(t)) matched++;
  }
  const recall = matched / tocTokens.length;
  const precision = matched / lineTokens.length;
  if (recall === 0) return 0;
  return (2 * recall * precision) / (recall + precision);
}

async function extractPageLines(
  pdfDoc: PdfDocumentProxy,
  pageNumber: number
): Promise<{ lines: PageLine[]; pageWidth: number; pageHeight: number }> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1.0 });
  const textContent = await page.getTextContent();
  const styles = textContent.styles || {};

  const spans: TextSpan[] = [];
  for (const item of textContent.items) {
    const raw = item.str;
    if (!raw || !raw.trim()) continue;
    const t = item.transform;
    const fontSize = Math.hypot(t[0], t[1]) || item.height || 10;
    const x = t[4];
    const y = viewport.height - t[5];
    const style = styles[item.fontName];
    spans.push({
      str: raw.trim(),
      x,
      y,
      width: item.width || raw.length * fontSize * 0.5,
      height: item.height || fontSize,
      fontSize,
      isBold: isFontBold(item.fontName || '', style?.fontFamily),
    });
  }

  spans.sort((a, b) => {
    if (Math.abs(a.y - b.y) <= 3) return a.x - b.x;
    return a.y - b.y;
  });

  const lines: PageLine[] = [];
  for (const span of spans) {
    const tolerance = Math.max(3.5, span.fontSize * 0.42);
    let targetLine: PageLine | undefined;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
      if (Math.abs(lines[i].y - span.y) <= tolerance) {
        targetLine = lines[i];
        break;
      }
    }

    if (!targetLine) {
      lines.push({
        page: pageNumber,
        y: span.y,
        x: span.x,
        maxX: span.x + span.width,
        fontSize: span.fontSize,
        isBold: span.isBold,
        text: span.str,
        spans: [span],
        pageWidth: viewport.width,
        pageHeight: viewport.height,
      });
    } else {
      targetLine.spans.push(span);
      targetLine.x = Math.min(targetLine.x, span.x);
      targetLine.maxX = Math.max(targetLine.maxX, span.x + span.width);
      targetLine.fontSize = Math.max(targetLine.fontSize, span.fontSize);
      targetLine.isBold = targetLine.isBold || span.isBold;
    }
  }

  for (const line of lines) {
    line.spans.sort((a, b) => a.x - b.x);
    let joined = '';
    for (let i = 0; i < line.spans.length; i++) {
      const s = line.spans[i];
      if (i > 0) {
        const prev = line.spans[i - 1];
        const gap = s.x - (prev.x + prev.width);
        if (gap > Math.max(1.5, s.fontSize * 0.16)) {
          joined += ' ';
        }
      }
      joined += s.str;
    }
    line.text = joined.replace(/\s+/g, ' ').trim();
  }

  lines.sort((a, b) => a.y - b.y);
  page.cleanup();

  return { lines, pageWidth: viewport.width, pageHeight: viewport.height };
}

/**
 * Inspects a user-drawn/tapped region on a PDF page so the parser learns exact
 * font size, weight, x-alignment, and heading keywords for TOC, Title, Answer Key, or Explanation.
 */
export async function inspectSelectedPdfRegion(
  pdfDoc: PdfDocumentProxy,
  role: SelectionRole,
  pageNumber: number,
  box: { x0: number; y0: number; x1: number; y1: number }
): Promise<SelectedPdfRegion> {
  const { lines, pageWidth, pageHeight } = await extractPageLines(pdfDoc, pageNumber);

  const minX = Math.min(box.x0, box.x1) * pageWidth;
  const maxX = Math.max(box.x0, box.x1) * pageWidth;
  const minY = Math.min(box.y0, box.y1) * pageHeight;
  const maxY = Math.max(box.y0, box.y1) * pageHeight;
  const isSmallTap = maxY - minY < 18 && maxX - minX < 18;

  let hitLines: PageLine[] = [];
  if (isSmallTap) {
    // Pick closest line vertically to tap point
    const tapY = (minY + maxY) / 2;
    let best: PageLine | null = null;
    let bestDist = Infinity;
    for (const line of lines) {
      const dist = Math.abs(line.y - tapY);
      if (dist < bestDist && dist < 28) {
        bestDist = dist;
        best = line;
      }
    }
    if (best) hitLines = [best];
  } else {
    hitLines = lines.filter((line) => {
      const lineTop = line.y - line.fontSize;
      const lineBottom = line.y + 4;
      const yOverlap = lineBottom >= minY - 4 && lineTop <= maxY + 4;
      const xOverlap = line.maxX >= minX - 6 && line.x <= maxX + 6;
      return yOverlap && xOverlap;
    });
  }

  // Fallback to all lines on page if user selected whole TOC page margin
  if (hitLines.length === 0 && role === 'toc') {
    hitLines = lines;
  }

  const leadLine = hitLines[0];
  const sampleText = hitLines
    .slice(0, 3)
    .map((l) => l.text)
    .join(' / ')
    .slice(0, 96);

  // Extract a clean keyword for Answer Key, Correct Answer indicator, or Explanation headings if present
  let headingKeyword: string | undefined;
  let questionColXNorm: number | undefined;
  let answerColXNorm: number | undefined;
  let indicatorPhrase: string | undefined;

  if ((role === 'answerKey' || role === 'explanation') && leadLine) {
    const firstWords = leadLine.text
      .replace(/[:.\-–—\d]+$/g, '')
      .trim()
      .split(/\s+/)
      .slice(0, 3)
      .join(' ');
    if (firstWords.length >= 3 && firstWords.length <= 32 && !/^\d+$/.test(firstWords)) {
      headingKeyword = firstWords;
    }
  }

  // If user selected an Answer Key table region, also learn Question & Correct Answer column positions
  if (role === 'answerKey' && hitLines.length > 0) {
    for (const line of hitLines) {
      const colLayout = detectQuestionAnswerTableColumns(line);
      if (colLayout && colLayout.pairs.length > 0) {
        questionColXNorm = colLayout.pairs[0].qCenterNorm;
        answerColXNorm = colLayout.pairs[0].aCenterNorm;
        break;
      }
    }
    // Fallback: infer Question & Answer column X positions directly from a selected data row
    if (questionColXNorm === undefined) {
      for (const line of hitLines) {
        const inferred = inferColumnsFromDataRow(line);
        if (inferred) {
          questionColXNorm = inferred.qCenterNorm;
          answerColXNorm = inferred.aCenterNorm;
          break;
        }
      }
    }
  }

  // If user selected a Correct Answer indicator (e.g. "Correct Answer: B" or "Ans: (C)"), learn its phrase
  if (role === 'correctAnswer' && hitLines.length > 0) {
    for (const line of hitLines) {
      const learned = learnIndicatorPhraseFromLine(line.text);
      if (learned) {
        indicatorPhrase = learned;
        headingKeyword = learned;
        break;
      }
    }
    if (!indicatorPhrase && leadLine) {
      const fallbackWords = leadLine.text
        .replace(/[:.\-–—\d()[\]]+/g, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 3)
        .join(' ');
      if (fallbackWords.length >= 3) {
        indicatorPhrase = fallbackWords;
        headingKeyword = fallbackWords;
      }
    }
  }

  return {
    role,
    page: pageNumber,
    x0: Math.min(box.x0, box.x1),
    y0: Math.min(box.y0, box.y1),
    x1: Math.max(box.x0, box.x1),
    y1: Math.max(box.y0, box.y1),
    sampleText: sampleText || `Page ${pageNumber} selection`,
    fontSize: leadLine?.fontSize,
    isBold: leadLine?.isBold,
    xNorm: leadLine ? leadLine.x / pageWidth : undefined,
    headingKeyword,
    questionColXNorm,
    answerColXNorm,
    indicatorPhrase,
  };
}

function isRunningHeaderOrFooter(line: PageLine): boolean {
  const yNorm = line.y / line.pageHeight;
  if (yNorm < 0.055 || yNorm > 0.935) {
    const trimmed = line.text.trim();
    if (
      SECTION_HEADING_RE.test(trimmed) ||
      ANSWER_KEY_HEADING_RE.test(trimmed) ||
      QUESTION_STANDALONE_RE.test(trimmed) ||
      /^(?:Q\.?\s*(?:No\.?\s*)?[-–—]?|Ques(?:tion)?\.?\s*(?:No\.?\s*)?#?\s*)\s*0*\d{1,4}\b/i.test(
        trimmed
      )
    ) {
      return false;
    }
    if (/^(?:page\s*\d+|\d+\s*(?:of|\/)\s*\d+|\d+)$/i.test(trimmed) || line.fontSize <= 9.5) {
      return true;
    }
  }
  return false;
}

const TOC_COL_PAGE_RE = /^(?:page|pg\.?|page\s*no\.?|pg\.?\s*no\.?|p\.?\s*no\.?)$/i;
const TOC_COL_LABEL_RE =
  /^(?:chapter|ch\.?|section|sec\.?|unit|module|topic|title|contents?|name|subject|s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?|no\.?|#)$/i;

/**
 * Detects multi-column Table of Contents header rows such as:
 * "Chapter | Title | Page", "S.No. | Topic | Page No.", "Unit | Chapter Name | Pg".
 */
function isTocTableHeaderLine(line: PageLine): boolean {
  const text = line.text.trim();
  if (!text || text.length > 70) return false;
  if (detectQuestionAnswerTableColumns(line) || ANSWER_KEY_HEADING_RE.test(text)) return false;

  const cells = groupLineIntoCells(line, 0.85);
  const tokens =
    cells.length >= 2
      ? cells.map((c) => c.text.replace(/[|:]+/g, '').trim()).filter(Boolean)
      : text.split(/\s+/).filter(Boolean);

  if (tokens.length < 2 || tokens.length > 5) return false;

  let hasPageCol = false;
  let hasLabelCol = false;
  for (const tok of tokens) {
    if (TOC_COL_PAGE_RE.test(tok)) {
      hasPageCol = true;
    } else if (TOC_COL_LABEL_RE.test(tok)) {
      hasLabelCol = true;
    } else if (/^(?:chapter\s+name|topic\s+name|section\s+title)$/i.test(tok)) {
      hasLabelCol = true;
    } else {
      return false;
    }
  }
  return hasPageCol && hasLabelCol;
}

function isAutoTocPage(lines: PageLine[], isContinuation = false): boolean {
  if (lines.length < 2) return false;
  let tocLike = 0;
  let hasTocHeading = false;
  let hasTocTableHeader = false;
  let answerRowCount = 0;
  let contentLineCount = 0;
  const trailingNumbers: number[] = [];

  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;

    // Never classify an Answer Key page (e.g., "Correct Answers" + "Question | Correct Answer" on p. 8) as a TOC page
    if (
      (ANSWER_KEY_HEADING_RE.test(text) && text.length <= 48) ||
      detectQuestionAnswerTableColumns(line)
    ) {
      return false;
    }

    if (isRunningHeaderOrFooter(line)) continue;
    // Ignore tiny footer watermark lines like "Sold by @..."
    if (line.y / Math.max(1, line.pageHeight) > 0.88 && /(?:sold\s+by|@|telegram|t\.me\/|copyright)/i.test(text)) {
      continue;
    }

    contentLineCount++;

    if (isTocTableHeaderLine(line)) {
      hasTocTableHeader = true;
      continue;
    }

    if (
      extractStrictAnswerPairs(line) ||
      /^(?:Q\.?\s*(?:No\.?\s*)?|Ques(?:tion)?\.?\s*#?\s*|Item\s*#?\s*)\d{1,4}\b/i.test(text)
    ) {
      answerRowCount++;
    }

    if (TOC_HEADING_RE.test(text) && text.length <= 40) {
      hasTocHeading = true;
    }

    const dottedMatch = text.match(/\.{2,}\s*(\d{1,4})\s*$/);
    const lastSpan = line.spans.length >= 2 ? line.spans[line.spans.length - 1] : null;
    const rightColMatch: RegExpMatchArray | null =
      lastSpan && lastSpan.x > line.pageWidth * 0.55
        ? lastSpan.str.trim().match(/^(\d{1,4})$/)
        : null;

    if (dottedMatch || rightColMatch) {
      tocLike++;
      const matchedDigits = dottedMatch ? dottedMatch[1] : rightColMatch ? rightColMatch[1] : '0';
      const num = parseInt(matchedDigits, 10);
      trailingNumbers.push(num);
    }
  }

  // Reject pages dominated by Question/Answer rows
  if (!hasTocHeading && !hasTocTableHeader && answerRowCount >= 3 && answerRowCount >= tocLike * 0.4) {
    return false;
  }

  // Reject numeric answer tables whose trailing digits are non-monotonic option choices (1..5)
  if (!hasTocHeading && !hasTocTableHeader && trailingNumbers.length >= 4) {
    const allSmallChoices = trailingNumbers.every((n) => n >= 1 && n <= 5);
    let inversions = 0;
    for (let i = 1; i < trailingNumbers.length; i++) {
      if (trailingNumbers[i] < trailingNumbers[i - 1]) inversions++;
    }
    if (allSmallChoices && inversions >= 1) {
      return false;
    }
    if (inversions > Math.max(2, Math.floor(trailingNumbers.length * 0.35))) {
      return false;
    }
  }

  // A page with an explicit "Chapter | Title | Page" table header and >= 1 TOC row
  // (including final overflow TOC pages with only 1 remaining chapter row) is always a TOC page.
  if (hasTocTableHeader && tocLike >= 1 && answerRowCount === 0) {
    return true;
  }

  // Immediately following another TOC page, a short overflow page with 1–4 TOC rows is a continuation TOC page.
  if (
    isContinuation &&
    tocLike >= 1 &&
    answerRowCount === 0 &&
    contentLineCount <= 5 &&
    tocLike / Math.max(1, contentLineCount) >= 0.45
  ) {
    return true;
  }

  return (
    (hasTocHeading && tocLike >= 2) ||
    (contentLineCount >= 4 && tocLike / contentLineCount >= 0.45)
  );
}

/**
 * Extracts structured (title, printedPage) rows from automatic or user-selected Table of Contents pages.
 */
function extractTocEntriesFromPages(
  allPageLines: PageLine[][],
  tocPages: Set<number>,
  tocRegions: SelectedPdfRegion[]
): TocEntry[] {
  const entries: TocEntry[] = [];
  const seenNorm = new Set<string>();

  const sortedTocPages = Array.from(tocPages).sort((a, b) => a - b);

  for (const pageNum of sortedTocPages) {
    const rawLines = allPageLines[pageNum - 1] || [];
    const pageRegions = tocRegions.filter((r) => r.page === pageNum);

    // If the user dragged a specific non-tiny box on this TOC page, constrain to its Y span
    const activeRegions = pageRegions.filter((r) => r.y1 - r.y0 > 0.06);

    for (const line of rawLines) {
      if (isRunningHeaderOrFooter(line)) continue;
      if (isTocTableHeaderLine(line)) continue;
      if (activeRegions.length > 0) {
        const yNorm = line.y / line.pageHeight;
        const inside = activeRegions.some((r) => yNorm >= r.y0 - 0.02 && yNorm <= r.y1 + 0.02);
        if (!inside) continue;
      }

      const text = line.text.trim();
      if (text.length < 3) continue;
      if (TOC_HEADING_RE.test(text) && text.length <= 36) continue;
      if (/^(?:page|pg\.?|s\.?\s*no\.?|chapter|title|topic)\s*$/i.test(text)) continue;

      let title = text;
      let printedPage: number | undefined;

      // Pattern 1: Trailing page number after dotted leaders or whitespace: "Cardiology .... 12"
      const trailingMatch = text.match(/^(.+?)(?:\.{2,}|\s{2,}|\s+)(\d{1,4})\s*$/);
      if (trailingMatch) {
        const candidateTitle = trailingMatch[1].replace(/[.\-–—\s]+$/, '').trim();
        const pageVal = parseInt(trailingMatch[2], 10);
        if (candidateTitle.length >= 3 && pageVal >= 1 && pageVal <= 3000) {
          title = candidateTitle;
          printedPage = pageVal;
        }
      } else if (line.spans.length >= 2) {
        // Pattern 2: Right-aligned page number span
        const lastSpan = line.spans[line.spans.length - 1];
        const numMatch = lastSpan.str.trim().match(/^(\d{1,4})$/);
        if (numMatch && lastSpan.x > line.pageWidth * 0.5) {
          const leftText = line.spans
            .slice(0, -1)
            .map((s) => s.str)
            .join(' ')
            .replace(/[.\-–—\s]+$/, '')
            .trim();
          if (leftText.length >= 3) {
            title = leftText;
            printedPage = parseInt(numMatch[1], 10);
          }
        }
      }

      // Skip TOC rows that point to Answer Keys, Explanations, Preface, or pure numbers
      if (
        ANSWER_KEY_HEADING_RE.test(title) ||
        EXPLANATION_HEADING_RE.test(title) ||
        /^(?:preface|foreword|acknowledg|about\s+the\s+author|bibliography|appendix\s*index)/i.test(
          title
        ) ||
        /^\d+$/.test(title)
      ) {
        continue;
      }

      const cleanedTitle = cleanSectionTitle(title);
      const normalized = normalizeTitleForMatch(cleanedTitle);
      if (normalized.length < 2) continue;

      // If user explicitly marked TOC page, allow title-only entries too; otherwise require printedPage or explicit section phrasing
      if (
        printedPage === undefined &&
        tocRegions.length === 0 &&
        !SECTION_HEADING_RE.test(title)
      ) {
        continue;
      }

      if (!seenNorm.has(normalized)) {
        seenNorm.add(normalized);
        entries.push({
          title: cleanedTitle,
          normalized,
          printedPage,
          tocPage: pageNum,
          tocY: line.y,
        });
      }
    }
  }

  return entries;
}

function matchesCalibratedStyle(
  line: PageLine,
  sample: SelectedPdfRegion | undefined,
  strictX = false
): boolean {
  if (!sample) return false;
  if (sample.fontSize) {
    const tol = Math.max(1.8, sample.fontSize * 0.2);
    if (Math.abs(line.fontSize - sample.fontSize) > tol) return false;
  }
  if (sample.isBold && !line.isBold) return false;
  if (strictX && sample.xNorm !== undefined) {
    if (Math.abs(line.x / line.pageWidth - sample.xNorm) > 0.16) return false;
  }
  return true;
}

/**
 * Matches Table of Contents titles against actual PDF body pages (using fuzzy title recognition,
 * learned title style calibration, and consensus printed-page-to-PDF-page offset).
 */
function matchTocTitlesToBody(
  tocEntries: TocEntry[],
  allPageLines: PageLine[][],
  tocPages: Set<number>,
  pageHeights: Map<number, number>,
  medianFontSize: number,
  titleSample?: SelectedPdfRegion
): RawSectionBoundary[] {
  if (tocEntries.length === 0) return [];
  const totalPages = allPageLines.length;

  interface CandidateHit {
    page: number;
    y: number;
    pageHeight: number;
    score: number;
  }

  // Pass 1: Find candidate body lines for each TOC entry
  const candidatesByEntry: CandidateHit[][] = tocEntries.map(() => []);

  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const pageNum = pIdx + 1;
    if (tocPages.has(pageNum)) continue;
    const lines = allPageLines[pIdx];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isRunningHeaderOrFooter(line)) continue;
      if (line.text.length < 3 || line.text.length > 130) continue;
      if (QUESTION_START_RE.test(line.text)) continue;

      // Also consider two adjacent lines joined (for wrapped section titles)
      const nextLine = lines[i + 1];
      const wrappedText =
        nextLine && Math.abs(nextLine.y - line.y) < line.fontSize * 2.2
          ? `${line.text} ${nextLine.text}`
          : null;

      const styleMatch = matchesCalibratedStyle(line, titleSample, false);
      const isHeadingLike = line.fontSize >= medianFontSize * 1.15 || line.isBold || styleMatch;

      for (let eIdx = 0; eIdx < tocEntries.length; eIdx++) {
        const entry = tocEntries[eIdx];
        let sim = computeTitleSimilarity(entry.normalized, line.text);
        if (wrappedText) {
          sim = Math.max(sim, computeTitleSimilarity(entry.normalized, wrappedText));
        }

        const minThreshold = styleMatch ? 0.62 : isHeadingLike ? 0.72 : 0.88;
        if (sim >= minThreshold) {
          let bonus = 0;
          if (styleMatch) bonus += 0.25;
          if (line.fontSize >= medianFontSize * 1.25) bonus += 0.15;
          if (line.isBold) bonus += 0.08;
          if (line.y / line.pageHeight < 0.45) bonus += 0.05;

          candidatesByEntry[eIdx].push({
            page: pageNum,
            y: Math.max(0, line.y - line.fontSize),
            pageHeight: line.pageHeight,
            score: sim + bonus,
          });
        }
      }
    }
  }

  // Pass 2: Compute consensus printed-page -> PDF-page offset using top-scoring matches
  const offsets: number[] = [];
  for (let eIdx = 0; eIdx < tocEntries.length; eIdx++) {
    const entry = tocEntries[eIdx];
    if (entry.printedPage === undefined) continue;
    const hits = candidatesByEntry[eIdx];
    if (hits.length === 0) continue;
    const best = [...hits].sort((a, b) => b.score - a.score)[0];
    if (best.score >= 0.85) {
      offsets.push(best.page - entry.printedPage);
    }
  }
  offsets.sort((a, b) => a - b);
  const consensusOffset =
    offsets.length > 0 ? offsets[Math.floor(offsets.length / 2)] : 0;

  // Pass 3: Pick monotonic best body match for each TOC entry
  const resolved: RawSectionBoundary[] = [];
  let minAllowedPage = 1;

  for (let eIdx = 0; eIdx < tocEntries.length; eIdx++) {
    const entry = tocEntries[eIdx];
    const expectedPage =
      entry.printedPage !== undefined ? entry.printedPage + consensusOffset : undefined;

    const hits = candidatesByEntry[eIdx].filter((h) => h.page >= minAllowedPage);

    let chosen: CandidateHit | null = null;
    if (hits.length > 0) {
      chosen = [...hits].sort((a, b) => {
        const distPenaltyA =
          expectedPage !== undefined ? Math.min(0.45, Math.abs(a.page - expectedPage) * 0.06) : 0;
        const distPenaltyB =
          expectedPage !== undefined ? Math.min(0.45, Math.abs(b.page - expectedPage) * 0.06) : 0;
        return b.score - distPenaltyB - (a.score - distPenaltyA);
      })[0];
    }

    if (chosen) {
      resolved.push({
        title: entry.title,
        page: chosen.page,
        y: chosen.y,
        pageHeight: chosen.pageHeight,
        source: 'toc',
      });
      minAllowedPage = chosen.page;
    } else if (expectedPage !== undefined && expectedPage >= 1 && expectedPage <= totalPages) {
      const clampedPage = Math.max(minAllowedPage, Math.min(totalPages, expectedPage));
      resolved.push({
        title: entry.title,
        page: clampedPage,
        y: 0,
        pageHeight: pageHeights.get(clampedPage) || 792,
        source: 'toc',
      });
      minAllowedPage = clampedPage;
    }
  }

  return resolved;
}

async function resolveOutlineBoundaries(
  pdfDoc: PdfDocumentProxy,
  pageHeights: Map<number, number>
): Promise<RawSectionBoundary[]> {
  const boundaries: RawSectionBoundary[] = [];
  let outline: PdfOutlineItem[] | null = null;
  try {
    outline = await pdfDoc.getOutline();
  } catch {
    return boundaries;
  }
  if (!outline || outline.length === 0) return boundaries;

  const walk = async (items: PdfOutlineItem[], depth: number) => {
    for (const item of items) {
      const title = (item.title || '').replace(/\s+/g, ' ').trim();
      if (
        title &&
        depth <= 1 &&
        !ANSWER_KEY_HEADING_RE.test(title) &&
        !EXPLANATION_HEADING_RE.test(title) &&
        !TOC_HEADING_RE.test(title)
      ) {
        try {
          let destArray: unknown[] | null = null;
          if (typeof item.dest === 'string') {
            destArray = await pdfDoc.getDestination(item.dest);
          } else if (Array.isArray(item.dest)) {
            destArray = item.dest;
          }

          if (destArray && destArray[0]) {
            const pageIndex = await pdfDoc.getPageIndex(destArray[0]);
            const pageNum = pageIndex + 1;
            const pageH = pageHeights.get(pageNum) || 792;
            let yTop = 0;
            if (typeof destArray[3] === 'number') {
              yTop = Math.max(0, pageH - destArray[3]);
            }
            boundaries.push({
              title,
              page: pageNum,
              y: yTop,
              pageHeight: pageH,
              source: 'outline',
            });
          }
        } catch {
          // Ignore unresolvable bookmark destinations
        }
      }
      if (item.items && item.items.length > 0 && depth < 1) {
        await walk(item.items, depth + 1);
      }
    }
  };

  await walk(outline, 0);
  return boundaries;
}

interface LineCell {
  text: string;
  x0: number;
  x1: number;
  xCenter: number;
}

interface TableColumnPair {
  qMinNorm: number;
  qMaxNorm: number;
  qCenterNorm: number;
  aMinNorm: number;
  aMaxNorm: number;
  aCenterNorm: number;
}

interface TableColumnLayout {
  pairs: TableColumnPair[];
}

function groupLineIntoCells(line: PageLine, gapFactor = 1.05): LineCell[] {
  if (line.spans.length === 0) return [];
  const sorted = [...line.spans].sort((a, b) => a.x - b.x);
  const cells: LineCell[] = [];

  for (const span of sorted) {
    const str = span.str.trim();
    if (!str) continue;
    const prev = cells[cells.length - 1];
    const gap = prev ? span.x - prev.x1 : Infinity;
    const mergeThreshold = Math.max(10, span.fontSize * gapFactor);

    if (prev && gap <= mergeThreshold) {
      const sep = gap > Math.max(1.5, span.fontSize * 0.16) ? ' ' : '';
      prev.text = `${prev.text}${sep}${str}`.replace(/\s+/g, ' ').trim();
      prev.x1 = Math.max(prev.x1, span.x + span.width);
      prev.xCenter = (prev.x0 + prev.x1) / 2;
    } else {
      const x1 = span.x + span.width;
      cells.push({
        text: str,
        x0: span.x,
        x1,
        xCenter: (span.x + x1) / 2,
      });
    }
  }

  return cells;
}

function cleanAnswerCellToken(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:option|choice|ans(?:wer)?|key)\s*[:.\-–—]?\s*/i, '')
    .replace(/^[([]\s*/, '')
    .replace(/\s*[)\].:]+$/, '')
    .trim()
    .toUpperCase();
}

function parseQuestionCellNumber(raw: string): number | null {
  const cleaned = raw.trim();
  const match = cleaned.match(
    /^(?:(?:Q\.?\s*[-–—]?|Question\s*#?\s*|Item\s*#?\s*|#)\s*)?[([]?\s*0*(\d{1,4})\s*[)\].:\-]?$/i
  );
  if (!match) return null;
  const num = parseInt(match[1], 10);
  return num >= 1 && num <= 2000 ? num : null;
}

/**
 * Detects a structured table header line containing Question column(s) and Correct Answer column(s),
 * supporting both classic 2-column tables, repeated multi-pair grids, and tables with extra columns
 * (e.g. "Question | Topic | Correct Answer | Page").
 */
function detectQuestionAnswerTableColumns(line: PageLine): TableColumnLayout | null {
  const pageW = Math.max(1, line.pageWidth);
  const cells = groupLineIntoCells(line, 1.05);
  if (cells.length < 2) return null;

  const classified = cells.map((cell) => {
    const clean = cell.text.replace(/[|:]+/g, '').trim();
    const isQ = QUESTION_COL_HEADER_RE.test(clean);
    const isA = !isQ && ANSWER_COL_HEADER_RE.test(clean);
    return { cell, isQ, isA };
  });

  const pairs: TableColumnPair[] = [];
  for (let i = 0; i < classified.length; i++) {
    if (!classified[i].isQ) continue;
    // Find the first matching Answer / Correct Answer column to the right before the next Question column
    for (let j = i + 1; j < classified.length; j++) {
      if (classified[j].isQ) break;
      if (classified[j].isA) {
        const qCell = classified[i].cell;
        const aCell = classified[j].cell;
        pairs.push({
          qMinNorm: qCell.x0 / pageW,
          qMaxNorm: qCell.x1 / pageW,
          qCenterNorm: qCell.xCenter / pageW,
          aMinNorm: aCell.x0 / pageW,
          aMaxNorm: aCell.x1 / pageW,
          aCenterNorm: aCell.xCenter / pageW,
        });
        i = j;
        break;
      }
    }
  }

  return pairs.length > 0 ? { pairs } : null;
}

function inferColumnsFromDataRow(
  line: PageLine
): { qCenterNorm: number; aCenterNorm: number } | null {
  const pageW = Math.max(1, line.pageWidth);
  const cells = groupLineIntoCells(line, 0.85);
  if (cells.length < 2) return null;

  let qCell: LineCell | null = null;
  let aCell: LineCell | null = null;
  for (const cell of cells) {
    if (!qCell && parseQuestionCellNumber(cell.text) !== null) {
      qCell = cell;
      continue;
    }
    if (qCell && !aCell) {
      const ans = cleanAnswerCellToken(cell.text);
      if (VALID_ANSWER_TOKEN_RE.test(ans)) {
        aCell = cell;
        break;
      }
    }
  }

  if (qCell && aCell) {
    return {
      qCenterNorm: qCell.xCenter / pageW,
      aCenterNorm: aCell.xCenter / pageW,
    };
  }
  return null;
}

function buildCalibratedTableLayout(
  sample?: SelectedPdfRegion
): TableColumnLayout | null {
  if (sample?.questionColXNorm === undefined || sample?.answerColXNorm === undefined) {
    return null;
  }
  const qC = sample.questionColXNorm;
  const aC = sample.answerColXNorm;
  return {
    pairs: [
      {
        qMinNorm: Math.max(0, qC - 0.04),
        qMaxNorm: Math.min(1, qC + 0.04),
        qCenterNorm: qC,
        aMinNorm: Math.max(0, aC - 0.05),
        aMaxNorm: Math.min(1, aC + 0.05),
        aCenterNorm: aC,
      },
    ],
  };
}

/**
 * Extracts (Question n -> Correct Answer) mappings from a row using detected or calibrated
 * Question / Correct Answer table column geometry. Works even when extra columns (Topic, Page, etc.) exist.
 */
function extractPairsFromColumnTable(
  line: PageLine,
  layout: TableColumnLayout
): Array<{ qNo: string; numericNo: number; answer: string }> | null {
  const text = line.text.trim();
  if (!text) return null;
  if (
    EXPLANATION_HEADING_RE.test(text) ||
    ANSWER_KEY_HEADING_RE.test(text) ||
    SECTION_HEADING_RE.test(text)
  ) {
    return null;
  }
  if (
    /\b(?:because|therefore|however|incorrect|explains|describes|refers\s+to|is\s+correct|is\s+wrong)\b/i.test(
      text
    )
  ) {
    return null;
  }

  const pageW = Math.max(1, line.pageWidth);
  const cells = groupLineIntoCells(line, 0.78);
  if (cells.length < 2) return null;

  const matches: Array<{ qNo: string; numericNo: number; answer: string }> = [];

  for (const col of layout.pairs) {
    const colDist = Math.max(0.06, Math.abs(col.aCenterNorm - col.qCenterNorm));
    const qTolerance = Math.min(0.09, Math.max(0.045, colDist * 0.42));
    const aTolerance = Math.min(0.11, Math.max(0.05, colDist * 0.45));

    let bestQCell: LineCell | null = null;
    let bestQDist = Infinity;
    let bestACell: LineCell | null = null;
    let bestADist = Infinity;

    for (const cell of cells) {
      const cNorm = cell.xCenter / pageW;
      const lNorm = cell.x0 / pageW;
      const dQ = Math.min(
        Math.abs(cNorm - col.qCenterNorm),
        Math.abs(lNorm - col.qMinNorm),
        cNorm >= col.qMinNorm && cNorm <= col.qMaxNorm ? 0 : Infinity
      );
      const dA = Math.min(
        Math.abs(cNorm - col.aCenterNorm),
        Math.abs(lNorm - col.aMinNorm),
        cNorm >= col.aMinNorm && cNorm <= col.aMaxNorm ? 0 : Infinity
      );

      if (dQ <= qTolerance && dQ < dA && dQ < bestQDist && parseQuestionCellNumber(cell.text) !== null) {
        bestQDist = dQ;
        bestQCell = cell;
      }
      if (dA <= aTolerance && dA < dQ && dA < bestADist) {
        const cleanedAns = cleanAnswerCellToken(cell.text);
        if (VALID_ANSWER_TOKEN_RE.test(cleanedAns)) {
          bestADist = dA;
          bestACell = cell;
        }
      }
    }

    if (bestQCell && bestACell && bestQCell !== bestACell) {
      const num = parseQuestionCellNumber(bestQCell.text);
      const ans = cleanAnswerCellToken(bestACell.text);
      if (num !== null && VALID_ANSWER_TOKEN_RE.test(ans)) {
        matches.push({ qNo: String(num), numericNo: num, answer: ans });
      }
    }
  }

  return matches.length > 0 ? matches : null;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function learnIndicatorPhraseFromLine(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const builtin = trimmed.match(
    /(?:^|[\s.;)\-–—])((?:the\s+)?(?:correct\s+(?:answer|ans\.?|option|choice|key)|right\s+(?:answer|ans\.?|option)|best\s+(?:answer|option)|answer|ans\.?|key)(?:\s+is)?)\s*(?:[:=\-–—]|\s)+[([]?(?:option\s+|choice\s+)?(?:[A-E]|[1-5]|TRUE|FALSE|T|F)[)\]]?/i
  );
  if (builtin) {
    return builtin[1].replace(/\s+/g, ' ').trim();
  }
  const beforeColon = trimmed.match(/^([A-Za-z][A-Za-z\s.]{1,28}?)\s*[:=\-–—]\s*[([]?(?:[A-E]|[1-5]|TRUE|FALSE|T|F)[)\]]?\b/i);
  if (beforeColon) {
    return beforeColon[1].replace(/\s+/g, ' ').trim();
  }
  return null;
}

/**
 * Extracts explicit Correct Answer indicators such as:
 * - "1. Correct Answer: B", "Q1. Correct Option: (C)", "Question 1: Ans D"
 * - "Correct Answer: B", "The correct answer is (B).", "Correct Option: C", "Ans: D", "Key: A"
 * - "1. (B) is correct", "Option B is the correct answer"
 * - User-calibrated indicator phrases (e.g. "Best Choice: C")
 */
function extractCorrectAnswerIndicator(
  line: PageLine,
  customPhrase?: string
): { qNo?: string; numericNo?: number; answer: string } | null {
  const text = line.text.trim();
  if (!text || text.length > 180) return null;

  // Reject negative/distractor statements ("Option B is incorrect", "is not the correct answer")
  if (/\b(?:incorrect|not\s+(?:the\s+)?correct|wrong\s+(?:answer|option|choice))\b/i.test(text)) {
    return null;
  }

  // Optional leading Question n prefix on the same line
  let leadingNum: number | undefined;
  let body = text;
  const leadQMatch = text.match(
    /^(?:(?:Q\.?\s*[-–—]?|Question\s*#?\s*|Exp(?:lanation)?\.?\s*#?\s*|Sol(?:ution)?\.?\s*#?\s*|#)\s*0*(\d{1,4})\s*[.):\-–—]?\s+|[([]\s*0*(\d{1,4})\s*[)\]]\s+|0*(\d{1,4})\s*[.):\-–—]\s+)(.+)$/i
  );
  if (leadQMatch) {
    const rawNum = leadQMatch[1] || leadQMatch[2] || leadQMatch[3];
    const n = parseInt(rawNum, 10);
    if (n >= 1 && n <= 2000) {
      leadingNum = n;
      body = leadQMatch[4].trim();
    }
  }

  // 1. User-calibrated custom indicator phrase takes priority if present
  if (customPhrase && customPhrase.trim().length >= 2) {
    const customRe = new RegExp(
      `(?:^|\\b)${escapeRegExp(customPhrase.trim())}\\s*(?:is\\s+|[:=\\-–—]\\s*|\\s+)(?:option\\s+|choice\\s+)?[([]?\\s*([A-E](?:[,/&][A-E]){0,3}|[1-5]|TRUE|FALSE|T|F)\\s*[)\\]]?(?=[\\s.,;:]|$)`,
      'i'
    );
    const cm = body.match(customRe) || text.match(customRe);
    if (cm) {
      const ans = cm[1].toUpperCase();
      if (VALID_ANSWER_TOKEN_RE.test(ans)) {
        return {
          qNo: leadingNum !== undefined ? String(leadingNum) : undefined,
          numericNo: leadingNum,
          answer: ans,
        };
      }
    }
  }

  // 2. Explicit Correct Answer / Correct Option / Right Answer / Best Answer / Ans / Key indicators
  const explicitIndicatorRe =
    /(?:^|\b)(?:the\s+)?(?:correct\s*(?:ans(?:wer)?|opt(?:ion)?|choice|key)|right\s*(?:ans(?:wer)?|opt(?:ion)?)|best\s*(?:ans(?:wer)?|opt(?:ion)?)|ans(?:wer)?\.?|key)\s*(?:is\s+|[:=\-–—]\s*|\s+(?=[(]?[A-E1-5][)\s.,;]|TRUE|FALSE))(?:option\s+|choice\s+)?[([]?\s*([A-E](?:[,/&][A-E]){0,3}|[1-5]|TRUE|FALSE|T|F)\s*[)\]]?(?=[\s.,;:]|$)/i;
  const em = body.match(explicitIndicatorRe);
  if (em) {
    const ans = em[1].toUpperCase();
    // Require strong indicator wording (or colon/equals/leading Q#) for short "key"/"answer" words inside prose
    const matchedPhrase = em[0].toLowerCase();
    const isShortWord = /^(?:answer|ans\.?|key)\s+[a-e1-5t f]/i.test(matchedPhrase) && !/[:=\-–—]/.test(matchedPhrase);
    if (VALID_ANSWER_TOKEN_RE.test(ans) && (!isShortWord || body.length <= 36 || leadingNum !== undefined)) {
      return {
        qNo: leadingNum !== undefined ? String(leadingNum) : undefined,
        numericNo: leadingNum,
        answer: ans,
      };
    }
  }

  // 3. Verdict indicator form: "(B) is correct", "Option B is the correct answer", "Choice C is correct"
  const verdictRe =
    /^(?:(?:option|choice|answer)\s+)?[([]?\s*([A-E]|[1-5]|TRUE|FALSE)\s*[)\]]?\s+is\s+(?:the\s+)?(?:correct|right|best)(?:\s+(?:answer|option|choice))?(?=[\s.,;:]|$)/i;
  const vm = body.match(verdictRe);
  if (vm) {
    const ans = vm[1].toUpperCase();
    if (VALID_ANSWER_TOKEN_RE.test(ans)) {
      return {
        qNo: leadingNum !== undefined ? String(leadingNum) : undefined,
        numericNo: leadingNum,
        answer: ans,
      };
    }
  }

  return null;
}

/**
 * Complementary pass that extracts answers from Correct Answer indicators (e.g. "Correct Answer: B"
 * inside an Answers/Explanations block) without overwriting already-extracted tabular Answer Keys.
 */
function extractSectionIndicatorAnswers(
  lines: PageLine[],
  section: ParsedSection,
  calibration?: SectionCalibrationProfile
): void {
  const existingNums = new Set(section.answers.map((a) => a.numericNo));
  const customPhrase = calibration?.correctAnswerSample?.indicatorPhrase;
  const knownQuestionNums = new Set(section.questions.map((q) => q.numericNo));

  let inAnswerOrExplanationZone = Boolean(calibration?.correctAnswerSample);
  let activeQNum: number | null = null;
  let linesSinceQHeader = 999;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1];
    const text = line.text.trim();
    if (!text) continue;

    if (
      matchesAnswerKeyHeading(line, calibration?.answerKeySample) ||
      matchesExplanationStart(line, calibration?.explanationSample) ||
      Boolean(detectQuestionAnswerTableColumns(line))
    ) {
      inAnswerOrExplanationZone = true;
      activeQNum = null;
      linesSinceQHeader = 999;
      continue;
    }

    // Track explicit question/explanation numbering context (e.g. "1.", "Q1.", "Explanation 1:", "Solution 1")
    const explNumMatch = text.match(
      /^(?:Exp(?:lanation)?\.?|Sol(?:ution)?\.?|Ans(?:wer)?\.?|Q\.?|Question|#)\s*[-–—#]?\s*0*(\d{1,4})(?:\s*[.):\-–—]|\s|$)/i
    );
    const qHeaderHit = !explNumMatch ? detectQuestionOnLine(line, nextLine) : null;

    if (explNumMatch) {
      const n = parseInt(explNumMatch[1], 10);
      if (n >= 1 && n <= 2000) {
        activeQNum = n;
        linesSinceQHeader = 0;
      }
    } else if (qHeaderHit) {
      activeQNum = qHeaderHit.numericNo;
      linesSinceQHeader = 0;
    } else {
      linesSinceQHeader++;
    }

    const hit = extractCorrectAnswerIndicator(line, customPhrase);
    if (!hit) continue;

    // Determine target Question n: explicit same-line n takes priority, else recent question/explanation header
    const targetNum =
      hit.numericNo !== undefined
        ? hit.numericNo
        : activeQNum !== null && linesSinceQHeader <= 14
        ? activeQNum
        : null;

    if (targetNum === null || existingNums.has(targetNum)) continue;

    // Require either being inside the answer/explanation zone, having a strong "correct/right/best" phrase,
    // having calibrated a Correct Answer sample, or matching a known Question n in this section.
    const isStrongCorrectPhrase =
      /\b(?:correct|right|best)\b/i.test(text) || Boolean(customPhrase);
    if (
      inAnswerOrExplanationZone ||
      isStrongCorrectPhrase ||
      knownQuestionNums.has(targetNum)
    ) {
      existingNums.add(targetNum);
      section.answers.push({
        qNo: String(targetNum),
        numericNo: targetNum,
        answer: hit.answer,
        sourcePage: line.page,
        sourceY: line.y,
        sectionId: section.id,
        sourceKind: 'indicator',
      });
      if (!section.answerKeyPage) {
        section.answerKeyPage = line.page;
      }
    }
  }

  section.answers.sort((a, b) => a.numericNo - b.numericNo);
}

function isTableHeaderLine(line: PageLine): boolean {
  if (detectQuestionAnswerTableColumns(line)) return true;
  const tokens = line.spans.map((s) => s.str.trim()).filter(Boolean);
  if (tokens.length === 0) return false;
  const matched = tokens.filter((t) => TABLE_HEADER_TOKEN_RE.test(t));
  if (matched.length === tokens.length && tokens.length >= 1) return true;
  if (
    /^(?:q\.?\s*no\.?\s+(?:correct\s+)?ans(?:wer)?|question\s+(?:correct\s+)?answer|no\.?\s+(?:correct\s+)?key)/i.test(
      line.text
    )
  ) {
    return true;
  }
  return false;
}

function matchesAnswerKeyHeading(
  line: PageLine,
  answerKeySample?: SelectedPdfRegion
): boolean {
  const text = line.text.trim();
  if (!text || text.length > 56) return false;
  // Avoid matching mid-sentence lowercase continuations inside questions (e.g. "answers to this question...")
  if (/^[a-z]/.test(text)) return false;

  if (ANSWER_KEY_HEADING_RE.test(text) && !EXPLANATION_HEADING_RE.test(text)) {
    const words = text.split(/\s+/);
    if (
      words.length <= 6 &&
      !/\b(?:is|are|was|were|should|must|can|could|would|because|which|that)\b/i.test(text)
    ) {
      return true;
    }
  }
  if (answerKeySample?.headingKeyword) {
    const kw = answerKeySample.headingKeyword.toLowerCase();
    if (
      text.toLowerCase().startsWith(kw) &&
      (!answerKeySample.fontSize ||
        Math.abs(line.fontSize - answerKeySample.fontSize) <= Math.max(2.5, answerKeySample.fontSize * 0.25))
    ) {
      return true;
    }
  }
  return false;
}

function matchesExplanationStart(
  line: PageLine,
  explanationSample?: SelectedPdfRegion,
  requireHeadingShape = false
): boolean {
  const text = line.text.trim();
  if (!text || text.length > 64) return false;
  // Never match lowercase wrapped sentence lines (e.g. "solution of 10% KOH")
  if (/^[a-z]/.test(text)) return false;

  if (EXPLANATION_HEADING_RE.test(text)) {
    if (!requireHeadingShape) return true;
    const words = text.split(/\s+/);
    const hasSentenceVerb =
      /\b(?:is|are|was|were|of|for|in|to|with|shows?|indicates?|presents?|applied)\b/i.test(text);
    if (words.length <= 4 && !hasSentenceVerb) {
      return true;
    }
  }
  if (explanationSample?.headingKeyword) {
    const kw = explanationSample.headingKeyword.toLowerCase();
    if (text.toLowerCase().startsWith(kw)) {
      return true;
    }
  }
  if (
    explanationSample &&
    explanationSample.fontSize &&
    explanationSample.isBold &&
    line.isBold &&
    Math.abs(line.fontSize - explanationSample.fontSize) <= 1.5 &&
    text.length <= 50 &&
    !extractStrictAnswerPairs(line)
  ) {
    const kwSim = explanationSample.sampleText
      ? computeTitleSimilarity(
          normalizeTitleForMatch(explanationSample.sampleText.split('/')[0] || ''),
          text
        )
      : 0;
    if (kwSim >= 0.7) return true;
  }
  return false;
}

/**
 * Strictly extracts ONLY structured two-column (or multi-column paired) Q.No / Question n -> single option rows.
 * Returns null if the line contains prose explanations or non-tabular text.
 */
function extractStrictAnswerPairs(
  line: PageLine
): Array<{ qNo: string; numericNo: number; answer: string }> | null {
  const text = line.text.trim();
  if (!text) return null;

  if (
    /\b(?:is\s+correct|because|therefore|however|incorrect|option|choice|explains|describes|refers\s+to)\b/i.test(
      text
    )
  ) {
    return null;
  }

  // Group tightly kerned spans into logical cells first (handles ["Question", "1", "4"] -> ["Question 1", "4"])
  const cells = groupLineIntoCells(line, 0.9);
  if (cells.length >= 2 && cells.length % 2 === 0) {
    const cellPairs: Array<{ qNo: string; numericNo: number; answer: string }> = [];
    let allValid = true;
    for (let i = 0; i < cells.length; i += 2) {
      const num = parseQuestionCellNumber(cells[i].text);
      const ans = cleanAnswerCellToken(cells[i + 1].text);
      if (num !== null && VALID_ANSWER_TOKEN_RE.test(ans)) {
        cellPairs.push({ qNo: String(num), numericNo: num, answer: ans });
      } else {
        allValid = false;
        break;
      }
    }
    if (allValid && cellPairs.length > 0) {
      return cellPairs;
    }
  }

  const pairRegex =
    /(?:^|\s)(?:(?:Q\.?\s*[-–—]?|Question\s*#?\s*|Item\s*#?\s*|#)\s*)?0*(\d{1,4})\s*(?:[.):\-–—|]|\s+)\s*[([]?([A-E]|[1-5]|TRUE|FALSE|T|F|[A-E](?:[,/&][A-E]){1,3})[)\]]?(?=\s|$|[;,|])/gi;
  const matches: Array<{ qNo: string; numericNo: number; answer: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = pairRegex.exec(text)) !== null) {
    const num = parseInt(m[1], 10);
    const ans = m[2].toUpperCase();
    if (num > 0 && num <= 2000) {
      matches.push({ qNo: String(num), numericNo: num, answer: ans });
    }
  }

  if (matches.length > 0) {
    const stripped = text
      .replace(pairRegex, ' ')
      .replace(/[|,;.\-–—\s]+/g, '')
      .trim();
    if (stripped.length === 0) {
      return matches;
    }
  }

  return null;
}

/**
 * Streamlined, fault-tolerant Answer Key table extractor for a section's lines.
 * - Supports classic two-column keys, "Question n | Answer" tables, and multi-column Question/Correct Answer tables.
 * - Enforces the Hard Stop Rule once real tabular answers have been extracted so prose explanations are never misparsed.
 * - Recovers cleanly from zero-row false heading matches so an accidental heading word never blocks the real Answer Key table.
 */
function extractSectionAnswerTable(
  lines: PageLine[],
  section: ParsedSection,
  calibration?: SectionCalibrationProfile
): {
  answers: AnswerKeyEntry[];
  answerKeyPage?: number;
  firstAnswerBlockLineIndex: number;
  lastAnswerTableLineIndex: number;
  answerKeyStartCoords: Map<number, number>;
} {
  const answerKeySample = calibration?.answerKeySample;
  const explanationSample = calibration?.explanationSample;
  const calibratedTableLayout = buildCalibratedTableLayout(answerKeySample);

  const seenAnswers = new Map<number, AnswerKeyEntry>();
  const answerKeyStartCoords = new Map<number, number>();
  let answerKeyPage: number | undefined;
  let firstAnswerBlockLineIndex = lines.length;
  let lastAnswerTableLineIndex = -1;

  let inTableMode = false;
  let tableExtractedCount = 0;
  let nonTableStreak = 0;
  let activeTableLayout: TableColumnLayout | null = calibratedTableLayout;
  let pendingStartLineIndex: number | null = null;
  let pendingStartCoord: { page: number; y: number } | null = null;

  const resetPendingTable = () => {
    inTableMode = false;
    nonTableStreak = 0;
    pendingStartLineIndex = null;
    pendingStartCoord = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.trim();
    if (!text) continue;

    if (
      line.page === section.startPage &&
      Math.abs(line.y - section.startY) < 24 &&
      computeTitleSimilarity(normalizeTitleForMatch(section.title), text) >= 0.78
    ) {
      continue;
    }

    const insideSelectedKeyBox =
      answerKeySample &&
      line.page === answerKeySample.page &&
      line.y / line.pageHeight >= answerKeySample.y0 - 0.02 &&
      line.y / line.pageHeight <= answerKeySample.y1 + 0.02;

    const detectedCols = detectQuestionAnswerTableColumns(line);
    const isKeyHeading = matchesAnswerKeyHeading(line, answerKeySample);

    if (!inTableMode) {
      const boxRowMatch =
        insideSelectedKeyBox &&
        (Boolean(extractStrictAnswerPairs(line)) ||
          Boolean(activeTableLayout && extractPairsFromColumnTable(line, activeTableLayout)));

      if (isKeyHeading || detectedCols || boxRowMatch) {
        inTableMode = true;
        tableExtractedCount = 0;
        nonTableStreak = 0;
        if (detectedCols) {
          activeTableLayout = detectedCols;
        }
        pendingStartLineIndex = i;
        pendingStartCoord = { page: line.page, y: line.y };
        if (isKeyHeading || detectedCols || !boxRowMatch) {
          continue;
        }
      } else {
        continue;
      }
    }

    // Inside Answer Key table mode
    if (detectedCols) {
      activeTableLayout = detectedCols;
      nonTableStreak = 0;
      continue;
    }

    if (isTableHeaderLine(line)) {
      nonTableStreak = 0;
      continue;
    }

    // Hard Stop Rule 1: Explanation heading begins
    if (matchesExplanationStart(line, explanationSample, true)) {
      if (tableExtractedCount > 0) {
        break; // Hard stop once real tabular keys are done
      }
      // False-start with 0 keys extracted: reset cleanly and keep looking
      resetPendingTable();
      continue;
    }

    // Priority 1: Strict paired / "Question n | Answer" rows
    // Priority 2: Column-aware Question + Correct Answer table rows (supports extra columns)
    const strictPairs = extractStrictAnswerPairs(line);
    const colPairs =
      !strictPairs && activeTableLayout
        ? extractPairsFromColumnTable(line, activeTableLayout)
        : null;
    const pairs = strictPairs || colPairs;
    const sourceKind: AnswerKeyEntry['sourceKind'] = strictPairs ? 'table' : 'column-table';

    if (pairs && pairs.length > 0) {
      nonTableStreak = 0;
      lastAnswerTableLineIndex = i;
      if (!answerKeyPage) answerKeyPage = line.page;
      if (firstAnswerBlockLineIndex === lines.length) {
        firstAnswerBlockLineIndex = pendingStartLineIndex ?? i;
      }
      if (pendingStartCoord && !answerKeyStartCoords.has(pendingStartCoord.page)) {
        answerKeyStartCoords.set(pendingStartCoord.page, pendingStartCoord.y);
      }
      if (!answerKeyStartCoords.has(line.page)) {
        answerKeyStartCoords.set(line.page, line.y);
      }
      for (const pair of pairs) {
        if (!seenAnswers.has(pair.numericNo)) {
          tableExtractedCount++;
          seenAnswers.set(pair.numericNo, {
            qNo: pair.qNo,
            numericNo: pair.numericNo,
            answer: pair.answer,
            sourcePage: line.page,
            sourceY: line.y,
            sectionId: section.id,
            sourceKind,
          });
        }
      }
      continue;
    }

    // Hard Stop Rule 2: Multi-line prose explanation begins
    if (isProseExplanationLine(line)) {
      if (tableExtractedCount > 0) {
        break;
      }
      // 0 keys were extracted before prose -> that heading was a false trigger, keep scanning!
      resetPendingTable();
      continue;
    }

    nonTableStreak++;
    if (tableExtractedCount > 0 && nonTableStreak >= 2) {
      break;
    }
    if (tableExtractedCount === 0 && nonTableStreak >= 4) {
      resetPendingTable();
    }
  }

  return {
    answers: Array.from(seenAnswers.values()).sort((a, b) => a.numericNo - b.numericNo),
    answerKeyPage,
    firstAnswerBlockLineIndex: seenAnswers.size > 0 ? firstAnswerBlockLineIndex : lines.length,
    lastAnswerTableLineIndex: seenAnswers.size > 0 ? lastAnswerTableLineIndex : -1,
    answerKeyStartCoords,
  };
}

function isProseExplanationLine(line: PageLine): boolean {
  const text = line.text.trim();
  if (!text) return false;
  if (EXPLANATION_HEADING_RE.test(text)) return true;
  const words = text.split(/\s+/);
  if (words.length >= 7) return true;
  if (text.length > 58) return true;
  if (
    /\b(?:is\s+correct|because|therefore|choice\s+[A-E]|option\s+[A-E]|patient|presents)\b/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

interface QuestionDetectionHit {
  qNo: string;
  numericNo: number;
  hasExplicitPrefix: boolean;
  confidence: number;
}

function detectQuestionOnLine(
  line: PageLine,
  nextLine?: PageLine
): QuestionDetectionHit | null {
  const xRatio = line.x / Math.max(1, line.pageWidth);
  const isLeftAligned = xRatio <= 0.3 || (xRatio >= 0.45 && xRatio <= 0.58);

  const text = line.text.trim();
  if (!text) return null;
  // Exclude option lines like "A. ..." or "(A) ..."
  if (/^(?:[([]?[A-E][)\].:])\s+/i.test(text)) return null;
  // Exclude pure answer-key pairs on a line
  if (extractStrictAnswerPairs(line)) return null;

  // Standalone explicit heading line like "Question 12:", "Q. 12", "Ques 12:"
  // Works reliably even when the stem starts on the next page (page-break split),
  // after an embedded clinical image/diagram, or across a bottom watermark.
  const standaloneMatch = xRatio <= 0.65 ? text.match(QUESTION_STANDALONE_RE) : null;
  if (standaloneMatch) {
    const num = parseInt(standaloneMatch[1], 10);
    if (num >= 1 && num <= 2000) {
      // Only reject if immediately followed on the same page by a single bare Answer Key token
      // (a split 2-line Answer Key table row like "Question 12" followed directly by "B").
      const isTwoLineAnswerKeyRow =
        Boolean(nextLine) &&
        nextLine!.page === line.page &&
        nextLine!.y - line.y > 0 &&
        nextLine!.y - line.y <= Math.max(26, line.fontSize * 2.4) &&
        VALID_ANSWER_TOKEN_RE.test(nextLine!.text.trim());
      if (!isTwoLineAnswerKeyRow) {
        return {
          qNo: String(num),
          numericNo: num,
          hasExplicitPrefix: true,
          confidence: 7.5 + (line.isBold ? 1.5 : 0),
        };
      }
    }
  }

  if (!isLeftAligned) return null;

  const directMatch = text.match(QUESTION_START_RE);
  if (directMatch) {
    const rawNum = directMatch[1] || directMatch[2] || directMatch[3];
    const rest = (directMatch[4] || '').trim();
    const num = parseInt(rawNum, 10);
    if (num >= 1 && num <= 2000 && rest.length >= 2 && !VALID_ANSWER_TOKEN_RE.test(rest)) {
      const hasExplicitPrefix = Boolean(directMatch[1]);
      const marginBonus = xRatio <= 0.18 || (xRatio >= 0.47 && xRatio <= 0.54) ? 2 : 0;
      const styleBonus = line.isBold ? 1.5 : 0;
      return {
        qNo: String(num),
        numericNo: num,
        hasExplicitPrefix,
        confidence: (hasExplicitPrefix ? 6 : 3.5) + marginBonus + styleBonus,
      };
    }
  }

  // Gutter-separated numeric span (e.g., first span "12" or "01." in left margin, stem in next span)
  if (line.spans.length >= 2) {
    const first = line.spans[0].str.trim();
    const second = line.spans[1].str.trim();
    const bareMatch = first.match(QUESTION_BARE_SPAN_RE);
    if (bareMatch && second.length > 3 && !VALID_ANSWER_TOKEN_RE.test(second)) {
      const rawNum = bareMatch[1] || bareMatch[2] || bareMatch[3];
      const num = parseInt(rawNum, 10);
      if (num >= 1 && num <= 2000) {
        const hasExplicitPrefix = Boolean(bareMatch[1]);
        return {
          qNo: String(num),
          numericNo: num,
          hasExplicitPrefix,
          confidence: (hasExplicitPrefix ? 5.5 : 3) + (line.spans[0].isBold ? 1 : 0),
        };
      }
    }
  }

  return null;
}

interface CandidateQuestionAnchor {
  anchor: QuestionAnchor;
  hasExplicitPrefix: boolean;
  confidence: number;
  orderIndex: number;
}

function selectBestQuestionAnchors(
  candidatesByNum: Map<number, CandidateQuestionAnchor[]>,
  expectedAnswerNums: Set<number>
): QuestionAnchor[] {
  const nums = Array.from(candidatesByNum.keys()).sort((a, b) => a - b);
  if (nums.length === 0) return [];

  // First pick strong unambiguous anchors (single candidate, or explicit prefix / in answer key)
  const chosen = new Map<number, CandidateQuestionAnchor>();
  for (const num of nums) {
    const list = candidatesByNum.get(num)!;
    if (list.length === 1) {
      chosen.set(num, list[0]);
    }
  }

  // Resolve multi-candidate numbers by checking monotonic fit between neighboring Question n positions
  for (const num of nums) {
    const list = candidatesByNum.get(num)!;
    if (list.length <= 1) continue;

    let prevPos: number | null = null;
    for (let k = num - 1; k >= Math.max(1, num - 5); k--) {
      const p = chosen.get(k);
      if (p) {
        prevPos = p.anchor.page + p.anchor.yNorm;
        break;
      }
    }

    let nextPos: number | null = null;
    for (let k = num + 1; k <= num + 5; k++) {
      const n = chosen.get(k);
      if (n) {
        nextPos = n.anchor.page + n.anchor.yNorm;
        break;
      }
    }

    let best = list[0];
    let bestScore = -Infinity;
    for (const cand of list) {
      const pos = cand.anchor.page + cand.anchor.yNorm;
      let score = cand.confidence;
      if (prevPos !== null && pos >= prevPos) score += 4;
      if (prevPos !== null && pos < prevPos) score -= 5;
      if (nextPos !== null && pos <= nextPos) score += 4;
      if (nextPos !== null && pos > nextPos) score -= 5;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    chosen.set(num, best);
  }

  // If the section has a reliable Answer Key set (>= 3 entries), prune obvious sub-list false positives
  // that do not match any Answer Key n and lack an explicit Q/Question prefix.
  const result: QuestionAnchor[] = [];
  const hasReliableKeySet = expectedAnswerNums.size >= 3;
  let maxKeyNum = 0;
  let minKeyNum = Infinity;
  for (const n of expectedAnswerNums) {
    if (n > maxKeyNum) maxKeyNum = n;
    if (n < minKeyNum) minKeyNum = n;
  }

  for (const num of nums) {
    const pick = chosen.get(num);
    if (!pick) continue;
    if (
      hasReliableKeySet &&
      !expectedAnswerNums.has(num) &&
      !pick.hasExplicitPrefix &&
      (num < minKeyNum || num > maxKeyNum)
    ) {
      continue;
    }
    result.push(pick.anchor);
  }

  result.sort((a, b) => a.numericNo - b.numericNo);
  return result;
}

interface CandidateExplanationAnchor {
  anchor: ExplanationAnchor;
  confidence: number;
  lineIndex: number;
}

const STEM_STOP_WORDS = new Set([
  'what',
  'which',
  'when',
  'where',
  'with',
  'from',
  'that',
  'this',
  'these',
  'those',
  'most',
  'likely',
  'following',
  'except',
  'true',
  'false',
  'about',
  'patient',
  'presents',
  'years',
  'year',
  'male',
  'female',
  'history',
  'diagnosis',
  'best',
  'next',
  'step',
  'question',
  'correct',
  'option',
  'answer',
  'explanation',
  'solution',
]);

function extractStemContentTokens(raw: string): Set<string> {
  const cleaned = raw
    .replace(/^(?:(?:Q\.?\s*[-–—]?|Question\s*#?\s*|#)\s*\d{1,4}|\d{1,4}\s*[.):])\s*/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ');
  const tokens = new Set<string>();
  for (const w of cleaned.split(/\s+/)) {
    if (w.length >= 4 && !STEM_STOP_WORDS.has(w) && !/^\d+$/.test(w)) {
      tokens.add(w);
    }
  }
  return tokens;
}

function computeStemTokenOverlap(qTokens: Set<string>, candTokens: Set<string>): number {
  if (qTokens.size < 3 || candTokens.size < 3) return 0;
  let shared = 0;
  for (const t of qTokens) {
    if (candTokens.has(t)) shared++;
  }
  if (shared < 3) return 0;
  return shared / Math.min(qTokens.size, candTokens.size);
}

const EXPLICIT_EXPL_NUM_RE =
  /^(?:(?:detailed\s+)?(?:sol(?:ution)?|exp(?:lanation)?|ans(?:wer)?|rationale|discussion|hint|comment)s?\.?\s*(?:for|to|of)?\s*(?:question|ques\.?|q\.?|#)?\s*[-–—#:]?\s*0*(\d{1,4})|(?:q\.?\s*[-–—]?|question\s*#?\s*)0*(\d{1,4})\s*(?:[-–—:.)]|\s)+(?:detailed\s+)?(?:sol(?:ution)?|exp(?:lanation)?|ans(?:wer)?|rationale|correct|discussion))(?:\b|[.):\-–—]|$)/i;

const EXPLANATION_ZONE_Q_HEADER_RE =
  /^(?:question\s*#?\s*|ques\.?\s*#?\s*|q\.?\s*[-–—#]?\s*)0*(\d{1,4})(?:\s*[.):\-–—]|\s|$)/i;

const UNNUMBERED_EXPL_MARKER_RE =
  /^(?:(?:detailed\s+)?(?:explanation|solution|rationale|discussion|answer\s+explanation)|exp\.?|sol\.?)\s*[:.\-–—]?(\s|$)/i;

/**
 * Globally optimal monotonic Dynamic Programming selector for Explanation anchors.
 * Prevents numbered sub-lists inside explanation prose (e.g. "1. Epidermis 2. Dermis")
 * from overriding real Explanation n headers while tolerating missing explanations.
 */
function selectBestExplanationAnchors(
  expectedNums: number[],
  candidatesByNum: Map<number, CandidateExplanationAnchor[]>
): ExplanationAnchor[] {
  const orderedNums = expectedNums.filter((n) => (candidatesByNum.get(n)?.length ?? 0) > 0);
  if (orderedNums.length === 0) return [];

  // Limit per-number candidates to top 6 by confidence to keep DP ultra-fast
  const candLists: CandidateExplanationAnchor[][] = orderedNums.map((n) => {
    const list = [...(candidatesByNum.get(n) || [])];
    list.sort((a, b) => b.confidence - a.confidence || a.lineIndex - b.lineIndex);
    return list.slice(0, 6);
  });

  // DP over (itemIdx, candidateIdx): best strictly increasing chain across orderedNums
  const dpScore: number[][] = candLists.map((list) => list.map((c) => c.confidence));
  const dpPrev: Array<Array<{ itemIdx: number; candIdx: number } | null>> = candLists.map((list) =>
    list.map(() => null)
  );

  let bestGlobalScore = -Infinity;
  let bestGlobalEnd: { itemIdx: number; candIdx: number } | null = null;

  for (let i = 0; i < candLists.length; i++) {
    for (let c = 0; c < candLists[i].length; c++) {
      const curr = candLists[i][c];
      const currPos = curr.anchor.page + curr.anchor.yNorm;

      let bestPrevScore = 0;
      let bestPrevPtr: { itemIdx: number; candIdx: number } | null = null;

      for (let pi = 0; pi < i; pi++) {
        for (let pc = 0; pc < candLists[pi].length; pc++) {
          const prev = candLists[pi][pc];
          if (prev.lineIndex >= curr.lineIndex) continue;
          const prevPos = prev.anchor.page + prev.anchor.yNorm;
          if (prevPos >= currPos) continue;

          // Slight bonus when explanations have realistic spacing rather than tightly packed 1-line bullet lists
          const spacingBonus = curr.lineIndex - prev.lineIndex >= 3 ? 0.6 : 0;
          const total = dpScore[pi][pc] + spacingBonus;
          if (total > bestPrevScore) {
            bestPrevScore = total;
            bestPrevPtr = { itemIdx: pi, candIdx: pc };
          }
        }
      }

      dpScore[i][c] = bestPrevScore + curr.confidence;
      dpPrev[i][c] = bestPrevPtr;

      if (dpScore[i][c] > bestGlobalScore) {
        bestGlobalScore = dpScore[i][c];
        bestGlobalEnd = { itemIdx: i, candIdx: c };
      }
    }
  }

  const picked: ExplanationAnchor[] = [];
  let cursor = bestGlobalEnd;
  while (cursor) {
    picked.push(candLists[cursor.itemIdx][cursor.candIdx].anchor);
    cursor = dpPrev[cursor.itemIdx][cursor.candIdx];
  }

  picked.reverse();
  picked.sort((a, b) => a.numericNo - b.numericNo);
  return picked;
}

/**
 * Computes clean bounding heights for a section's Explanation anchors so highlight flashes frame each block.
 */
function finalizeExplanationHeights(explanations: ExplanationAnchor[]): void {
  const byPage = new Map<number, ExplanationAnchor[]>();
  for (const exp of explanations) {
    const list = byPage.get(exp.page) || [];
    list.push(exp);
    byPage.set(exp.page, list);
  }

  for (const pageExps of byPage.values()) {
    pageExps.sort((a, b) => a.y - b.y);
    for (let idx = 0; idx < pageExps.length; idx++) {
      const curr = pageExps[idx];
      const nextExp = pageExps[idx + 1];
      const bottomY = nextExp
        ? nextExp.y - 8
        : Math.min(curr.pageHeight * 0.92, curr.y + 185);
      const computedHeight = Math.max(44, bottomY - curr.y);
      curr.height = computedHeight;
      curr.heightNorm = computedHeight / curr.pageHeight;
    }
  }
}

/**
 * Multi-signal Explanation-to-Question mapping engine for a section:
 * 1. Locates the post-Answer-Key (or post-Explanation-heading) Explanation Zone.
 * 2. Combines explicit explanation headers ("Solution for Question n", "Explanation n"),
 *    repeated question-stem similarity matching, post-key numbered headers with indicator verification,
 *    and sequential unnumbered marker fallback.
 * 3. Resolves candidate ambiguity with globally optimal monotonic DP.
 * 4. Falls back to inline/interleaved explanations between consecutive questions when needed.
 */
function extractSectionExplanations(
  lines: PageLine[],
  section: ParsedSection,
  firstAnswerBlockLineIndex: number,
  lastAnswerTableLineIndex: number,
  questionLineIndexByNum: Map<number, number>,
  calibration?: SectionCalibrationProfile
): {
  explanations: ExplanationAnchor[];
  explanationStartPage?: number;
} {
  const expectedSet = new Set<number>();
  for (const q of section.questions) expectedSet.add(q.numericNo);
  for (const a of section.answers) expectedSet.add(a.numericNo);
  const expectedNums = Array.from(expectedSet).sort((a, b) => a - b);
  if (expectedNums.length === 0 || lines.length === 0) {
    return { explanations: [] };
  }

  const answerByNum = new Map<number, string>();
  for (const a of section.answers) {
    answerByNum.set(a.numericNo, a.answer.toUpperCase());
  }

  // Build question stem content fingerprints from the Question Zone
  const stemTokensByNum = new Map<number, Set<string>>();
  for (const q of section.questions) {
    const qIdx = questionLineIndexByNum.get(q.numericNo);
    if (qIdx === undefined) continue;
    const l0 = lines[qIdx];
    const l1 = lines[qIdx + 1];
    const combined =
      l1 && l1.page === l0.page && l1.y - l0.y < l0.fontSize * 2.6
        ? `${l0.text} ${l1.text}`
        : l0.text;
    const tokens = extractStemContentTokens(combined);
    if (tokens.size >= 3) {
      stemTokensByNum.set(q.numericNo, tokens);
    }
  }

  const explanationSample = calibration?.explanationSample;
  const customIndicatorPhrase = calibration?.correctAnswerSample?.indicatorPhrase;

  // Determine where the Post-Key / Post-Question Explanation Zone begins
  let explanationZoneStart = -1;
  let explanationStartPage: number | undefined;

  if (lastAnswerTableLineIndex >= 0 && lastAnswerTableLineIndex + 1 < lines.length) {
    explanationZoneStart = lastAnswerTableLineIndex + 1;
    explanationStartPage = lines[explanationZoneStart]?.page;
  } else {
    // Look for a standalone Explanation section heading after the first detected question
    const firstQIdx =
      questionLineIndexByNum.size > 0
        ? Math.min(...Array.from(questionLineIndexByNum.values()))
        : 0;
    for (let i = firstQIdx + 1; i < lines.length; i++) {
      if (matchesExplanationStart(lines[i], explanationSample, true)) {
        explanationZoneStart = i + 1;
        explanationStartPage = lines[i].page;
        break;
      }
    }
  }

  const candidatesByNum = new Map<number, CandidateExplanationAnchor[]>();
  const addCandidate = (
    num: number,
    line: PageLine,
    lineIndex: number,
    confidence: number,
    matchSource: ExplanationAnchor['matchSource']
  ) => {
    const topY = Math.max(0, line.y - line.fontSize * 1.1);
    const preview = line.text.trim().slice(0, 90);
    const anchor: ExplanationAnchor = {
      qNo: String(num),
      numericNo: num,
      page: line.page,
      x: line.x,
      y: topY,
      height: 140,
      pageWidth: line.pageWidth,
      pageHeight: line.pageHeight,
      yNorm: topY / line.pageHeight,
      heightNorm: 140 / line.pageHeight,
      sectionId: section.id,
      preview,
      matchSource,
    };
    const list = candidatesByNum.get(num) || [];
    // Deduplicate candidates on the same line (keep higher confidence)
    const sameLine = list.find((c) => c.lineIndex === lineIndex);
    if (sameLine) {
      if (confidence > sameLine.confidence) {
        sameLine.confidence = confidence;
        sameLine.anchor = anchor;
      }
      return;
    }
    list.push({ anchor, confidence, lineIndex });
    candidatesByNum.set(num, list);
  };

  const unnumberedMarkers: Array<{ line: PageLine; lineIndex: number }> = [];

  // Pass 1: Scan the Post-Key / Post-Question Explanation Zone
  if (explanationZoneStart >= 0 && explanationZoneStart < lines.length) {
    for (let i = explanationZoneStart; i < lines.length; i++) {
      const line = lines[i];
      const nextLine = lines[i + 1];
      const text = line.text.trim();
      if (!text) continue;

      // Skip standalone section-wide "Explanations" / "Detailed Solutions" banner line
      if (
        matchesExplanationStart(line, explanationSample, true) &&
        !/\d/.test(text) &&
        text.split(/\s+/).length <= 4
      ) {
        if (!explanationStartPage) explanationStartPage = line.page;
        continue;
      }

      const xRatio = line.x / Math.max(1, line.pageWidth);
      const isLeftAligned = xRatio <= 0.3 || (xRatio >= 0.45 && xRatio <= 0.58);
      const matchesCalibratedExpl = Boolean(
        explanationSample && matchesCalibratedStyle(line, explanationSample, false)
      );

      // Helper: look ahead 0..4 lines for an answer indicator or explanation cue
      const lookaheadContext = (): {
        hasAnswerCue: boolean;
        matchesExpectedAnsFor: (n: number) => boolean;
        hasExplanationWord: boolean;
      } => {
        let hasAnswerCue = false;
        let hasExplanationWord = false;
        const foundAnswers = new Set<string>();
        for (let k = 0; k <= 4 && i + k < lines.length; k++) {
          const lk = lines[i + k];
          if (k > 0 && lk.page !== line.page && lk.page > line.page + 1) break;
          const t = lk.text.trim();
          if (UNNUMBERED_EXPL_MARKER_RE.test(t) || /\b(?:explanation|solution|rationale)\b/i.test(t)) {
            hasExplanationWord = true;
          }
          const ind = extractCorrectAnswerIndicator(lk, customIndicatorPhrase);
          if (ind) {
            hasAnswerCue = true;
            foundAnswers.add(ind.answer.toUpperCase());
          }
        }
        return {
          hasAnswerCue,
          hasExplanationWord,
          matchesExpectedAnsFor: (n: number) => {
            const expAns = answerByNum.get(n);
            return Boolean(expAns && foundAnswers.has(expAns));
          },
        };
      };

      // Signal 1: Explicit Explanation Header ("Solution for Question 1", "Explanation 1:", "Q1 Solution")
      const explicitMatch = text.match(EXPLICIT_EXPL_NUM_RE);
      if (explicitMatch) {
        const rawNum = explicitMatch[1] || explicitMatch[2];
        const num = parseInt(rawNum, 10);
        if (expectedSet.has(num)) {
          const ctx = lookaheadContext();
          const bonus =
            (line.isBold ? 1.2 : 0) +
            (matchesCalibratedExpl ? 1.8 : 0) +
            (ctx.matchesExpectedAnsFor(num) ? 1.5 : 0);
          addCandidate(num, line, i, 10.5 + bonus, 'explicit-header');
          continue;
        }
      }

      // Signal 1b: Explicit "Question n" / "Q. n" header inside the Explanation Zone (e.g. Prepladder)
      const zoneQMatch = isLeftAligned ? text.match(EXPLANATION_ZONE_Q_HEADER_RE) : null;
      if (zoneQMatch && !extractStrictAnswerPairs(line)) {
        const num = parseInt(zoneQMatch[1], 10);
        if (expectedSet.has(num)) {
          const ctx = lookaheadContext();
          const bonus =
            (line.isBold ? 1.2 : 0) +
            (matchesCalibratedExpl ? 1.5 : 0) +
            (ctx.hasAnswerCue ? 1.5 : 0) +
            (ctx.hasExplanationWord ? 1.0 : 0) +
            (ctx.matchesExpectedAnsFor(num) ? 1.5 : 0);
          addCandidate(num, line, i, 9.5 + bonus, 'explicit-header');
          continue;
        }
      }

      // Signal 2: Numbered Explanation Header after Answer Key ("1. Correct Option...", "1) ...", "(1) ...")
      if (isLeftAligned && !extractStrictAnswerPairs(line)) {
        const qHit = detectQuestionOnLine(line, nextLine);
        if (qHit && expectedSet.has(qHit.numericNo)) {
          const ctx = lookaheadContext();
          const marginBonus = xRatio <= 0.18 || (xRatio >= 0.47 && xRatio <= 0.54) ? 1.5 : 0;
          const styleBonus = (line.isBold ? 1.5 : 0) + (matchesCalibratedExpl ? 2.0 : 0);
          const cueBonus =
            (ctx.hasAnswerCue ? 2.0 : 0) +
            (ctx.hasExplanationWord ? 1.0 : 0) +
            (ctx.matchesExpectedAnsFor(qHit.numericNo) ? 1.8 : 0);
          const proseBonus = text.length >= 34 ? 0.8 : 0;
          const base = qHit.hasExplicitPrefix ? 8.0 : 5.5;
          addCandidate(
            qHit.numericNo,
            line,
            i,
            base + marginBonus + styleBonus + cueBonus + proseBonus,
            'numbered-after-key'
          );
        }
      }

      // Signal 3: Repeated Question Stem Match inside Explanation Zone
      if (stemTokensByNum.size > 0 && text.length >= 22) {
        const combined =
          nextLine && nextLine.page === line.page && nextLine.y - line.y < line.fontSize * 2.6
            ? `${text} ${nextLine.text.trim()}`
            : text;
        const candTokens = extractStemContentTokens(combined);
        if (candTokens.size >= 3) {
          let bestNum: number | null = null;
          let bestOverlap = 0;
          for (const [qNum, qTokens] of stemTokensByNum.entries()) {
            const overlap = computeStemTokenOverlap(qTokens, candTokens);
            if (overlap >= 0.62 && overlap > bestOverlap) {
              bestOverlap = overlap;
              bestNum = qNum;
            }
          }
          if (bestNum !== null) {
            // Anchor on the preceding line if it's a Question/Solution header for the same number
            const prevLine = lines[i - 1];
            const usePrev =
              prevLine &&
              prevLine.page === line.page &&
              line.y - prevLine.y < line.fontSize * 3 &&
              (EXPLICIT_EXPL_NUM_RE.test(prevLine.text.trim()) ||
                EXPLANATION_ZONE_Q_HEADER_RE.test(prevLine.text.trim()));
            const anchorLine = usePrev ? prevLine : line;
            const anchorIdx = usePrev ? i - 1 : i;
            addCandidate(bestNum, anchorLine, anchorIdx, 8.8 + bestOverlap * 2, 'stem-match');
          }
        }
      }

      // Signal 4: Collect unnumbered standalone Explanation / Solution markers as sequential fallback
      if (
        (UNNUMBERED_EXPL_MARKER_RE.test(text) || matchesCalibratedExpl) &&
        !/\b\d{1,3}\s*[.)]/.test(text.slice(0, 12))
      ) {
        const lastMarker = unnumberedMarkers[unnumberedMarkers.length - 1];
        if (!lastMarker || i - lastMarker.lineIndex >= 3) {
          unnumberedMarkers.push({ line, lineIndex: i });
        }
      }
    }
  }

  // Resolve optimal monotonic Explanation chain via DP
  let explanations = selectBestExplanationAnchors(expectedNums, candidatesByNum);
  const matchedNums = new Set(explanations.map((e) => e.numericNo));

  // Signal 4b: Sequential fallback for unnumbered "Explanation:" blocks in the Explanation Zone
  if (unnumberedMarkers.length > 0 && matchedNums.size < expectedNums.length) {
    if (
      matchedNums.size === 0 &&
      unnumberedMarkers.length >= Math.min(2, expectedNums.length) &&
      unnumberedMarkers.length <= expectedNums.length + 2
    ) {
      const count = Math.min(unnumberedMarkers.length, expectedNums.length);
      for (let idx = 0; idx < count; idx++) {
        const n = expectedNums[idx];
        const m = unnumberedMarkers[idx];
        const topY = Math.max(0, m.line.y - m.line.fontSize * 1.1);
        explanations.push({
          qNo: String(n),
          numericNo: n,
          page: m.line.page,
          x: m.line.x,
          y: topY,
          height: 140,
          pageWidth: m.line.pageWidth,
          pageHeight: m.line.pageHeight,
          yNorm: topY / m.line.pageHeight,
          heightNorm: 140 / m.line.pageHeight,
          sectionId: section.id,
          preview: m.line.text.trim().slice(0, 90),
          matchSource: 'sequential-fallback',
        });
        matchedNums.add(n);
      }
    }
  }

  // Pass 2: Inline / Interleaved Explanation Fallback (strictly between Question n and Question n+1)
  if (matchedNums.size < section.questions.length && questionLineIndexByNum.size > 0) {
    const orderedQEntries = section.questions
      .map((q) => ({ q, lineIndex: questionLineIndexByNum.get(q.numericNo) }))
      .filter((item): item is { q: QuestionAnchor; lineIndex: number } => item.lineIndex !== undefined)
      .sort((a, b) => a.lineIndex - b.lineIndex);

    for (let idx = 0; idx < orderedQEntries.length; idx++) {
      const { q, lineIndex: startIdx } = orderedQEntries[idx];
      if (matchedNums.has(q.numericNo)) continue;
      const nextQLineIdx = orderedQEntries[idx + 1]?.lineIndex ?? firstAnswerBlockLineIndex;
      const endIdx = Math.min(lines.length, nextQLineIdx);

      for (let i = startIdx + 1; i < endIdx; i++) {
        const line = lines[i];
        const text = line.text.trim();
        if (!text) continue;
        const isInlineMarker =
          UNNUMBERED_EXPL_MARKER_RE.test(text) ||
          matchesExplanationStart(line, explanationSample, false) ||
          (explanationSample && matchesCalibratedStyle(line, explanationSample, false));
        if (isInlineMarker) {
          const topY = Math.max(0, line.y - line.fontSize * 1.1);
          explanations.push({
            qNo: String(q.numericNo),
            numericNo: q.numericNo,
            page: line.page,
            x: line.x,
            y: topY,
            height: 120,
            pageWidth: line.pageWidth,
            pageHeight: line.pageHeight,
            yNorm: topY / line.pageHeight,
            heightNorm: 120 / line.pageHeight,
            sectionId: section.id,
            preview: text.slice(0, 90),
            matchSource: 'inline-after-question',
          });
          matchedNums.add(q.numericNo);
          break;
        }
      }
    }
  }

  explanations.sort((a, b) => a.numericNo - b.numericNo);
  finalizeExplanationHeights(explanations);

  if (!explanationStartPage && explanations.length > 0) {
    explanationStartPage = explanations[0].page;
  }

  return { explanations, explanationStartPage };
}

/**
 * Matches back-of-book grouped Explanations to sections that didn't have inline/post-key explanations.
 */
function matchGroupedBackOfBookExplanations(
  sections: ParsedSection[],
  allPageLines: PageLine[][],
  tocPages: Set<number>,
  calibration?: SectionCalibrationProfile
): void {
  const missingSections = sections.filter((s) => (s.explanations?.length ?? 0) === 0);
  if (missingSections.length === 0 || sections.length === 0) return;

  const totalPages = allPageLines.length;
  const lastSecStart = sections[sections.length - 1].startPage;
  let globalExplStartPage: number | null = null;

  if (calibration?.explanationSample && calibration.explanationSample.page >= lastSecStart) {
    globalExplStartPage = calibration.explanationSample.page;
  }

  if (globalExplStartPage === null) {
    for (let p = lastSecStart; p <= totalPages; p++) {
      if (tocPages.has(p)) continue;
      for (const line of allPageLines[p - 1] || []) {
        if (matchesExplanationStart(line, calibration?.explanationSample, true)) {
          globalExplStartPage = p;
          break;
        }
      }
      if (globalExplStartPage !== null) break;
    }
  }

  if (globalExplStartPage === null) return;

  const sectionNorms = sections.map((s) => ({
    section: s,
    norm: normalizeTitleForMatch(s.title),
  }));

  const backLinesBySection = new Map<string, PageLine[]>();
  let currentTarget: ParsedSection | null = null;

  for (let p = globalExplStartPage; p <= totalPages; p++) {
    if (tocPages.has(p)) continue;
    for (const line of allPageLines[p - 1] || []) {
      if (isRunningHeaderOrFooter(line)) continue;
      const text = line.text.trim();
      if (!text) continue;

      if (text.length >= 4 && text.length <= 120) {
        let bestSec: ParsedSection | null = null;
        let bestSim = 0;
        for (const sn of sectionNorms) {
          const sim = computeTitleSimilarity(sn.norm, text);
          if (sim >= 0.72 && sim > bestSim) {
            bestSim = sim;
            bestSec = sn.section;
          }
        }
        if (bestSec) {
          currentTarget = bestSec;
          continue;
        }
      }

      if (currentTarget && (currentTarget.explanations?.length ?? 0) === 0) {
        const list = backLinesBySection.get(currentTarget.id) || [];
        list.push(line);
        backLinesBySection.set(currentTarget.id, list);
      }
    }
  }

  for (const sec of missingSections) {
    const groupedLines = backLinesBySection.get(sec.id);
    if (!groupedLines || groupedLines.length === 0) continue;
    const { explanations, explanationStartPage } = extractSectionExplanations(
      groupedLines,
      sec,
      0,
      -1,
      new Map(),
      calibration
    );
    if (explanations.length > 0) {
      sec.explanations = explanations.map((e) => ({ ...e, matchSource: 'back-of-book' }));
      sec.explanationStartPage = explanationStartPage;
    }
  }
}

/**
 * Establishes canonical 3-way links between Question n (`QuestionAnchor`),
 * Answer Key n (`AnswerKeyEntry`), and Explanation n (`ExplanationAnchor`)
 * across all sections, using `numericNo` (`n`) as the primary identifier.
 * Also performs smart cross-section fallback for continuous numbering or boundary spillover.
 */
export function linkSectionQuestionsAndAnswers(sections: ParsedSection[]): ParsedSection[] {
  const cloned: ParsedSection[] = sections.map((sec) => ({
    ...sec,
    questions: sec.questions
      .map((q) => ({
        ...q,
        qNo: String(q.numericNo),
        sectionId: sec.id,
        linkedAnswer: undefined,
        linkedAnswerSectionId: undefined,
        linkedExplanationPage: undefined,
        linkedExplanationYNorm: undefined,
        linkedExplanationSectionId: undefined,
      }))
      .sort((a, b) => a.numericNo - b.numericNo),
    answers: sec.answers
      .map((a) => ({
        ...a,
        qNo: String(a.numericNo),
        sectionId: sec.id,
        linkedPage: undefined,
        linkedYNorm: undefined,
        linkedSectionId: undefined,
        linkedExplanationPage: undefined,
        linkedExplanationYNorm: undefined,
        linkedExplanationSectionId: undefined,
      }))
      .sort((a, b) => a.numericNo - b.numericNo),
    explanations: (sec.explanations ?? [])
      .map((e) => ({
        ...e,
        qNo: String(e.numericNo),
        sectionId: sec.id,
        linkedQuestionPage: undefined,
        linkedQuestionYNorm: undefined,
        linkedQuestionSectionId: undefined,
      }))
      .sort((a, b) => a.numericNo - b.numericNo),
  }));

  // Pass 1: Same-section exact Question n <-> Answer Key n <-> Explanation n linking
  for (const sec of cloned) {
    const qByNum = new Map<number, QuestionAnchor>();
    for (const q of sec.questions) {
      if (!qByNum.has(q.numericNo)) {
        qByNum.set(q.numericNo, q);
      }
    }

    const expByNum = new Map<number, ExplanationAnchor>();
    for (const exp of sec.explanations ?? []) {
      if (!expByNum.has(exp.numericNo)) {
        expByNum.set(exp.numericNo, exp);
      }
    }

    for (const ans of sec.answers) {
      const q = qByNum.get(ans.numericNo);
      if (q) {
        ans.linkedPage = q.page;
        ans.linkedYNorm = q.yNorm;
        ans.linkedSectionId = sec.id;
        q.linkedAnswer = ans.answer;
        q.linkedAnswerSectionId = sec.id;
      }
      const exp = expByNum.get(ans.numericNo);
      if (exp) {
        ans.linkedExplanationPage = exp.page;
        ans.linkedExplanationYNorm = exp.yNorm;
        ans.linkedExplanationSectionId = sec.id;
      }
    }

    for (const q of sec.questions) {
      const exp = expByNum.get(q.numericNo);
      if (exp) {
        q.linkedExplanationPage = exp.page;
        q.linkedExplanationYNorm = exp.yNorm;
        q.linkedExplanationSectionId = sec.id;
        exp.linkedQuestionPage = q.page;
        exp.linkedQuestionYNorm = q.yNorm;
        exp.linkedQuestionSectionId = sec.id;
      }
    }
  }

  // Build global indexes by Question n for cross-section fallback (e.g. continuous 1..500 numbering or pinned keys)
  const globalQuestionsByNum = new Map<
    number,
    Array<{ sec: ParsedSection; q: QuestionAnchor }>
  >();
  const globalAnswersByNum = new Map<
    number,
    Array<{ sec: ParsedSection; a: AnswerKeyEntry }>
  >();
  const globalExplanationsByNum = new Map<
    number,
    Array<{ sec: ParsedSection; e: ExplanationAnchor }>
  >();

  for (const sec of cloned) {
    for (const q of sec.questions) {
      const list = globalQuestionsByNum.get(q.numericNo) || [];
      list.push({ sec, q });
      globalQuestionsByNum.set(q.numericNo, list);
    }
    for (const a of sec.answers) {
      const list = globalAnswersByNum.get(a.numericNo) || [];
      list.push({ sec, a });
      globalAnswersByNum.set(a.numericNo, list);
    }
    for (const e of sec.explanations ?? []) {
      const list = globalExplanationsByNum.get(e.numericNo) || [];
      list.push({ sec, e });
      globalExplanationsByNum.set(e.numericNo, list);
    }
  }

  // Pass 2: Cross-section unique or adjacent Question n fallback for any remaining unlinked answers
  for (const sec of cloned) {
    for (const ans of sec.answers) {
      if (ans.linkedPage === undefined) {
        const candidates = globalQuestionsByNum.get(ans.numericNo);
        if (candidates && candidates.length > 0) {
          let chosen: { sec: ParsedSection; q: QuestionAnchor } | undefined;
          if (candidates.length === 1) {
            chosen = candidates[0];
          } else {
            const unlinked = candidates
              .filter((c) => !c.q.linkedAnswer)
              .sort(
                (a, b) =>
                  Math.abs(a.sec.index - sec.index) - Math.abs(b.sec.index - sec.index)
              );
            if (unlinked.length > 0 && Math.abs(unlinked[0].sec.index - sec.index) <= 1) {
              chosen = unlinked[0];
            }
          }

          if (chosen) {
            ans.linkedPage = chosen.q.page;
            ans.linkedYNorm = chosen.q.yNorm;
            ans.linkedSectionId = chosen.sec.id;
            if (!chosen.q.linkedAnswer) {
              chosen.q.linkedAnswer = ans.answer;
              chosen.q.linkedAnswerSectionId = sec.id;
            }
          }
        }
      }

      if (ans.linkedExplanationPage === undefined) {
        const expCands = globalExplanationsByNum.get(ans.numericNo);
        if (expCands && expCands.length === 1) {
          ans.linkedExplanationPage = expCands[0].e.page;
          ans.linkedExplanationYNorm = expCands[0].e.yNorm;
          ans.linkedExplanationSectionId = expCands[0].sec.id;
        }
      }
    }
  }

  // Pass 3: Cross-section fallback for any remaining unlinked questions & explanations
  for (const sec of cloned) {
    for (const q of sec.questions) {
      if (q.linkedAnswer === undefined) {
        const candidates = globalAnswersByNum.get(q.numericNo);
        if (candidates && candidates.length > 0) {
          let chosen: { sec: ParsedSection; a: AnswerKeyEntry } | undefined;
          if (candidates.length === 1) {
            chosen = candidates[0];
          } else {
            const unlinked = candidates
              .filter((c) => c.a.linkedPage === undefined)
              .sort(
                (a, b) =>
                  Math.abs(a.sec.index - sec.index) - Math.abs(b.sec.index - sec.index)
              );
            if (unlinked.length > 0 && Math.abs(unlinked[0].sec.index - sec.index) <= 1) {
              chosen = unlinked[0];
            }
          }

          if (chosen) {
            q.linkedAnswer = chosen.a.answer;
            q.linkedAnswerSectionId = chosen.sec.id;
            if (chosen.a.linkedPage === undefined) {
              chosen.a.linkedPage = q.page;
              chosen.a.linkedYNorm = q.yNorm;
              chosen.a.linkedSectionId = sec.id;
            }
          }
        }
      }

      if (q.linkedExplanationPage === undefined) {
        const expCands = globalExplanationsByNum.get(q.numericNo);
        if (expCands && expCands.length > 0) {
          let chosen: { sec: ParsedSection; e: ExplanationAnchor } | undefined;
          if (expCands.length === 1) {
            chosen = expCands[0];
          } else {
            const unlinked = expCands
              .filter((c) => c.e.linkedQuestionPage === undefined)
              .sort(
                (a, b) =>
                  Math.abs(a.sec.index - sec.index) - Math.abs(b.sec.index - sec.index)
              );
            if (unlinked.length > 0 && Math.abs(unlinked[0].sec.index - sec.index) <= 1) {
              chosen = unlinked[0];
            }
          }

          if (chosen) {
            q.linkedExplanationPage = chosen.e.page;
            q.linkedExplanationYNorm = chosen.e.yNorm;
            q.linkedExplanationSectionId = chosen.sec.id;
            if (chosen.e.linkedQuestionPage === undefined) {
              chosen.e.linkedQuestionPage = q.page;
              chosen.e.linkedQuestionYNorm = q.yNorm;
              chosen.e.linkedQuestionSectionId = sec.id;
            }
          }
        }
      }
    }
  }

  return cloned;
}

/**
 * Matches a back-of-book or grouped Answer Key region to each TOC/content section
 * by matching section titles inside the Answer Key pages (or by question number range).
 */
function matchGroupedBackOfBookAnswerKeys(
  sections: ParsedSection[],
  allPageLines: PageLine[][],
  tocPages: Set<number>,
  calibration?: SectionCalibrationProfile
): void {
  const sectionsMissingKeys = sections.filter((s) => s.answers.length === 0);
  if (sectionsMissingKeys.length === 0 || sections.length === 0) return;

  const totalPages = allPageLines.length;
  const sectionNorms = sections.map((s) => ({
    section: s,
    norm: normalizeTitleForMatch(s.title),
  }));

  // Determine where a global Answer Key block might live
  let globalKeyStartPage: number | null = null;
  if (calibration?.answerKeySample) {
    const samplePage = calibration.answerKeySample.page;
    const lastSecStart = sections[sections.length - 1].startPage;
    if (samplePage >= lastSecStart) {
      globalKeyStartPage = samplePage;
    }
  }

  if (globalKeyStartPage === null) {
    // Look for an Answer Key heading OR a Question/Correct Answer table header in the latter portion of the PDF
    const lastSecStart = sections[sections.length - 1].startPage;
    for (let p = lastSecStart; p <= totalPages; p++) {
      if (tocPages.has(p)) continue;
      for (const line of allPageLines[p - 1] || []) {
        if (
          matchesAnswerKeyHeading(line, calibration?.answerKeySample) ||
          Boolean(detectQuestionAnswerTableColumns(line))
        ) {
          globalKeyStartPage = p;
          break;
        }
      }
      if (globalKeyStartPage !== null) break;
    }
  }

  if (globalKeyStartPage === null) return;

  let currentTarget: ParsedSection | null = null;
  let inKeyMode = true;
  let nonTableStreak = 0;
  const calibratedTableLayout = buildCalibratedTableLayout(calibration?.answerKeySample);
  let activeTableLayout: TableColumnLayout | null = calibratedTableLayout;
  const customIndicatorPhrase = calibration?.correctAnswerSample?.indicatorPhrase;
  let activeIndicatorQNum: number | null = null;
  let linesSinceIndicatorQ = 999;

  for (let p = globalKeyStartPage; p <= totalPages; p++) {
    if (tocPages.has(p)) continue;
    const lines = allPageLines[p - 1] || [];

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const nextLine = lines[li + 1];
      if (isRunningHeaderOrFooter(line)) continue;
      const text = line.text.trim();
      if (!text) continue;

      if (matchesAnswerKeyHeading(line, calibration?.answerKeySample)) {
        inKeyMode = true;
        nonTableStreak = 0;
        continue;
      }

      const detectedCols = detectQuestionAnswerTableColumns(line);
      if (detectedCols) {
        activeTableLayout = detectedCols;
        inKeyMode = true;
        nonTableStreak = 0;
        continue;
      }

      // Check if this line matches one of the TOC section titles inside the grouped Answer Key!
      if (!extractStrictAnswerPairs(line) && text.length <= 100) {
        let bestSec: ParsedSection | null = null;
        let bestSim = 0;
        for (const item of sectionNorms) {
          const sim = computeTitleSimilarity(item.norm, text);
          if (sim > bestSim) {
            bestSim = sim;
            bestSec = item.section;
          }
        }
        if (bestSec && bestSim >= 0.72) {
          currentTarget = bestSec;
          inKeyMode = true;
          nonTableStreak = 0;
          activeIndicatorQNum = null;
          linesSinceIndicatorQ = 999;
          if (!currentTarget.answerKeyPage) {
            currentTarget.answerKeyPage = p;
          }
          continue;
        }
      }

      // Also track Question n + Correct Answer indicators in back-of-book explanation sections
      // as a seamless fallback when no tabular rows exist for a section
      const qHit = detectQuestionOnLine(line, nextLine);
      if (qHit) {
        activeIndicatorQNum = qHit.numericNo;
        linesSinceIndicatorQ = 0;
      } else {
        linesSinceIndicatorQ++;
      }

      if (inKeyMode) {
        if (matchesExplanationStart(line, calibration?.explanationSample)) {
          inKeyMode = false;
        } else if (isTableHeaderLine(line)) {
          nonTableStreak = 0;
          continue;
        } else {
          const strictPairs = extractStrictAnswerPairs(line);
          const colPairs =
            !strictPairs && activeTableLayout
              ? extractPairsFromColumnTable(line, activeTableLayout)
              : null;
          const pairs = strictPairs || colPairs;
          const sourceKind: AnswerKeyEntry['sourceKind'] = strictPairs ? 'table' : 'column-table';

          if (pairs && pairs.length > 0) {
            nonTableStreak = 0;
            for (const pair of pairs) {
              let dest = currentTarget;
              if (!dest) {
                dest =
                  sections.find((s) => s.questions.some((q) => q.numericNo === pair.numericNo)) ??
                  null;
              }
              if (dest && !dest.answers.some((a) => a.numericNo === pair.numericNo)) {
                dest.answers.push({
                  qNo: pair.qNo,
                  numericNo: pair.numericNo,
                  answer: pair.answer,
                  sourcePage: p,
                  sourceY: line.y,
                  sectionId: dest.id,
                  sourceKind,
                });
                if (!dest.answerKeyPage) dest.answerKeyPage = p;
              }
            }
            continue;
          } else if (isProseExplanationLine(line)) {
            inKeyMode = false;
          } else {
            nonTableStreak++;
            if (nonTableStreak >= 3) {
              inKeyMode = false;
            }
          }
        }
      }

      // If not matched as a tabular row, check explicit Correct Answer indicator (e.g. "1. Correct Answer: B")
      const indHit = extractCorrectAnswerIndicator(line, customIndicatorPhrase);
      if (indHit) {
        const targetNum =
          indHit.numericNo !== undefined
            ? indHit.numericNo
            : activeIndicatorQNum !== null && linesSinceIndicatorQ <= 14
            ? activeIndicatorQNum
            : null;
        if (targetNum !== null) {
          let dest = currentTarget;
          if (!dest) {
            dest =
              sections.find((s) => s.questions.some((q) => q.numericNo === targetNum)) ?? null;
          }
          if (dest && !dest.answers.some((a) => a.numericNo === targetNum)) {
            dest.answers.push({
              qNo: String(targetNum),
              numericNo: targetNum,
              answer: indHit.answer,
              sourcePage: p,
              sourceY: line.y,
              sectionId: dest.id,
              sourceKind: 'indicator',
            });
            if (!dest.answerKeyPage) dest.answerKeyPage = p;
          }
        }
      }
    }
  }

  for (const sec of sections) {
    sec.answers.sort((a, b) => a.numericNo - b.numericNo);
  }
}

/**
 * Main coordinate-aware parser:
 * 1. Parses Table of Contents (auto-detected or user-selected Content Pages) and matches TOC titles to body pages.
 * 2. Applies user-selected calibration samples (Title style, Answer Key table, Explanation start).
 * 3. Detects question bounding coordinates and matches each section to its own Answer Key table (inline or grouped).
 */
export async function parsePdfQuestionBank(
  pdfDoc: PdfDocumentProxy,
  onProgress?: (percent: number) => void,
  calibration?: SectionCalibrationProfile
): Promise<ParsedDocumentMap> {
  const totalPages = pdfDoc.numPages;
  const allPageLines: PageLine[][] = [];
  const pageHeights = new Map<number, number>();
  const fontSizeSamples: number[] = [];

  for (let p = 1; p <= totalPages; p++) {
    const { lines, pageHeight } = await extractPageLines(pdfDoc, p);
    allPageLines.push(lines);
    pageHeights.set(p, pageHeight);

    for (const line of lines) {
      if (line.text.length >= 20) {
        fontSizeSamples.push(Math.round(line.fontSize * 2) / 2);
      }
    }

    if (onProgress && (p % 2 === 0 || p === totalPages)) {
      onProgress(Math.round((p / totalPages) * 80));
    }
  }

  fontSizeSamples.sort((a, b) => a - b);
  const medianFontSize =
    fontSizeSamples.length > 0
      ? fontSizeSamples[Math.floor(fontSizeSamples.length * 0.5)]
      : 11;

  // Step 1: Identify Table of Contents (Content Pages) — user-selected first, plus auto-detected
  const tocRegions = calibration?.tocRegions ?? [];
  const tocPages = new Set<number>(tocRegions.map((r) => r.page));

  if (tocPages.size === 0) {
    const scanLimit = Math.min(totalPages, 25);
    let nonTocAfterToc = 0;
    for (let p = 1; p <= scanLimit; p++) {
      const isContinuation = tocPages.size > 0 && nonTocAfterToc === 0;
      if (isAutoTocPage(allPageLines[p - 1], isContinuation)) {
        tocPages.add(p);
        nonTocAfterToc = 0;
      } else if (tocPages.size > 0) {
        // Stop once we pass the contiguous front-matter Table of Contents block
        nonTocAfterToc++;
        if (nonTocAfterToc >= 2) break;
      }
    }
  }

  // Step 2: Extract TOC entries and match their titles in the PDF body
  const tocEntries = extractTocEntriesFromPages(allPageLines, tocPages, tocRegions);
  const tocBoundaries = matchTocTitlesToBody(
    tocEntries,
    allPageLines,
    tocPages,
    pageHeights,
    medianFontSize,
    calibration?.titleSample
  );

  // Step 3: Collect outline bookmarks + calibrated/heuristic visual headings
  const outlineBoundaries = await resolveOutlineBoundaries(pdfDoc, pageHeights);
  const headingBoundaries: RawSectionBoundary[] = [];

  // Only add heuristic visual headings if TOC didn't already give us a complete table, OR if user calibrated a Title style
  const shouldScanHeadings = tocBoundaries.length === 0 || Boolean(calibration?.titleSample);

  if (shouldScanHeadings) {
    for (let pIdx = 0; pIdx < totalPages; pIdx++) {
      const pageNum = pIdx + 1;
      if (tocPages.has(pageNum)) continue;
      const lines = allPageLines[pIdx];

      for (const line of lines) {
        if (isRunningHeaderOrFooter(line)) continue;
        if (isTocTableHeaderLine(line)) continue;
        const text = line.text.trim();
        if (text.length < 4 || text.length > 95) continue;
        if (matchesAnswerKeyHeading(line, calibration?.answerKeySample)) continue;
        if (matchesExplanationStart(line, calibration?.explanationSample)) continue;
        if (QUESTION_START_RE.test(text)) continue;

        const isCalibratedTitle =
          calibration?.titleSample &&
          matchesCalibratedStyle(line, calibration.titleSample, true) &&
          !/^\d+$/.test(text);

        const isExplicitSection = SECTION_HEADING_RE.test(text);
        const isLargeHeading =
          !calibration?.titleSample &&
          line.fontSize >= medianFontSize * 1.32 &&
          line.isBold &&
          !/^\d+$/.test(text) &&
          line.y / line.pageHeight < 0.8;

        if (isCalibratedTitle || isExplicitSection || isLargeHeading) {
          headingBoundaries.push({
            title: cleanSectionTitle(text),
            page: pageNum,
            y: Math.max(0, line.y - line.fontSize),
            pageHeight: line.pageHeight,
            source: isCalibratedTitle ? 'calibrated' : 'heading',
          });
        }
      }
    }
  }

  // Merge section boundaries: prioritize TOC-matched sections when present!
  let primaryBoundaries: RawSectionBoundary[];
  if (tocBoundaries.length > 0) {
    primaryBoundaries = [...tocBoundaries];
  } else {
    primaryBoundaries = [...headingBoundaries, ...outlineBoundaries].sort((a, b) => {
      if (a.page !== b.page) return a.page - b.page;
      return a.y - b.y;
    });
  }

  const mergedBoundaries: RawSectionBoundary[] = [];
  for (const b of primaryBoundaries) {
    if (tocPages.has(b.page)) continue;
    const duplicate = mergedBoundaries.find(
      (existing) =>
        existing.page === b.page &&
        (Math.abs(existing.y - b.y) < 50 ||
          normalizeTitleForMatch(existing.title) === normalizeTitleForMatch(b.title))
    );
    if (!duplicate) {
      mergedBoundaries.push(b);
    }
  }

  if (mergedBoundaries.length === 0) {
    const firstNonTocPage =
      Array.from({ length: totalPages }, (_, i) => i + 1).find((p) => !tocPages.has(p)) ?? 1;
    mergedBoundaries.push({
      title: 'Section 1: Full Document',
      page: firstNonTocPage,
      y: 0,
      pageHeight: pageHeights.get(firstNonTocPage) || 792,
      source: 'heading',
    });
  }

  // Step 4: Partition all non-TOC lines into sections
  const sections: ParsedSection[] = mergedBoundaries.map((b, idx) => {
    const next = mergedBoundaries[idx + 1];
    const endPage = next
      ? next.y > 40
        ? next.page
        : Math.max(b.page, next.page - 1)
      : totalPages;

    return {
      id: `sec-${idx + 1}`,
      index: idx,
      title: b.title,
      startPage: b.page,
      startY: b.y,
      startYNorm: b.pageHeight > 0 ? Math.min(1, Math.max(0, b.y / b.pageHeight)) : 0,
      endPage,
      questions: [],
      answers: [],
      explanations: [],
    };
  });

  const findSectionIndex = (page: number, y: number): number => {
    const first = sections[0];
    // Exclude front-matter pages strictly before Section 1 starts so cover/preface/TOC never pollute Section 1
    if (
      first &&
      (page < first.startPage || (page === first.startPage && y < first.startY - 12))
    ) {
      return -1;
    }
    let activeIdx = 0;
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      if (page > s.startPage || (page === s.startPage && y >= s.startY - 12)) {
        activeIdx = i;
      } else {
        break;
      }
    }
    return activeIdx;
  };

  const sectionLines: PageLine[][] = sections.map(() => []);
  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const pageNum = pIdx + 1;
    if (tocPages.has(pageNum)) continue;
    for (const line of allPageLines[pIdx]) {
      if (isRunningHeaderOrFooter(line)) continue;
      const sIdx = findSectionIndex(pageNum, line.y);
      if (sIdx >= 0) {
        sectionLines[sIdx].push(line);
      }
    }
  }

  // Step 5: Streamlined per-section Answer Key table extraction + Question boundary detection
  const explanationSample = calibration?.explanationSample;
  const sectionCandidates: Array<{
    candidatesByNum: Map<number, CandidateQuestionAnchor[]>;
    answerKeyStartCoords: Map<number, number>;
    firstAnswerBlockLineIndex: number;
    lastAnswerTableLineIndex: number;
  }> = [];

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const section = sections[sIdx];
    const lines = sectionLines[sIdx];

    // 5a. Extract structured Answer Key table (classic 2-column, "Question n | Answer", or multi-column Q/Correct Answer)
    const tableResult = extractSectionAnswerTable(lines, section, calibration);
    section.answers = tableResult.answers;
    if (tableResult.answerKeyPage) {
      section.answerKeyPage = tableResult.answerKeyPage;
    }

    // 5b. Detect Question n boundaries strictly before the Answer Key / Explanations block
    const candidatesByNum = new Map<number, CandidateQuestionAnchor[]>();
    const answerKeyStartCoords = new Map<number, number>(tableResult.answerKeyStartCoords);
    const questionScanLimit = tableResult.firstAnswerBlockLineIndex;

    for (let i = 0; i < questionScanLimit; i++) {
      const line = lines[i];
      const nextLine = lines[i + 1];
      const text = line.text.trim();
      if (!text) continue;

      if (
        line.page === section.startPage &&
        Math.abs(line.y - section.startY) < 24 &&
        computeTitleSimilarity(normalizeTitleForMatch(section.title), text) >= 0.78
      ) {
        continue;
      }

      // Stop collecting questions if a standalone Explanation heading begins before any Answer Key table
      if (matchesExplanationStart(line, explanationSample, true)) {
        if (!answerKeyStartCoords.has(line.page)) {
          answerKeyStartCoords.set(line.page, line.y);
        }
        break;
      }

      const qHit = detectQuestionOnLine(line, nextLine);
      if (qHit) {
        const topY = Math.max(0, line.y - line.fontSize * 1.1);
        const anchor: QuestionAnchor = {
          qNo: qHit.qNo,
          numericNo: qHit.numericNo,
          page: line.page,
          x: line.x,
          y: topY,
          height: 110,
          pageWidth: line.pageWidth,
          pageHeight: line.pageHeight,
          yNorm: topY / line.pageHeight,
          heightNorm: 110 / line.pageHeight,
          sectionId: section.id,
        };
        const existing = candidatesByNum.get(qHit.numericNo) || [];
        existing.push({
          anchor,
          hasExplicitPrefix: qHit.hasExplicitPrefix,
          confidence: qHit.confidence,
          orderIndex: i,
        });
        candidatesByNum.set(qHit.numericNo, existing);
      }
    }

    // Preliminary question selection (needed so back-of-book continuous key matching can inspect question ranges)
    section.questions = selectBestQuestionAnchors(
      candidatesByNum,
      new Set(section.answers.map((a) => a.numericNo))
    );
    sectionCandidates.push({
      candidatesByNum,
      answerKeyStartCoords,
      firstAnswerBlockLineIndex: tableResult.firstAnswerBlockLineIndex,
      lastAnswerTableLineIndex: tableResult.lastAnswerTableLineIndex,
    });
  }

  // Step 6: If any TOC sections still need Answer Keys, match them from grouped back-of-book Answer Key sections
  matchGroupedBackOfBookAnswerKeys(sections, allPageLines, tocPages, calibration);

  // Step 6b: Seamlessly map any remaining/unmatched Question n answers from explicit Correct Answer indicators
  // (e.g. "Correct Answer: B", "The correct answer is (C)", or user-calibrated Correct Ans indicators)
  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const section = sections[sIdx];
    const needsIndicatorFill =
      section.answers.length === 0 ||
      section.answers.length < section.questions.length ||
      Boolean(calibration?.correctAnswerSample);
    if (needsIndicatorFill) {
      extractSectionIndicatorAnswers(sectionLines[sIdx], section, calibration);
    }
  }

  // Step 7: Reconcile question candidates against final section Answer Key n sets, refine bounding heights,
  // and map each section's Explanations to their canonical Question n
  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const section = sections[sIdx];
    const {
      candidatesByNum,
      answerKeyStartCoords,
      firstAnswerBlockLineIndex,
      lastAnswerTableLineIndex,
    } = sectionCandidates[sIdx];
    const expectedAnswerNums = new Set(section.answers.map((a) => a.numericNo));
    section.questions = selectBestQuestionAnchors(candidatesByNum, expectedAnswerNums);

    // Map each chosen Question n back to its exact line index for stem-matching & inline explanation fallback
    const questionLineIndexByNum = new Map<number, number>();
    for (const q of section.questions) {
      const cands = candidatesByNum.get(q.numericNo) || [];
      const exact = cands.find(
        (c) => c.anchor.page === q.page && Math.abs(c.anchor.y - q.y) < 1
      );
      if (exact) {
        questionLineIndexByNum.set(q.numericNo, exact.orderIndex);
      }
    }

    const byPage = new Map<number, QuestionAnchor[]>();
    for (const q of section.questions) {
      const list = byPage.get(q.page) || [];
      list.push(q);
      byPage.set(q.page, list);
    }

    for (const [pageNum, pageQs] of byPage.entries()) {
      pageQs.sort((a, b) => a.y - b.y);
      const keyStopY = answerKeyStartCoords.get(pageNum);
      for (let idx = 0; idx < pageQs.length; idx++) {
        const curr = pageQs[idx];
        const nextQ = pageQs[idx + 1];
        let bottomY: number;
        if (nextQ) {
          bottomY = nextQ.y - 6;
        } else if (keyStopY && keyStopY > curr.y + 24) {
          bottomY = keyStopY - 12;
        } else {
          bottomY = Math.min(curr.pageHeight * 0.92, curr.y + 165);
        }
        const computedHeight = Math.max(36, bottomY - curr.y);
        curr.height = computedHeight;
        curr.heightNorm = computedHeight / curr.pageHeight;
      }
    }

    // Step 7b: Multi-signal Explanation-to-Question mapping inside this section
    const explResult = extractSectionExplanations(
      sectionLines[sIdx],
      section,
      firstAnswerBlockLineIndex,
      lastAnswerTableLineIndex,
      questionLineIndexByNum,
      calibration
    );
    section.explanations = explResult.explanations;
    if (explResult.explanationStartPage) {
      section.explanationStartPage = explResult.explanationStartPage;
    }
  }

  // Step 7c: Back-of-book grouped Explanations fallback for sections without inline/post-key explanations
  matchGroupedBackOfBookExplanations(sections, allPageLines, tocPages, calibration);

  // Step 8: Bind canonical 3-way Question n <-> Answer Key n <-> Explanation n references across all sections
  const linkedSections = linkSectionQuestionsAndAnswers(sections);

  onProgress?.(100);

  const totalQuestions = linkedSections.reduce((sum, s) => sum + s.questions.length, 0);
  const totalAnswers = linkedSections.reduce((sum, s) => sum + s.answers.length, 0);
  const totalExplanations = linkedSections.reduce(
    (sum, s) => sum + (s.explanations?.length ?? 0),
    0
  );

  return {
    version: PARSER_VERSION,
    parsedAt: Date.now(),
    totalPages,
    sections: linkedSections,
    totalQuestions,
    totalAnswers,
    totalExplanations,
  };
}

/**
 * Extracts structured Answer Key rows from a user-pinned PDF page.
 * Supports classic two-column keys, multi-column Question + Correct Answer tables,
 * and explicit Correct Answer indicators seamlessly.
 */
export async function extractAnswersFromPinnedPage(
  pdfDoc: PdfDocumentProxy,
  pageNumber: number,
  calibration?: SectionCalibrationProfile
): Promise<AnswerKeyEntry[]> {
  if (pageNumber < 1 || pageNumber > pdfDoc.numPages) return [];
  const { lines } = await extractPageLines(pdfDoc, pageNumber);
  const seen = new Map<number, AnswerKeyEntry>();
  let foundAny = false;
  let nonTableStreak = 0;
  let activeTableLayout: TableColumnLayout | null = buildCalibratedTableLayout(
    calibration?.answerKeySample
  );

  for (const line of lines) {
    if (isRunningHeaderOrFooter(line)) continue;
    const text = line.text.trim();
    if (!text) continue;

    const detectedCols = detectQuestionAnswerTableColumns(line);
    if (detectedCols) {
      activeTableLayout = detectedCols;
      nonTableStreak = 0;
      continue;
    }

    if (ANSWER_KEY_HEADING_RE.test(text) || isTableHeaderLine(line)) continue;
    if (foundAny && EXPLANATION_HEADING_RE.test(text)) break;

    const strictPairs = extractStrictAnswerPairs(line);
    const colPairs =
      !strictPairs && activeTableLayout
        ? extractPairsFromColumnTable(line, activeTableLayout)
        : null;
    const pairs = strictPairs || colPairs;

    if (pairs && pairs.length > 0) {
      foundAny = true;
      nonTableStreak = 0;
      for (const pair of pairs) {
        if (!seen.has(pair.numericNo)) {
          seen.set(pair.numericNo, {
            qNo: pair.qNo,
            numericNo: pair.numericNo,
            answer: pair.answer,
            sourcePage: pageNumber,
            sourceY: line.y,
            sourceKind: 'pinned',
          });
        }
      }
    } else if (foundAny) {
      if (isProseExplanationLine(line)) break;
      nonTableStreak++;
      if (nonTableStreak >= 3) break;
    }
  }

  // Fallback for pinned pages that use explicit Correct Answer indicators instead of a table
  if (seen.size === 0) {
    const customPhrase = calibration?.correctAnswerSample?.indicatorPhrase;
    let activeQNum: number | null = null;
    let linesSinceQ = 999;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isRunningHeaderOrFooter(line)) continue;
      const qHit = detectQuestionOnLine(line, lines[i + 1]);
      if (qHit) {
        activeQNum = qHit.numericNo;
        linesSinceQ = 0;
      } else {
        linesSinceQ++;
      }

      const indHit = extractCorrectAnswerIndicator(line, customPhrase);
      if (!indHit) continue;
      const num =
        indHit.numericNo !== undefined
          ? indHit.numericNo
          : activeQNum !== null && linesSinceQ <= 14
          ? activeQNum
          : null;
      if (num !== null && !seen.has(num)) {
        seen.set(num, {
          qNo: String(num),
          numericNo: num,
          answer: indHit.answer,
          sourcePage: pageNumber,
          sourceY: line.y,
          sourceKind: 'pinned',
        });
      }
    }
  }

  return Array.from(seen.values()).sort((a, b) => a.numericNo - b.numericNo);
}
