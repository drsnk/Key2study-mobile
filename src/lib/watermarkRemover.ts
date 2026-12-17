import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  PDFHexString,
  decodePDFRawStream,
} from 'pdf-lib';

export interface WatermarkRemovalResult {
  cleanedBuffer: ArrayBuffer;
  removedCount: number;
  modifiedPages: number;
}

const WATERMARK_NAME_RE =
  /(?:watermark|\bwm\b|stamp|background|\bbg\b|overlay|draft|confidential|sample)/i;

const WATERMARK_TEXT_RE =
  /(?:t\.me\/|telegram\.me|downloaded\s+from|shared\s+(?:via|by)|do\s+not\s+distribute|for\s+personal\s+use\s+only|watermark|confidential|unofficial\s+copy)/i;

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return out;
}

function latin1ToBytes(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function readPdfString(val: unknown): string {
  if (val instanceof PDFString) return val.decodeText();
  if (val instanceof PDFHexString) return val.decodeText();
  if (val instanceof PDFName) return val.decodeText();
  return '';
}

function decodeStreamText(stream: PDFRawStream): string {
  try {
    const decoded = decodePDFRawStream(stream).decode();
    return bytesToLatin1(decoded);
  } catch {
    return bytesToLatin1(stream.contents);
  }
}

function getLowAlphaExtGStates(pdfDoc: PDFDocument, resources: PDFDict | undefined): Set<string> {
  const lowAlpha = new Set<string>();
  if (!resources) return lowAlpha;
  const gsDict = resources.lookup(PDFName.of('ExtGState'));
  if (!(gsDict instanceof PDFDict)) return lowAlpha;

  for (const [key, val] of gsDict.entries()) {
    const resolved = val instanceof PDFRef ? pdfDoc.context.lookup(val) : val;
    if (!(resolved instanceof PDFDict)) continue;
    const caVal = resolved.lookup(PDFName.of('ca'));
    const CAVal = resolved.lookup(PDFName.of('CA'));
    const ca = caVal instanceof PDFNumber ? caVal.asNumber() : 1;
    const CA = CAVal instanceof PDFNumber ? CAVal.asNumber() : 1;
    if (ca < 0.58 || CA < 0.58) {
      lowAlpha.add(key.decodeText());
    }
  }
  return lowAlpha;
}

function isDiagonalTmBlock(block: string): boolean {
  // Match "a b c d e f Tm" — diagonal watermarks have both a & b (or c & d) non-zero
  const tmRe =
    /(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+Tm\b/g;
  let m: RegExpExecArray | null;
  while ((m = tmRe.exec(block)) !== null) {
    const a = Math.abs(parseFloat(m[1]));
    const b = Math.abs(parseFloat(m[2]));
    const c = Math.abs(parseFloat(m[3]));
    const d = Math.abs(parseFloat(m[4]));
    // Non-orthogonal rotation (e.g. 20–70 degrees, excluding standard horizontal 0° or vertical 90° table headers)
    if ((a > 0.08 && b > 0.08) || (c > 0.08 && d > 0.08)) {
      return true;
    }
  }
  return false;
}

function getMaxFontSizeInBlock(block: string): number {
  const tfRe = /\/[^\s]+\s+(-?\d*\.?\d+)\s+Tf\b/g;
  let maxSize = 0;
  let m: RegExpExecArray | null;
  while ((m = tfRe.exec(block)) !== null) {
    const sz = Math.abs(parseFloat(m[1]));
    if (sz > maxSize) maxSize = sz;
  }
  // Also factor in uniform scale from Tm matrix
  const tmRe =
    /(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+Tm\b/g;
  while ((m = tmRe.exec(block)) !== null) {
    const a = parseFloat(m[1]);
    const b = parseFloat(m[2]);
    const scale = Math.hypot(a, b);
    if (scale > 1.2 && maxSize > 0) {
      maxSize = Math.max(maxSize, maxSize * scale);
    }
  }
  return maxSize;
}

function isLightFillInBlock(block: string, inheritedLight: boolean): boolean {
  let light = inheritedLight;
  // Grayscale fill: "0.85 g"
  const gMatches = [...block.matchAll(/(\d*\.?\d+)\s+g\b/g)];
  if (gMatches.length > 0) {
    const g = parseFloat(gMatches[gMatches.length - 1][1]);
    light = g >= 0.62;
  }
  // RGB fill: "0.85 0.85 0.85 rg"
  const rgMatches = [...block.matchAll(/(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+rg\b/g)];
  if (rgMatches.length > 0) {
    const last = rgMatches[rgMatches.length - 1];
    const r = parseFloat(last[1]);
    const g = parseFloat(last[2]);
    const b = parseFloat(last[3]);
    light = r >= 0.62 && g >= 0.62 && b >= 0.62;
  }
  return light;
}

function extractReadableStringsFromBtBlock(block: string): string {
  const parts: string[] = [];
  const parenRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRe.exec(block)) !== null) {
    parts.push(m[1].replace(/\\([()\\])/g, '$1'));
  }
  return parts.join('');
}

function cleanContentStreamString(
  raw: string,
  lowAlphaGs: Set<string>,
  watermarkXObjects: Set<string>,
  watermarkOcNames: Set<string>
): { cleaned: string; removed: number } {
  let text = raw;
  let removed = 0;

  // 1. Strip /Artifact << ... /Subtype /Watermark ... >> BDC ... EMC blocks
  const artifactWmRe =
    /\/Artifact\s*<<[\s\S]*?\/Subtype\s*\/Watermark[\s\S]*?>>\s*BDC[\s\S]*?EMC/g;
  text = text.replace(artifactWmRe, () => {
    removed++;
    return '';
  });

  // 2. Strip marked content for watermark Optional Content Groups (/OC /MC0 BDC ... EMC)
  for (const ocName of watermarkOcNames) {
    const escaped = ocName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ocRe = new RegExp(`/OC\\s*/${escaped}\\s+BDC[\\s\\S]*?EMC`, 'g');
    text = text.replace(ocRe, () => {
      removed++;
      return '';
    });
  }

  // 3. Strip invocations of detected watermark XObjects (/FmWatermark Do)
  for (const xName of watermarkXObjects) {
    const escaped = xName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const doRe = new RegExp(`/${escaped}\\s+Do\\b`, 'g');
    text = text.replace(doRe, () => {
      removed++;
      return '';
    });
  }

  // 4. Scan and strip watermark BT ... ET text blocks while tracking gs alpha & light fill state
  let currentLowAlpha = false;
  let currentLightFill = false;
  const gsStack: Array<{ lowAlpha: boolean; lightFill: boolean }> = [];

  const btRe = /\bBT\b[\s\S]*?\bET\b/g;
  let out = '';
  let lastIdx = 0;

  const updateStateFromGap = (gap: string) => {
    const tokenRe =
      /\bq\b|\bQ\b|\/([^\s\/\[\]<>()]+)\s+gs\b|(\d*\.?\d+)\s+g\b|(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+rg\b/g;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(gap)) !== null) {
      if (tm[0] === 'q') {
        gsStack.push({ lowAlpha: currentLowAlpha, lightFill: currentLightFill });
      } else if (tm[0] === 'Q') {
        const popped = gsStack.pop();
        if (popped) {
          currentLowAlpha = popped.lowAlpha;
          currentLightFill = popped.lightFill;
        }
      } else if (tm[1]) {
        currentLowAlpha = lowAlphaGs.has(tm[1]);
      } else if (tm[2] !== undefined) {
        currentLightFill = parseFloat(tm[2]) >= 0.62;
      } else if (tm[3] !== undefined) {
        const r = parseFloat(tm[3]);
        const g = parseFloat(tm[4]);
        const b = parseFloat(lastOrZero(tm[5]));
        currentLightFill = r >= 0.62 && g >= 0.62 && b >= 0.62;
      }
    }
  };

  let match: RegExpExecArray | null;
  while ((match = btRe.exec(text)) !== null) {
    const gap = text.slice(lastIdx, match.index);
    updateStateFromGap(gap);
    out += gap;

    const block = match[0];
    const blockHasLowAlpha =
      currentLowAlpha ||
      Array.from(lowAlphaGs).some((gs) => block.includes(`/${gs} gs`));
    const blockLightFill = isLightFillInBlock(block, currentLightFill);
    const isDiagonal = isDiagonalTmBlock(block);
    const maxFont = getMaxFontSizeInBlock(block);
    const readable = extractReadableStringsFromBtBlock(block);
    const hasWatermarkPhrase = WATERMARK_TEXT_RE.test(readable);

    const shouldStrip =
      isDiagonal ||
      blockHasLowAlpha ||
      (maxFont >= 34 && blockLightFill) ||
      (hasWatermarkPhrase && (blockLightFill || maxFont >= 18 || isDiagonal));

    if (shouldStrip) {
      removed++;
    } else {
      out += block;
    }

    lastIdx = match.index + block.length;
  }

  out += text.slice(lastIdx);
  return { cleaned: out, removed };
}

function lastOrZero(v: string | undefined): string {
  return v ?? '0';
}

function isFormXObjectWatermark(
  pdfDoc: PDFDocument,
  xObjName: string,
  stream: PDFRawStream,
  repeatedAcrossPages: boolean
): boolean {
  if (WATERMARK_NAME_RE.test(xObjName)) return true;

  const subtype = stream.dict.lookup(PDFName.of('Subtype'));
  if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Form') {
    return false;
  }

  const content = decodeStreamText(stream);
  const subResources = stream.dict.lookup(PDFName.of('Resources'));
  const subLowAlpha =
    subResources instanceof PDFDict ? getLowAlphaExtGStates(pdfDoc, subResources) : new Set<string>();

  if (/\/Subtype\s*\/Watermark\b/.test(content)) return true;
  if (isDiagonalTmBlock(content)) return true;
  if (subLowAlpha.size > 0 && /\bBT\b/.test(content)) return true;

  if (repeatedAcrossPages) {
    const readable = extractReadableStringsFromBtBlock(content);
    if (WATERMARK_TEXT_RE.test(readable)) return true;
    if (getMaxFontSizeInBlock(content) >= 32 && isLightFillInBlock(content, false)) return true;
  }

  return false;
}

/**
 * Strips PDF watermark annotations, OCG watermark layers, watermark Form XObjects,
 * and diagonal / low-opacity / artifact watermark operators directly from the PDF binary.
 * Falls back safely to the original ArrayBuffer if the PDF is encrypted or unreadable by pdf-lib.
 */
export async function stripPdfWatermarks(
  originalBuffer: ArrayBuffer
): Promise<WatermarkRemovalResult> {
  try {
    const pdfDoc = await PDFDocument.load(originalBuffer.slice(0), {
      ignoreEncryption: true,
      updateMetadata: false,
    });

    let removedCount = 0;
    let modifiedPages = 0;

    // Step 1: Turn OFF watermark Optional Content Groups (OCG layers)
    const watermarkOcgRefs = new Set<string>();
    const ocProps = pdfDoc.catalog.lookup(PDFName.of('OCProperties'));
    if (ocProps instanceof PDFDict) {
      const ocgs = ocProps.lookup(PDFName.of('OCGs'));
      const dConfig = ocProps.lookup(PDFName.of('D'));
      if (ocgs instanceof PDFArray && dConfig instanceof PDFDict) {
        let offArr = dConfig.lookup(PDFName.of('OFF'));
        if (!(offArr instanceof PDFArray)) {
          offArr = pdfDoc.context.obj([]);
          dConfig.set(PDFName.of('OFF'), offArr);
        }
        const onArr = dConfig.lookup(PDFName.of('ON'));

        for (let i = 0; i < ocgs.size(); i++) {
          const item = ocgs.get(i);
          const resolved = item instanceof PDFRef ? pdfDoc.context.lookup(item) : item;
          if (!(resolved instanceof PDFDict)) continue;
          const name = readPdfString(resolved.lookup(PDFName.of('Name')));
          if (WATERMARK_NAME_RE.test(name)) {
            if (item instanceof PDFRef) {
              watermarkOcgRefs.add(item.toString());
              (offArr as PDFArray).push(item);
              if (onArr instanceof PDFArray) {
                for (let j = onArr.size() - 1; j >= 0; j--) {
                  if (onArr.get(j).toString() === item.toString()) {
                    onArr.remove(j);
                  }
                }
              }
              removedCount++;
            }
          }
        }
      }
    }

    const pages = pdfDoc.getPages();
    const numPages = pages.length;

    // Step 2: Count Form XObject reuse across pages to spot repeated watermark templates
    const xObjUsageCount = new Map<string, number>();
    for (const page of pages) {
      const resources = page.node.Resources();
      if (!resources) continue;
      const xObjs = resources.lookup(PDFName.of('XObject'));
      if (!(xObjs instanceof PDFDict)) continue;
      const seenOnPage = new Set<string>();
      for (const [, val] of xObjs.entries()) {
        if (val instanceof PDFRef) {
          const key = val.toString();
          if (!seenOnPage.has(key)) {
            seenOnPage.add(key);
            xObjUsageCount.set(key, (xObjUsageCount.get(key) || 0) + 1);
          }
        }
      }
    }

    // Step 3: Clean each page's annotations, XObjects, and content streams
    for (const page of pages) {
      let pageChanged = false;
      const { width: pageW, height: pageH } = page.getSize();
      const pageArea = Math.max(1, pageW * pageH);

      // 3a. Strip Watermark / Stamp / Full-page Link overlay annotations
      const annots = page.node.Annots();
      if (annots instanceof PDFArray) {
        for (let i = annots.size() - 1; i >= 0; i--) {
          const rawAnnot = annots.get(i);
          const annot = rawAnnot instanceof PDFRef ? pdfDoc.context.lookup(rawAnnot) : rawAnnot;
          if (!(annot instanceof PDFDict)) continue;

          const subtype = readPdfString(annot.lookup(PDFName.of('Subtype')));
          const contents = readPdfString(annot.lookup(PDFName.of('Contents')));
          const nm = readPdfString(annot.lookup(PDFName.of('NM')));

          let isFullPageLink = false;
          if (subtype === 'Link') {
            const rect = annot.lookup(PDFName.of('Rect'));
            if (rect instanceof PDFArray && rect.size() === 4) {
              const x1 = (rect.get(0) as PDFNumber)?.asNumber?.() ?? 0;
              const y1 = (rect.get(1) as PDFNumber)?.asNumber?.() ?? 0;
              const x2 = (rect.get(2) as PDFNumber)?.asNumber?.() ?? 0;
              const y2 = (rect.get(3) as PDFNumber)?.asNumber?.() ?? 0;
              const area = Math.abs((x2 - x1) * (y2 - y1));
              if (area / pageArea > 0.55) {
                isFullPageLink = true;
              }
            }
          }

          const shouldRemoveAnnot =
            subtype === 'Watermark' ||
            subtype === 'Stamp' ||
            isFullPageLink ||
            WATERMARK_NAME_RE.test(nm) ||
            WATERMARK_TEXT_RE.test(contents);

          if (shouldRemoveAnnot) {
            annots.remove(i);
            removedCount++;
            pageChanged = true;
          }
        }
      }

      // 3b. Identify page low-alpha ExtGStates, watermark OCG property names, and watermark XObjects
      const resources = page.node.Resources();
      const lowAlphaGs = getLowAlphaExtGStates(pdfDoc, resources);
      const watermarkXObjects = new Set<string>();
      const watermarkOcNames = new Set<string>();

      if (resources) {
        const props = resources.lookup(PDFName.of('Properties'));
        if (props instanceof PDFDict) {
          for (const [k, v] of props.entries()) {
            const name = k.decodeText();
            if (
              WATERMARK_NAME_RE.test(name) ||
              (v instanceof PDFRef && watermarkOcgRefs.has(v.toString()))
            ) {
              watermarkOcNames.add(name);
            }
          }
        }

        const xObjs = resources.lookup(PDFName.of('XObject'));
        if (xObjs instanceof PDFDict) {
          for (const [k, v] of xObjs.entries()) {
            const xName = k.decodeText();
            const refKey = v instanceof PDFRef ? v.toString() : '';
            const repeated =
              numPages >= 3 && refKey !== '' && (xObjUsageCount.get(refKey) || 0) / numPages >= 0.45;
            const resolved = v instanceof PDFRef ? pdfDoc.context.lookup(v) : v;
            if (resolved instanceof PDFRawStream) {
              if (isFormXObjectWatermark(pdfDoc, xName, resolved, repeated)) {
                watermarkXObjects.add(xName);
              }
            }
          }
        }
      }

      // 3c. Clean page content stream(s)
      const contentsObj = page.node.get(PDFName.of('Contents'));
      const streamRefs: Array<{
        container: 'single' | 'array';
        index: number;
        stream: PDFRawStream;
      }> = [];

      if (contentsObj instanceof PDFRef) {
        const resolved = pdfDoc.context.lookup(contentsObj);
        if (resolved instanceof PDFRawStream) {
          streamRefs.push({ container: 'single', index: 0, stream: resolved });
        } else if (resolved instanceof PDFArray) {
          for (let i = 0; i < resolved.size(); i++) {
            const item = resolved.get(i);
            const s = item instanceof PDFRef ? pdfDoc.context.lookup(item) : item;
            if (s instanceof PDFRawStream) {
              streamRefs.push({ container: 'array', index: i, stream: s });
            }
          }
        }
      } else if (contentsObj instanceof PDFArray) {
        for (let i = 0; i < contentsObj.size(); i++) {
          const item = contentsObj.get(i);
          const s = item instanceof PDFRef ? pdfDoc.context.lookup(item) : item;
          if (s instanceof PDFRawStream) {
            streamRefs.push({ container: 'array', index: i, stream: s });
          }
        }
      }

      for (const entry of streamRefs) {
        const rawText = decodeStreamText(entry.stream);
        const { cleaned, removed } = cleanContentStreamString(
          rawText,
          lowAlphaGs,
          watermarkXObjects,
          watermarkOcNames
        );
        if (removed > 0) {
          const newStream = pdfDoc.context.flateStream(latin1ToBytes(cleaned));
          const newRef = pdfDoc.context.register(newStream);
          if (entry.container === 'single') {
            page.node.set(PDFName.of('Contents'), newRef);
          } else {
            const arr =
              contentsObj instanceof PDFRef
                ? (pdfDoc.context.lookup(contentsObj) as PDFArray)
                : (contentsObj as PDFArray);
            arr.set(entry.index, newRef);
          }
          removedCount += removed;
          pageChanged = true;
        }
      }

      if (pageChanged) {
        modifiedPages++;
      }
    }

    if (removedCount === 0) {
      return {
        cleanedBuffer: originalBuffer,
        removedCount: 0,
        modifiedPages: 0,
      };
    }

    const savedBytes = await pdfDoc.save({ useObjectStreams: false });
    const cleanedBuffer = savedBytes.buffer.slice(
      savedBytes.byteOffset,
      savedBytes.byteOffset + savedBytes.byteLength
    ) as ArrayBuffer;

    return {
      cleanedBuffer,
      removedCount,
      modifiedPages,
    };
  } catch (err) {
    console.warn('Watermark binary stripping skipped (using original PDF + raster cleanup):', err);
    return {
      cleanedBuffer: originalBuffer,
      removedCount: 0,
      modifiedPages: 0,
    };
  }
}

/**
 * Lightweight post-render canvas suppressor for scanned/rasterized faint light-gray watermarks.
 * Pushes faint low-saturation background wash pixels to crisp white while preserving dark text
 * and vivid colored diagrams intact.
 */
export function suppressRasterWatermarksOnCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) return;

  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Fast skip pure white or dark ink/text
      if (r >= 250 && g >= 250 && b >= 250) continue;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (minC < 176) continue;

      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const saturation = maxC - minC;

      // Faint low-saturation gray/pastel watermark wash behind text -> crisp white
      if (saturation <= 36) {
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Ignore canvas readback restrictions if any
  }
}
