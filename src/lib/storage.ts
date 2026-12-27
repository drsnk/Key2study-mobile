import {
  AnnotationStroke,
  AppSettings,
  BackupPayload,
  DailyStudyStats,
  DocumentRecord,
  FileBlobRecord,
  PageAnnotationsRecord,
  ParsedDocumentMap,
  QuestionMasteryRecord,
  SavedQuizSession,
} from '../types';
import { computeNextReviewAt, getLocalDateKey } from './quizEngine';

const DB_NAME = 'KeySplitOfflineDB';
const DB_VERSION = 1;

const STORE_FILES = 'files';
const STORE_DOCUMENTS = 'documents';
const STORE_ANNOTATIONS = 'annotations';

const SETTINGS_KEY = 'keysplit_settings';
const THEME_KEY = 'keysplit_theme';
const ONBOARDING_KEY = 'keysplit_onboarding_seen';
const CROP_DEFAULT_MIGRATION_KEY = 'keysplit_crop_default_v1';
const SAVED_QUIZ_KEY = 'keysplit_saved_quiz_v1';
const DAILY_STUDY_KEY = 'keysplit_daily_study_v1';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  applyThemeToDocument: false,
  cropHeaderFooter: true,
  cropTopPct: 7,
  cropBottomPct: 7,
  spoilerMask: false,
  autoFollowSection: true,
  pencilInstantInk: true,
  removeWatermarksOnImport: false,
  defaultSplitRatio: 0.7,
  showAnnotationTools: false,
  sideDockEdge: 'right',
  sideDockYRatio: 0.54,
  cropSideMargins: true,
  readMode: 'pdf',
  readerFontSize: 16,
  dimMediaInDarkMode: false,
  hapticsEnabled: true,
  dailyQuizGoal: 30,
  keepScreenAwake: false,
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'hash' });
      }
      if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) {
        db.createObjectStore(STORE_DOCUMENTS, { keyPath: 'hash' });
      }
      if (!db.objectStoreNames.contains(STORE_ANNOTATIONS)) {
        const annStore = db.createObjectStore(STORE_ANNOTATIONS, { keyPath: 'key' });
        annStore.createIndex('by_hash', 'hash', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Compute SHA-256 hex digest for an ArrayBuffer using Web Crypto API,
 * with a deterministic pure-JS fallback if subtle crypto is unavailable in an insecure context.
 */
export async function computeSha256(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Fallback FNV-1a 256-bit chunked fingerprint if non-HTTPS environment blocks crypto.subtle
  const bytes = new Uint8Array(buffer);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  for (let i = 0; i < bytes.length; i++) {
    const lane = i & 7;
    h[lane] = Math.imul(h[lane] ^ bytes[i], 0x01000193) >>> 0;
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, '0')).join('');
}

export async function getAllDocuments(): Promise<DocumentRecord[]> {
  const db = await openDB();
  const tx = db.transaction(STORE_DOCUMENTS, 'readonly');
  const docs = await reqToPromise<DocumentRecord[]>(tx.objectStore(STORE_DOCUMENTS).getAll());
  return docs.sort((a, b) => {
    const tA = a.lastOpenedAt ?? a.addedAt;
    const tB = b.lastOpenedAt ?? b.addedAt;
    return tB - tA;
  });
}

export async function getDocument(hash: string): Promise<DocumentRecord | undefined> {
  const db = await openDB();
  const tx = db.transaction(STORE_DOCUMENTS, 'readonly');
  return reqToPromise<DocumentRecord | undefined>(tx.objectStore(STORE_DOCUMENTS).get(hash));
}

export async function getFileBuffer(hash: string): Promise<ArrayBuffer | null> {
  const db = await openDB();
  const tx = db.transaction(STORE_FILES, 'readonly');
  const rec = await reqToPromise<FileBlobRecord | undefined>(tx.objectStore(STORE_FILES).get(hash));
  return rec ? rec.data : null;
}

export async function saveImportedPdf(
  hash: string,
  buffer: ArrayBuffer,
  fileName: string,
  pageCount: number,
  parsedMap: ParsedDocumentMap,
  watermarksRemoved = false
): Promise<DocumentRecord> {
  const db = await openDB();
  const existing = await getDocument(hash);

  const cleanTitle = fileName.replace(/\.pdf$/i, '').trim() || 'Untitled Document';
  const now = Date.now();

  const fileRecord: FileBlobRecord = {
    hash,
    data: buffer,
    fileName,
    fileSize: buffer.byteLength,
    addedAt: existing?.addedAt ?? now,
  };

  // Preserve progress, scroll position, zoom, and manual answer pins if re-importing identical SHA-256
  const docRecord: DocumentRecord = existing
    ? {
        ...existing,
        title: cleanTitle,
        fileName,
        fileSize: buffer.byteLength,
        pageCount,
        sectionCount: parsedMap.sections.length,
        answerCount: parsedMap.totalAnswers,
        parsedMap: existing.parsedMap ?? parsedMap,
        watermarksRemoved: watermarksRemoved || existing.watermarksRemoved,
      }
    : {
        hash,
        title: cleanTitle,
        fileName,
        fileSize: buffer.byteLength,
        pageCount,
        sectionCount: parsedMap.sections.length,
        answerCount: parsedMap.totalAnswers,
        addedAt: now,
        lastOpenedAt: null,
        lastScrollPage: 1,
        lastScrollY: 0,
        zoom: 1,
        parsedMap,
        manualAnswerPages: {},
        bookmarkedQuestions: [],
        quizProgress: {},
        questionNotes: {},
        watermarksRemoved,
      };

  const tx = db.transaction([STORE_FILES, STORE_DOCUMENTS], 'readwrite');
  tx.objectStore(STORE_FILES).put(fileRecord);
  tx.objectStore(STORE_DOCUMENTS).put(docRecord);
  await txDone(tx);

  return docRecord;
}

export async function updateDocumentMeta(
  hash: string,
  patch: Partial<DocumentRecord>
): Promise<DocumentRecord | null> {
  const db = await openDB();
  const existing = await getDocument(hash);
  if (!existing) return null;
  const updated: DocumentRecord = { ...existing, ...patch, hash };
  const tx = db.transaction(STORE_DOCUMENTS, 'readwrite');
  tx.objectStore(STORE_DOCUMENTS).put(updated);
  await txDone(tx);
  return updated;
}

export async function recordQuestionAttempt(
  hash: string,
  questionKey: string,
  isCorrect: boolean,
  choice?: string
): Promise<DocumentRecord | null> {
  const db = await openDB();
  const existing = await getDocument(hash);
  if (!existing) return null;
  const prevMap = existing.quizProgress ?? {};
  const prev = prevMap[questionKey];
  const now = Date.now();
  const nextStreak = isCorrect ? (prev?.streak ?? 0) + 1 : 0;
  const nextRecord: QuestionMasteryRecord = {
    attempts: (prev?.attempts ?? 0) + 1,
    correct: (prev?.correct ?? 0) + (isCorrect ? 1 : 0),
    streak: nextStreak,
    lastResult: isCorrect ? 'correct' : 'wrong',
    lastChoice: choice,
    lastAnsweredAt: now,
    nextReviewAt: computeNextReviewAt(isCorrect, nextStreak, now),
  };
  const updated: DocumentRecord = {
    ...existing,
    hash,
    quizProgress: {
      ...prevMap,
      [questionKey]: nextRecord,
    },
  };
  const tx = db.transaction(STORE_DOCUMENTS, 'readwrite');
  tx.objectStore(STORE_DOCUMENTS).put(updated);
  await txDone(tx);
  recordDailyStudyAttempt(now);
  return updated;
}

export async function resetDocumentQuizProgress(
  hash: string,
  sectionId?: string
): Promise<DocumentRecord | null> {
  const db = await openDB();
  const existing = await getDocument(hash);
  if (!existing) return null;
  let nextProgress: Record<string, QuestionMasteryRecord> = {};
  if (sectionId && existing.quizProgress) {
    const prefix = `${sectionId}:`;
    for (const [k, v] of Object.entries(existing.quizProgress)) {
      if (!k.startsWith(prefix)) nextProgress[k] = v;
    }
  }
  const updated: DocumentRecord = {
    ...existing,
    hash,
    quizProgress: nextProgress,
  };
  const tx = db.transaction(STORE_DOCUMENTS, 'readwrite');
  tx.objectStore(STORE_DOCUMENTS).put(updated);
  await txDone(tx);
  return updated;
}

export async function saveQuestionNote(
  hash: string,
  questionKey: string,
  noteText: string
): Promise<DocumentRecord | null> {
  const db = await openDB();
  const existing = await getDocument(hash);
  if (!existing) return null;
  const trimmed = noteText.trim();
  const nextNotes = { ...(existing.questionNotes ?? {}) };
  if (trimmed.length === 0) {
    delete nextNotes[questionKey];
  } else {
    nextNotes[questionKey] = trimmed;
  }
  const updated: DocumentRecord = {
    ...existing,
    hash,
    questionNotes: nextNotes,
  };
  const tx = db.transaction(STORE_DOCUMENTS, 'readwrite');
  tx.objectStore(STORE_DOCUMENTS).put(updated);
  await txDone(tx);
  return updated;
}

export async function deleteDocument(hash: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction([STORE_FILES, STORE_DOCUMENTS, STORE_ANNOTATIONS], 'readwrite');
  tx.objectStore(STORE_FILES).delete(hash);
  tx.objectStore(STORE_DOCUMENTS).delete(hash);

  const annStore = tx.objectStore(STORE_ANNOTATIONS);
  const index = annStore.index('by_hash');
  const keys = await reqToPromise<IDBValidKey[]>(index.getAllKeys(hash));
  for (const key of keys) {
    annStore.delete(key);
  }
  await txDone(tx);
}

export async function clearAllStorage(): Promise<void> {
  const db = await openDB();
  const tx = db.transaction([STORE_FILES, STORE_DOCUMENTS, STORE_ANNOTATIONS], 'readwrite');
  tx.objectStore(STORE_FILES).clear();
  tx.objectStore(STORE_DOCUMENTS).clear();
  tx.objectStore(STORE_ANNOTATIONS).clear();
  await txDone(tx);
}

export async function getDocumentAnnotations(
  hash: string
): Promise<Record<number, AnnotationStroke[]>> {
  const db = await openDB();
  const tx = db.transaction(STORE_ANNOTATIONS, 'readonly');
  const index = tx.objectStore(STORE_ANNOTATIONS).index('by_hash');
  const records = await reqToPromise<PageAnnotationsRecord[]>(index.getAll(hash));
  const map: Record<number, AnnotationStroke[]> = {};
  for (const rec of records) {
    if (rec.strokes.length > 0) {
      map[rec.pageNumber] = rec.strokes;
    }
  }
  return map;
}

export async function savePageAnnotations(
  hash: string,
  pageNumber: number,
  strokes: AnnotationStroke[]
): Promise<void> {
  const db = await openDB();
  const key = `${hash}:${pageNumber}`;
  const tx = db.transaction(STORE_ANNOTATIONS, 'readwrite');
  const store = tx.objectStore(STORE_ANNOTATIONS);
  if (strokes.length === 0) {
    store.delete(key);
  } else {
    const rec: PageAnnotationsRecord = {
      key,
      hash,
      pageNumber,
      strokes,
      updatedAt: Date.now(),
    };
    store.put(rec);
  }
  await txDone(tx);
}

export async function getStorageStats(): Promise<{
  documentCount: number;
  totalPdfBytes: number;
  annotatedPagesCount: number;
  totalStrokesCount: number;
  quotaBytes: number | null;
  usageBytes: number | null;
}> {
  const db = await openDB();
  const tx = db.transaction([STORE_DOCUMENTS, STORE_ANNOTATIONS], 'readonly');
  const docs = await reqToPromise<DocumentRecord[]>(tx.objectStore(STORE_DOCUMENTS).getAll());
  const anns = await reqToPromise<PageAnnotationsRecord[]>(
    tx.objectStore(STORE_ANNOTATIONS).getAll()
  );

  const totalPdfBytes = docs.reduce((sum, d) => sum + (d.fileSize || 0), 0);
  const totalStrokesCount = anns.reduce((sum, a) => sum + a.strokes.length, 0);

  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      quotaBytes = estimate.quota ?? null;
      usageBytes = estimate.usage ?? null;
    } catch {
      // Safari private mode may reject estimate()
    }
  }

  return {
    documentCount: docs.length,
    totalPdfBytes,
    annotatedPagesCount: anns.length,
    totalStrokesCount,
    quotaBytes,
    usageBytes,
  };
}

export async function exportBackupJson(settings: AppSettings): Promise<BackupPayload> {
  const db = await openDB();
  const tx = db.transaction([STORE_DOCUMENTS, STORE_ANNOTATIONS], 'readonly');
  const docs = await reqToPromise<DocumentRecord[]>(tx.objectStore(STORE_DOCUMENTS).getAll());
  const anns = await reqToPromise<PageAnnotationsRecord[]>(
    tx.objectStore(STORE_ANNOTATIONS).getAll()
  );

  return {
    app: 'Key to Study',
    schemaVersion: 1,
    exportedAt: Date.now(),
    settings,
    documents: docs.map((d) => ({
      hash: d.hash,
      title: d.title,
      lastScrollPage: d.lastScrollPage,
      lastScrollY: d.lastScrollY,
      zoom: d.zoom,
      parsedMap: d.parsedMap,
      manualAnswerPages: d.manualAnswerPages || {},
      bookmarkedQuestions: d.bookmarkedQuestions || [],
      quizProgress: d.quizProgress || {},
      questionNotes: d.questionNotes || {},
      calibration: d.calibration,
    })),
    annotations: anns.map((a) => ({
      hash: a.hash,
      pageNumber: a.pageNumber,
      strokes: a.strokes,
    })),
  };
}

export async function importBackupJson(
  payload: BackupPayload
): Promise<{ updatedDocs: number; restoredAnnotations: number; settings?: AppSettings }> {
  if (
    !payload ||
    (payload.app !== 'Key to Study' && payload.app !== 'KeySplit') ||
    !Array.isArray(payload.documents)
  ) {
    throw new Error('Invalid Key to Study backup JSON file.');
  }

  const db = await openDB();
  const existingDocs = await getAllDocuments();
  const existingMap = new Map(existingDocs.map((d) => [d.hash, d]));

  let updatedDocs = 0;
  let restoredAnnotations = 0;

  const tx = db.transaction([STORE_DOCUMENTS, STORE_ANNOTATIONS], 'readwrite');
  const docStore = tx.objectStore(STORE_DOCUMENTS);
  const annStore = tx.objectStore(STORE_ANNOTATIONS);

  for (const item of payload.documents) {
    const existing = existingMap.get(item.hash);
    if (existing) {
      const merged: DocumentRecord = {
        ...existing,
        title: item.title || existing.title,
        lastScrollPage: item.lastScrollPage ?? existing.lastScrollPage,
        lastScrollY: item.lastScrollY ?? existing.lastScrollY,
        zoom: item.zoom ?? existing.zoom,
        parsedMap: item.parsedMap ?? existing.parsedMap,
        sectionCount: item.parsedMap?.sections.length ?? existing.sectionCount,
        answerCount: item.parsedMap?.totalAnswers ?? existing.answerCount,
        manualAnswerPages: item.manualAnswerPages ?? existing.manualAnswerPages,
        bookmarkedQuestions: item.bookmarkedQuestions ?? existing.bookmarkedQuestions ?? [],
        quizProgress: item.quizProgress ?? existing.quizProgress ?? {},
        questionNotes: item.questionNotes ?? existing.questionNotes ?? {},
        calibration: item.calibration ?? existing.calibration,
      };
      docStore.put(merged);
      updatedDocs++;
    }
  }

  if (Array.isArray(payload.annotations)) {
    for (const ann of payload.annotations) {
      if (!ann.hash || !ann.pageNumber || !Array.isArray(ann.strokes)) continue;
      const rec: PageAnnotationsRecord = {
        key: `${ann.hash}:${ann.pageNumber}`,
        hash: ann.hash,
        pageNumber: ann.pageNumber,
        strokes: ann.strokes,
        updatedAt: Date.now(),
      };
      annStore.put(rec);
      restoredAnnotations++;
    }
  }

  await txDone(tx);

  if (payload.settings) {
    saveSettings(payload.settings);
  }

  return {
    updatedDocs,
    restoredAnnotations,
    settings: payload.settings,
  };
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      localStorage.setItem(CROP_DEFAULT_MIGRATION_KEY, '1');
      return DEFAULT_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const merged: AppSettings = { ...DEFAULT_SETTINGS, ...parsed };
    if (localStorage.getItem(CROP_DEFAULT_MIGRATION_KEY) !== '1') {
      merged.cropHeaderFooter = true;
      localStorage.setItem(CROP_DEFAULT_MIGRATION_KEY, '1');
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    }
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(THEME_KEY, settings.theme);
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function hasSeenOnboarding(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingSeen(): void {
  try {
    localStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    // Ignore
  }
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function formatTimestamp(ts: number | null): string {
  if (!ts) return 'Not opened yet';
  const d = new Date(ts);
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();

  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isToday) return `Today, ${timeStr}`;

  const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr}, ${timeStr}`;
}

export function loadSavedQuizSession(): SavedQuizSession | null {
  try {
    const raw = localStorage.getItem(SAVED_QUIZ_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedQuizSession;
    if (!parsed || !Array.isArray(parsed.itemRefs) || parsed.itemRefs.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveQuizSession(session: SavedQuizSession): void {
  try {
    localStorage.setItem(SAVED_QUIZ_KEY, JSON.stringify(session));
  } catch {
    // Ignore quota errors
  }
}

export function clearSavedQuizSession(): void {
  try {
    localStorage.removeItem(SAVED_QUIZ_KEY);
  } catch {
    // Ignore
  }
}

export function loadDailyStudyStats(): DailyStudyStats {
  try {
    const raw = localStorage.getItem(DAILY_STUDY_KEY);
    if (!raw) return { countsByDate: {} };
    const parsed = JSON.parse(raw) as Partial<DailyStudyStats>;
    if (!parsed || typeof parsed.countsByDate !== 'object' || !parsed.countsByDate) {
      return { countsByDate: {} };
    }
    return { countsByDate: parsed.countsByDate };
  } catch {
    return { countsByDate: {} };
  }
}

export function recordDailyStudyAttempt(now = Date.now()): DailyStudyStats {
  const stats = loadDailyStudyStats();
  const key = getLocalDateKey(now);
  stats.countsByDate[key] = (stats.countsByDate[key] ?? 0) + 1;
  // Prune entries older than 120 days to keep localStorage tiny
  const keys = Object.keys(stats.countsByDate).sort();
  if (keys.length > 120) {
    for (const oldKey of keys.slice(0, keys.length - 120)) {
      delete stats.countsByDate[oldKey];
    }
  }
  try {
    localStorage.setItem(DAILY_STUDY_KEY, JSON.stringify(stats));
  } catch {
    // Ignore
  }
  return stats;
}

export function triggerHapticFeedback(
  kind: 'correct' | 'wrong' | 'tap',
  enabled = true
): void {
  if (!enabled) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      if (kind === 'correct') navigator.vibrate(14);
      else if (kind === 'wrong') navigator.vibrate([22, 35, 22]);
      else navigator.vibrate(8);
    }
  } catch {
    // Ignore unsupported platforms
  }
}
