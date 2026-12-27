export type ThemeMode = 'light' | 'dark' | 'amoled' | 'warm';

export type AnnotationTool = 'pan' | 'pen' | 'highlighter' | 'eraser';

export interface StrokePoint {
  x: number; // Normalized 0..1 relative to page width
  y: number; // Normalized 0..1 relative to page height
  pressure: number; // 0.1..1.0 (Apple Pencil / pointer pressure)
}

export interface AnnotationStroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: string;
  width: number; // Relative stroke thickness in px at scale 1.0
  points: StrokePoint[];
}

export interface PageAnnotationsRecord {
  key: string; // `${hash}:${pageNumber}`
  hash: string;
  pageNumber: number;
  strokes: AnnotationStroke[];
  updatedAt: number;
}

export interface QuestionAnchor {
  qNo: string;
  numericNo: number;
  page: number; // 1-based page number
  x: number; // PDF points from left
  y: number; // PDF points from top of page
  height: number; // Estimated question block height in PDF points
  pageWidth: number;
  pageHeight: number;
  yNorm: number; // 0..1 from top of page
  heightNorm: number; // 0..1 relative to page height
  sectionId?: string;
  linkedAnswer?: string;
  linkedAnswerSectionId?: string;
  linkedExplanationPage?: number;
  linkedExplanationYNorm?: number;
  linkedExplanationSectionId?: string;
}

export interface ExplanationAnchor {
  qNo: string;
  numericNo: number;
  page: number; // 1-based page number
  x: number; // PDF points from left
  y: number; // PDF points from top of page
  height: number; // Estimated explanation block height in PDF points
  pageWidth: number;
  pageHeight: number;
  yNorm: number; // 0..1 from top of page
  heightNorm: number; // 0..1 relative to page height
  sectionId?: string;
  linkedQuestionPage?: number;
  linkedQuestionYNorm?: number;
  linkedQuestionSectionId?: string;
  preview?: string;
  matchSource?:
    | 'explicit-header'
    | 'numbered-after-key'
    | 'inline-after-question'
    | 'stem-match'
    | 'sequential-fallback'
    | 'back-of-book';
}

export interface AnswerKeyEntry {
  qNo: string;
  numericNo: number;
  answer: string;
  sourcePage: number;
  sourceY: number;
  sectionId?: string;
  linkedPage?: number;
  linkedYNorm?: number;
  linkedSectionId?: string;
  linkedExplanationPage?: number;
  linkedExplanationYNorm?: number;
  linkedExplanationSectionId?: string;
  sourceKind?: 'table' | 'column-table' | 'indicator' | 'pinned';
}

export interface ParsedSection {
  id: string;
  index: number;
  title: string;
  startPage: number;
  startY: number;
  startYNorm: number;
  endPage: number;
  answerKeyPage?: number;
  explanationStartPage?: number;
  questions: QuestionAnchor[];
  answers: AnswerKeyEntry[];
  explanations?: ExplanationAnchor[];
  isManualPin?: boolean;
}

export interface ParsedDocumentMap {
  version: number;
  parsedAt: number;
  totalPages: number;
  sections: ParsedSection[];
  totalQuestions: number;
  totalAnswers: number;
  totalExplanations?: number;
}

export type SelectionRole = 'toc' | 'title' | 'answerKey' | 'correctAnswer' | 'explanation';

export interface SelectedPdfRegion {
  role: SelectionRole;
  page: number;
  x0: number; // Normalized 0..1
  y0: number;
  x1: number;
  y1: number;
  sampleText: string;
  fontSize?: number;
  isBold?: boolean;
  xNorm?: number;
  headingKeyword?: string;
  questionColXNorm?: number;
  answerColXNorm?: number;
  indicatorPhrase?: string;
}

export interface SectionCalibrationProfile {
  tocRegions: SelectedPdfRegion[];
  titleSample?: SelectedPdfRegion;
  answerKeySample?: SelectedPdfRegion;
  correctAnswerSample?: SelectedPdfRegion;
  explanationSample?: SelectedPdfRegion;
}

export type MasteryStatus = 'unseen' | 'weak' | 'learning' | 'mastered';

export interface QuestionMasteryRecord {
  attempts: number;
  correct: number;
  streak: number; // Consecutive correct answers (>= 2 => mastered)
  lastResult: 'correct' | 'wrong';
  lastChoice?: string;
  lastAnsweredAt: number;
  nextReviewAt?: number; // Spaced review timestamp (epoch ms)
}

export type QuizFilter =
  | 'all'
  | 'due'
  | 'unseen'
  | 'weak'
  | 'learning'
  | 'unmastered'
  | 'bookmarked'
  | 'noted';
export type QuizOrder = 'random' | 'weak-first' | 'sequential';
export type ScoringPreset = 'none' | 'neet' | 'inicet';

export interface QuizConfig {
  selectedDocHashes: string[];
  selectedSectionKeys: string[]; // `${docHash}::${sectionId}`
  filter: QuizFilter;
  order: QuizOrder;
  limit: number | 'all';
  instantFeedback: boolean;
}

export interface SavedQuizSessionItemRef {
  docHash: string;
  sectionId: string;
  numericNo: number;
  page: number;
  qNo: string;
}

export interface SavedQuizSession {
  savedAt: number;
  itemRefs: SavedQuizSessionItemRef[];
  instantFeedback: boolean;
  currentIndex: number;
  selectedChoices: Record<string, string>;
  gradedIds: string[];
  eliminatedByItem: Record<string, string[]>;
  examTotalSec: number; // 0 = untimed
  examTimeLeftSec: number;
  scoringPreset?: ScoringPreset;
}

export interface DailyStudyStats {
  countsByDate: Record<string, number>; // 'YYYY-MM-DD' -> answered count
}

export interface DocumentRecord {
  hash: string;
  title: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  sectionCount: number;
  answerCount: number;
  addedAt: number;
  lastOpenedAt: number | null;
  lastScrollPage: number;
  lastScrollY: number;
  zoom: number;
  parsedMap: ParsedDocumentMap | null;
  manualAnswerPages: Record<string, number[]>; // sectionId -> pinned PDF page numbers
  bookmarkedQuestions?: string[]; // `${sectionId}:${numericNo}` keys
  quizProgress?: Record<string, QuestionMasteryRecord>; // `${sectionId}:${numericNo}` -> mastery record
  questionNotes?: Record<string, string>; // `${sectionId}:${numericNo}` -> user mnemonic/note
  calibration?: SectionCalibrationProfile;
  watermarksRemoved?: boolean;
}

export interface FileBlobRecord {
  hash: string;
  data: ArrayBuffer;
  fileName: string;
  fileSize: number;
  addedAt: number;
}

export interface AppSettings {
  theme: ThemeMode;
  applyThemeToDocument: boolean;
  cropHeaderFooter: boolean;
  cropTopPct: number; // 0..20 (% of page height cropped from top)
  cropBottomPct: number; // 0..20 (% of page height cropped from bottom)
  spoilerMask: boolean;
  autoFollowSection: boolean;
  pencilInstantInk: boolean;
  removeWatermarksOnImport: boolean;
  defaultSplitRatio: number; // e.g., 0.7
  showAnnotationTools: boolean;
  sideDockEdge: 'left' | 'right';
  sideDockYRatio: number; // 0..1 vertical ratio along viewport edge
  cropSideMargins?: boolean; // Auto-trim blank left/right PDF margins to enlarge text
  readMode?: 'pdf' | 'reader'; // Switch between original PDF pages and Reflow Reader Mode
  readerFontSize?: number; // Font size (px) for Reflow Reader Mode (13..22)
  dimMediaInDarkMode?: boolean; // Soft invert/dim white diagram crops in dark/AMOLED/warm themes
  hapticsEnabled?: boolean; // Subtle vibration feedback when grading answers on Android
  dailyQuizGoal?: number; // Daily answered questions target
  keepScreenAwake?: boolean; // Keep screen awake via Wake Lock API while studying/quizzing
}

export interface BackupPayload {
  app: 'Key to Study' | 'KeySplit';
  schemaVersion: 1;
  exportedAt: number;
  settings: AppSettings;
  documents: Array<{
    hash: string;
    title: string;
    lastScrollPage: number;
    lastScrollY: number;
    zoom: number;
    parsedMap: ParsedDocumentMap | null;
    manualAnswerPages: Record<string, number[]>;
    bookmarkedQuestions?: string[];
    quizProgress?: Record<string, QuestionMasteryRecord>;
    questionNotes?: Record<string, string>;
    calibration?: SectionCalibrationProfile;
  }>;
  annotations: Array<{
    hash: string;
    pageNumber: number;
    strokes: AnnotationStroke[];
  }>;
}

export interface ImportProgress {
  active: boolean;
  fileName: string;
  stage: 'hashing' | 'cleaning' | 'storing' | 'parsing' | 'done';
  percent: number;
  currentFileIndex: number;
  totalFiles: number;
}
