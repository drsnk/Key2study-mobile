import {
  DocumentRecord,
  MasteryStatus,
  ParsedSection,
  QuestionAnchor,
  QuestionMasteryRecord,
  QuizConfig,
  ScoringPreset,
} from '../types';

export interface QuizItem {
  id: string; // `${docHash}::${sectionId}:${numericNo}`
  docHash: string;
  docTitle: string;
  sectionId: string;
  sectionIndex: number;
  sectionTitle: string;
  questionKey: string; // `${sectionId}:${numericNo}` (matches DocumentRecord.quizProgress & bookmarkedQuestions)
  question: QuestionAnchor;
  answerLetter: string; // Normalized 'A' | 'B' | 'C' | 'D' | 'E' (or raw uppercased answer if non-letter)
  rawAnswer: string;
  status: MasteryStatus;
  isBookmarked: boolean;
  hasNote?: boolean;
}

export interface MasteryStats {
  total: number;
  unseen: number;
  weak: number;
  learning: number;
  mastered: number;
  due: number;
  attempted: number;
  totalAttempts: number;
  totalCorrect: number;
  masteryPct: number; // 0..100 (mastered / total)
  progressPct: number; // 0..100 (attempted / total)
  accuracyPct: number; // 0..100 (totalCorrect / totalAttempts)
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function getLocalDateKey(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeStudyStreak(
  countsByDate: Record<string, number>,
  now = Date.now()
): { todayCount: number; streak: number } {
  const todayKey = getLocalDateKey(now);
  const todayCount = countsByDate[todayKey] ?? 0;
  let streak = 0;
  const cursor = new Date(now);
  // Allow streak to stay alive if user studied yesterday even before answering today
  if (todayCount <= 0) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (true) {
    const key = getLocalDateKey(cursor.getTime());
    if ((countsByDate[key] ?? 0) > 0) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
    if (streak > 3650) break;
  }
  return { todayCount, streak };
}

/**
 * Lightweight SM-2-lite interval schedule:
 * - Wrong answer => due immediately (review same day)
 * - Streak 1 (Learning) => 1 day
 * - Streak 2 (Mastered) => 3 days
 * - Streak 3 => 7 days
 * - Streak 4 => 14 days
 * - Streak 5+ => 30 days
 */
export function computeNextReviewAt(isCorrect: boolean, nextStreak: number, now = Date.now()): number {
  if (!isCorrect) return now;
  const days =
    nextStreak <= 1 ? 1 : nextStreak === 2 ? 3 : nextStreak === 3 ? 7 : nextStreak === 4 ? 14 : 30;
  return now + days * DAY_MS;
}

export function isQuestionDue(record?: QuestionMasteryRecord | null, now = Date.now()): boolean {
  if (!record || record.attempts <= 0) return false;
  if (record.lastResult === 'wrong') return true;
  if (typeof record.nextReviewAt !== 'number') return false;
  return record.nextReviewAt <= now;
}

export function cleanQuizTitle(raw: string): string {
  return raw
    .replace(/\.pdf$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function cleanSectionName(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed
    .replace(/^\d{1,3}\s*(?:[.):\-–—]\s*|\s+)/, '')
    .replace(/^\d{1,3}\.(?=[A-Za-z])/, '')
    .trim();
  return stripped.length >= 3 && /[A-Za-z]{3}/.test(stripped) ? stripped : trimmed;
}

export function questionStorageKey(sectionId: string, q: Pick<QuestionAnchor, 'numericNo'>): string {
  return `${sectionId}:${q.numericNo}`;
}

export function sectionSelectionKey(docHash: string, sectionId: string): string {
  return `${docHash}::${sectionId}`;
}

/**
 * Extract the canonical single option letter (A-E) from an answer-key string such as
 * "A", "b.", "(C)", "D) Organ of Corti", or "Ans: B".
 */
export function extractAnswerLetter(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^ans(?:wer)?\s*[:.\-]?\s*/i, '').trim();
  const letterMatch = cleaned.match(/^\(?([A-Ea-e])(?:\s*[.):\-–—]|\s|$)/);
  if (letterMatch) return letterMatch[1].toUpperCase();
  const singleMatch = cleaned.match(/^([A-Ea-e])$/);
  if (singleMatch) return singleMatch[1].toUpperCase();
  return cleaned.toUpperCase();
}

export function isChoiceMatchingAnswer(choiceLabel: string, rawAnswer?: string | null): boolean {
  const choice = choiceLabel.trim().toUpperCase();
  const canonical = extractAnswerLetter(rawAnswer);
  if (!choice || !canonical) return false;
  return canonical === choice;
}

export function getMasteryStatus(record?: QuestionMasteryRecord | null): MasteryStatus {
  if (!record || record.attempts <= 0) return 'unseen';
  if (record.lastResult === 'wrong') return 'weak';
  if (record.streak >= 2) return 'mastered';
  return 'learning';
}

export function applyAttemptToRecord(
  prev: QuestionMasteryRecord | undefined,
  isCorrect: boolean,
  choice?: string,
  now = Date.now()
): QuestionMasteryRecord {
  const nextStreak = isCorrect ? (prev?.streak ?? 0) + 1 : 0;
  return {
    attempts: (prev?.attempts ?? 0) + 1,
    correct: (prev?.correct ?? 0) + (isCorrect ? 1 : 0),
    streak: nextStreak,
    lastResult: isCorrect ? 'correct' : 'wrong',
    lastChoice: choice,
    lastAnsweredAt: now,
    nextReviewAt: computeNextReviewAt(isCorrect, nextStreak, now),
  };
}

export function computeMasteryStatsFromItems(
  items: Array<{ record?: QuestionMasteryRecord | null }>,
  now = Date.now()
): MasteryStats {
  let unseen = 0;
  let weak = 0;
  let learning = 0;
  let mastered = 0;
  let due = 0;
  let totalAttempts = 0;
  let totalCorrect = 0;

  for (const item of items) {
    const rec = item.record;
    const status = getMasteryStatus(rec);
    if (status === 'unseen') unseen++;
    else if (status === 'weak') weak++;
    else if (status === 'learning') learning++;
    else mastered++;

    if (isQuestionDue(rec, now)) due++;

    if (rec) {
      totalAttempts += rec.attempts;
      totalCorrect += rec.correct;
    }
  }

  const total = items.length;
  const attempted = weak + learning + mastered;
  return {
    total,
    unseen,
    weak,
    learning,
    mastered,
    due,
    attempted,
    totalAttempts,
    totalCorrect,
    masteryPct: total > 0 ? Math.round((mastered / total) * 100) : 0,
    progressPct: total > 0 ? Math.round((attempted / total) * 100) : 0,
    accuracyPct: totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : 0,
  };
}

export function getQuizReadyQuestions(section: ParsedSection): QuestionAnchor[] {
  return section.questions.filter((q) => Boolean(q.linkedAnswer && q.linkedAnswer.trim().length > 0));
}

export function computeSectionMastery(doc: DocumentRecord, section: ParsedSection): MasteryStats {
  const progress = doc.quizProgress ?? {};
  const qs = getQuizReadyQuestions(section);
  return computeMasteryStatsFromItems(
    qs.map((q) => ({ record: progress[questionStorageKey(section.id, q)] }))
  );
}

export function computeDocumentMastery(doc: DocumentRecord): MasteryStats {
  const sections = doc.parsedMap?.sections ?? [];
  const progress = doc.quizProgress ?? {};
  const items: Array<{ record?: QuestionMasteryRecord | null }> = [];
  for (const sec of sections) {
    for (const q of getQuizReadyQuestions(sec)) {
      items.push({ record: progress[questionStorageKey(sec.id, q)] });
    }
  }
  return computeMasteryStatsFromItems(items);
}

export function computeGlobalMastery(docs: DocumentRecord[]): MasteryStats {
  const items: Array<{ record?: QuestionMasteryRecord | null }> = [];
  for (const doc of docs) {
    const progress = doc.quizProgress ?? {};
    for (const sec of doc.parsedMap?.sections ?? []) {
      for (const q of getQuizReadyQuestions(sec)) {
        items.push({ record: progress[questionStorageKey(sec.id, q)] });
      }
    }
  }
  return computeMasteryStatsFromItems(items);
}

/**
 * Fisher-Yates unbiased shuffle so randomized quiz sets have no repeats and no ordering bias.
 */
export function shuffleArray<T>(input: T[], rng: () => number = Math.random): T[] {
  const out = input.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Gather all eligible quiz items for the selected PDFs and sections before applying pool limit/order.
 */
export function collectFilteredQuizItems(
  docs: DocumentRecord[],
  config: Pick<QuizConfig, 'selectedDocHashes' | 'selectedSectionKeys' | 'filter'>
): QuizItem[] {
  const docSet = new Set(config.selectedDocHashes);
  const secKeySet = new Set(config.selectedSectionKeys);
  const hasExplicitSections = secKeySet.size > 0;
  const items: QuizItem[] = [];

  for (const doc of docs) {
    if (!docSet.has(doc.hash)) continue;
    const progress = doc.quizProgress ?? {};
    const notesMap = doc.questionNotes ?? {};
    const bookmarkedSet = new Set(doc.bookmarkedQuestions ?? []);
    const docTitle = cleanQuizTitle(doc.title);

    for (const sec of doc.parsedMap?.sections ?? []) {
      const selKey = sectionSelectionKey(doc.hash, sec.id);
      if (hasExplicitSections && !secKeySet.has(selKey)) continue;

      const secTitle = cleanSectionName(sec.title);
      for (const q of getQuizReadyQuestions(sec)) {
        const qKey = questionStorageKey(sec.id, q);
        const rec = progress[qKey];
        const status = getMasteryStatus(rec);
        const isBookmarked = bookmarkedSet.has(qKey);
        const hasNote = Boolean(notesMap[qKey] && notesMap[qKey].trim().length > 0);

        if (config.filter === 'due' && !isQuestionDue(rec)) continue;
        if (config.filter === 'unseen' && status !== 'unseen') continue;
        if (config.filter === 'weak' && status !== 'weak') continue;
        if (config.filter === 'learning' && status !== 'learning') continue;
        if (config.filter === 'unmastered' && status === 'mastered') continue;
        if (config.filter === 'bookmarked' && !isBookmarked) continue;
        if (config.filter === 'noted' && !hasNote) continue;

        const rawAnswer = (q.linkedAnswer ?? '').trim();
        items.push({
          id: `${doc.hash}::${qKey}`,
          docHash: doc.hash,
          docTitle,
          sectionId: sec.id,
          sectionIndex: sec.index,
          sectionTitle: secTitle,
          questionKey: qKey,
          question: q,
          answerLetter: extractAnswerLetter(rawAnswer),
          rawAnswer,
          status,
          isBookmarked,
          hasNote,
        });
      }
    }
  }

  return items;
}

export interface ScoringBreakdown {
  preset: ScoringPreset;
  score: number;
  maxScore: number;
  gained: number;
  deducted: number;
  label: string;
}

export function computeScoringBreakdown(
  correct: number,
  wrong: number,
  total: number,
  preset: ScoringPreset
): ScoringBreakdown {
  if (preset === 'neet') {
    const gained = correct * 4;
    const deducted = wrong * 1;
    return {
      preset,
      score: gained - deducted,
      maxScore: total * 4,
      gained,
      deducted,
      label: '+4 / −1',
    };
  }
  if (preset === 'inicet') {
    const gained = correct * 1;
    const deducted = Number((wrong / 3).toFixed(2));
    return {
      preset,
      score: Number((gained - wrong / 3).toFixed(2)),
      maxScore: total,
      gained,
      deducted,
      label: '+1 / −0.33',
    };
  }
  return {
    preset: 'none',
    score: correct,
    maxScore: total,
    gained: correct,
    deducted: 0,
    label: 'No negative',
  };
}

export interface WeakChapterEntry {
  docHash: string;
  docTitle: string;
  sectionId: string;
  sectionIndex: number;
  sectionTitle: string;
  total: number;
  attempted: number;
  weak: number;
  accuracyPct: number;
  masteryPct: number;
}

/**
 * Rank attempted chapters across all PDFs by lowest accuracy first, then most weak questions.
 */
export function computeWeakestChapters(docs: DocumentRecord[], limit = 5): WeakChapterEntry[] {
  const entries: WeakChapterEntry[] = [];
  for (const doc of docs) {
    const docTitle = cleanQuizTitle(doc.title);
    for (const sec of doc.parsedMap?.sections ?? []) {
      const stats = computeSectionMastery(doc, sec);
      if (stats.attempted === 0) continue;
      entries.push({
        docHash: doc.hash,
        docTitle,
        sectionId: sec.id,
        sectionIndex: sec.index,
        sectionTitle: cleanSectionName(sec.title),
        total: stats.total,
        attempted: stats.attempted,
        weak: stats.weak,
        accuracyPct: stats.accuracyPct,
        masteryPct: stats.masteryPct,
      });
    }
  }
  entries.sort((a, b) => {
    if (a.accuracyPct !== b.accuracyPct) return a.accuracyPct - b.accuracyPct;
    if (a.weak !== b.weak) return b.weak - a.weak;
    return b.attempted - a.attempted;
  });
  return entries.slice(0, limit);
}

/**
 * Rebuild full QuizItem objects from compact persisted session references.
 */
export function hydrateSavedQuizItems(
  docs: DocumentRecord[],
  refs: Array<{ docHash: string; sectionId: string; numericNo: number; page: number; qNo: string }>
): QuizItem[] {
  const docByHash = new Map(docs.map((d) => [d.hash, d]));
  const items: QuizItem[] = [];
  for (const ref of refs) {
    const doc = docByHash.get(ref.docHash);
    const sec = doc?.parsedMap?.sections.find((s) => s.id === ref.sectionId);
    const q = sec?.questions.find(
      (cand) => cand.numericNo === ref.numericNo && cand.page === ref.page && cand.qNo === ref.qNo
    );
    if (!doc || !sec || !q || !q.linkedAnswer?.trim()) continue;
    const qKey = questionStorageKey(sec.id, q);
    const rec = doc.quizProgress?.[qKey];
    const rawAnswer = q.linkedAnswer.trim();
    items.push({
      id: `${doc.hash}::${qKey}`,
      docHash: doc.hash,
      docTitle: cleanQuizTitle(doc.title),
      sectionId: sec.id,
      sectionIndex: sec.index,
      sectionTitle: cleanSectionName(sec.title),
      questionKey: qKey,
      question: q,
      answerLetter: extractAnswerLetter(rawAnswer),
      rawAnswer,
      status: getMasteryStatus(rec),
      isBookmarked: Boolean(doc.bookmarkedQuestions?.includes(qKey)),
    });
  }
  return items;
}

/**
 * Build the final ordered and capped quiz session list.
 */
export function buildQuizPool(
  docs: DocumentRecord[],
  config: QuizConfig,
  rng: () => number = Math.random
): QuizItem[] {
  const filtered = collectFilteredQuizItems(docs, config);

  let ordered: QuizItem[];
  if (config.order === 'random') {
    ordered = shuffleArray(filtered, rng);
  } else if (config.order === 'weak-first') {
    const priority: Record<MasteryStatus, number> = {
      weak: 0,
      unseen: 1,
      learning: 2,
      mastered: 3,
    };
    // Shuffle within each priority bucket so review sessions stay fresh
    const grouped: Record<MasteryStatus, QuizItem[]> = {
      weak: [],
      unseen: [],
      learning: [],
      mastered: [],
    };
    for (const item of filtered) {
      grouped[item.status].push(item);
    }
    ordered = [
      ...shuffleArray(grouped.weak, rng),
      ...shuffleArray(grouped.unseen, rng),
      ...shuffleArray(grouped.learning, rng),
      ...shuffleArray(grouped.mastered, rng),
    ].sort((a, b) => priority[a.status] - priority[b.status]);
  } else {
    ordered = filtered;
  }

  if (config.limit === 'all') return ordered;
  return ordered.slice(0, Math.max(1, config.limit));
}
