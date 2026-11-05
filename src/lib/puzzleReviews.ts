import { DefaultScheduler, Rating, type DefaultSchedulerCard, type DefaultSchedulerRevlog } from 'ts-fsrs';
import { db, type PuzzleReviewCard, type PuzzleReviewHistoryEntry, type PuzzleStudySettings } from '../db';
import { DEFAULT_PUZZLE_RATING_MAXIMUM } from './puzzleCategories';

export type PuzzleReviewGrade = typeof Rating.Again | typeof Rating.Hard | typeof Rating.Good | typeof Rating.Easy;

interface ReviewInput {
  puzzleId: string;
  grade: PuzzleReviewGrade;
  timeMs: number;
  mistakes: number;
  wasNew: boolean;
  previousCard?: DefaultSchedulerCard;
  reviewedAt?: Date;
}

const schedulerPromise = DefaultScheduler({ enableFuzz: false });
const settingsId = 'puzzle-study' as const;

export function autoGradePuzzle(solved: boolean, timeMs: number, mistakes: number): PuzzleReviewGrade {
  if (!solved) return Rating.Again;
  if (mistakes > 0 || timeMs >= 30_000) return Rating.Hard;
  if (timeMs <= 10_000) return Rating.Easy;
  return Rating.Good;
}

function reviewId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function calculatePuzzleReview(input: ReviewInput) {
  const scheduler = await schedulerPromise;
  const reviewedAt = input.reviewedAt || new Date();
  const previousCard = input.previousCard || scheduler.newCard({ now: reviewedAt });
  const scheduled = scheduler.review({ card: previousCard, grade: input.grade, now: reviewedAt });
  const historyEntry: PuzzleReviewHistoryEntry = {
    id: reviewId(),
    reviewedAt,
    grade: input.grade,
    timeMs: input.timeMs,
    mistakes: input.mistakes,
    wasNew: input.wasNew,
    previousCard,
    revlog: scheduled.revlog,
  };
  return { card: scheduled.card, historyEntry };
}

export async function recordPuzzleReview(input: ReviewInput): Promise<PuzzleReviewCard> {
  const existing = await db.reviewCards.get(input.puzzleId);
  const previousCard = input.previousCard || existing?.card;
  const { card, historyEntry } = await calculatePuzzleReview({ ...input, previousCard });
  const record: PuzzleReviewCard = {
    puzzleId: input.puzzleId,
    card,
    dueAt: card.dueAt,
    history: [...(existing?.history || []), historyEntry],
  };
  await db.reviewCards.put(record);
  return record;
}

export async function overrideLatestReview(puzzleId: string, reviewIdToUpdate: string, grade: PuzzleReviewGrade) {
  const existing = await db.reviewCards.get(puzzleId);
  if (!existing) return undefined;
  const index = existing.history.findIndex((entry) => entry.id === reviewIdToUpdate);
  if (index < 0 || index !== existing.history.length - 1) return existing;

  const previousEntry = existing.history[index];
  const { card, historyEntry } = await calculatePuzzleReview({
    puzzleId,
    grade,
    timeMs: previousEntry.timeMs,
    mistakes: previousEntry.mistakes,
    wasNew: previousEntry.wasNew,
    previousCard: previousEntry.previousCard,
    reviewedAt: previousEntry.reviewedAt,
  });
  const history = [...existing.history];
  history[index] = { ...historyEntry, id: reviewIdToUpdate };
  const updated = { ...existing, card, dueAt: card.dueAt, history };
  await db.reviewCards.put(updated);
  return updated;
}

function todayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function defaultSettings(): PuzzleStudySettings {
  return {
    id: settingsId,
    dailyNewLimit: 10,
    newCountDate: todayKey(),
    newCount: 0,
    puzzleRatingMaximum: DEFAULT_PUZZLE_RATING_MAXIMUM,
  };
}

export async function getPuzzleStudySettings() {
  return db.transaction('rw', db.studySettings, async () => {
    const stored = await db.studySettings.get(settingsId);
    const today = todayKey();
    if (!stored) {
      const settings = defaultSettings();
      await db.studySettings.put(settings);
      return settings;
    }
    const puzzleRatingMaximum = Number.isFinite(stored.puzzleRatingMaximum) && stored.puzzleRatingMaximum! >= 0
      ? stored.puzzleRatingMaximum
      : DEFAULT_PUZZLE_RATING_MAXIMUM;
    if (stored.newCountDate !== today || stored.puzzleRatingMaximum !== puzzleRatingMaximum) {
      const settings = {
        ...stored,
        newCountDate: today,
        newCount: stored.newCountDate !== today ? 0 : stored.newCount,
        puzzleRatingMaximum,
      };
      await db.studySettings.put(settings);
      return settings;
    }
    return stored;
  });
}

export async function setPuzzleRatingMaximum(maximum: number) {
  const puzzleRatingMaximum = Number.isFinite(maximum) ? Math.max(0, Math.floor(maximum)) : DEFAULT_PUZZLE_RATING_MAXIMUM;
  return db.transaction('rw', db.studySettings, async () => {
    const current = (await db.studySettings.get(settingsId)) || defaultSettings();
    const settings = { ...current, puzzleRatingMaximum };
    await db.studySettings.put(settings);
    return settings;
  });
}

export async function setDailyNewLimit(limit: number) {
  const boundedLimit = Math.max(0, Math.min(100, Math.floor(limit)));
  return db.transaction('rw', db.studySettings, async () => {
    const current = (await db.studySettings.get(settingsId)) || defaultSettings();
    const settings = { ...current, dailyNewLimit: boundedLimit };
    await db.studySettings.put(settings);
    return settings;
  });
}

export async function reserveNewPuzzle() {
  return db.transaction('rw', db.studySettings, async () => {
    const current = (await db.studySettings.get(settingsId)) || defaultSettings();
    const today = todayKey();
    const settings = current.newCountDate === today
      ? current
      : { ...current, newCountDate: today, newCount: 0 };
    if (settings.newCount >= settings.dailyNewLimit) {
      if (settings !== current) await db.studySettings.put(settings);
      return false;
    }
    await db.studySettings.put({ ...settings, newCount: settings.newCount + 1 });
    return true;
  });
}

export async function getDueReviewCards(now = new Date()) {
  return (await db.reviewCards.toArray())
    .filter((record) => record.dueAt.getTime() <= now.getTime())
    .sort((left, right) => left.dueAt.getTime() - right.dueAt.getTime());
}

export interface PuzzleReviewStats {
  reviewsToday: number;
  dueCount: number;
  streakDays: number;
  retentionPercent: number;
}

export function calculatePuzzleReviewStats(cards: PuzzleReviewCard[], now = new Date()): PuzzleReviewStats {
  const reviews = cards.flatMap((card) => card.history);
  const currentDay = todayKey(now);
  const days = new Set(reviews.map((review) => todayKey(review.reviewedAt)));
  const reviewsToday = reviews.filter((review) => todayKey(review.reviewedAt) === currentDay).length;
  const cursor = new Date(now);
  cursor.setHours(0, 0, 0, 0);
  if (!days.has(currentDay)) cursor.setDate(cursor.getDate() - 1);
  let streakDays = 0;
  while (days.has(todayKey(cursor))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  const retentionPercent = reviews.length
    ? Math.round((reviews.filter((review) => review.grade !== Rating.Again).length / reviews.length) * 100)
    : 0;
  const dueCount = cards.filter((card) => card.dueAt.getTime() <= now.getTime()).length;
  return { reviewsToday, dueCount, streakDays, retentionPercent };
}

export type { DefaultSchedulerCard, DefaultSchedulerRevlog };