import { db, type PuzzleAttempt, type PuzzleRecord } from '../db';
import { autoGradePuzzle, recordPuzzleReview } from './puzzleReviews';
import { todayKey } from './daily';

export const MISSED_COUNT = 3;

export interface MissedPuzzle {
  puzzle: PuzzleRecord;
  missedAt: Date;
}

export interface MissedPuzzles {
  /** Waiting for another go, longest ago first. */
  puzzles: MissedPuzzle[];
  doneToday: number;
}

function isMiss(attempt: PuzzleAttempt) {
  return attempt.result === 'abandoned' || attempt.mistakes > 0;
}

/**
 * A puzzle counts as missed when the last go at it, anywhere in the app, had a mistake or was given up.
 * One missed today waits until tomorrow, so it isn't solved from memory.
 */
export async function loadMissedPuzzles(now = new Date()): Promise<MissedPuzzles> {
  const today = todayKey(now);
  const latest = new Map<string, PuzzleAttempt>();
  const doneToday = new Set<string>();
  await db.attempts.orderBy('id').each((attempt) => {
    latest.set(attempt.puzzleId, attempt);
    if (attempt.mode === 'missed' && todayKey(new Date(attempt.date)) === today) doneToday.add(attempt.puzzleId);
  });
  const waiting = [...latest.values()]
    .filter((attempt) => isMiss(attempt) && todayKey(new Date(attempt.date)) !== today)
    .sort((left, right) => left.date.localeCompare(right.date));
  const records = await db.puzzles.bulkGet(waiting.map((attempt) => attempt.puzzleId));
  return {
    puzzles: waiting.flatMap((attempt, index) => {
      const puzzle = records[index];
      return puzzle ? [{ puzzle, missedAt: new Date(attempt.date) }] : [];
    }),
    doneToday: doneToday.size,
  };
}

export async function recordMissedAttempt(puzzleId: string, solved: boolean, result: { timeMs: number; mistakes: number }) {
  await db.attempts.add({ puzzleId, result: solved ? 'solved' : 'abandoned', ...result, date: new Date().toISOString(), mode: 'missed' });
  // Puzzles from Solve already have a review date. Counting this go stops the same puzzle coming up again there straight after.
  if (await db.reviewCards.get(puzzleId)) {
    await recordPuzzleReview({ puzzleId, grade: autoGradePuzzle(solved, result.timeMs, result.mistakes), ...result, wasNew: false });
  }
}
