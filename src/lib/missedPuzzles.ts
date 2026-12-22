import { db, type PuzzleAttempt } from '../db';
import { todayKey } from './daily';

function isMiss(attempt: PuzzleAttempt) {
  return attempt.result === 'abandoned' || attempt.mistakes > 0;
}

/**
 * The last go at each missed puzzle, longest ago first.
 * A puzzle counts as missed when the last go at it, anywhere in the app, had a mistake or was given up.
 * One tried today waits until tomorrow, so it isn't solved from memory.
 */
export async function loadMissedAttempts(now = new Date()): Promise<PuzzleAttempt[]> {
  const today = todayKey(now);
  const latest = new Map<string, PuzzleAttempt>();
  await db.attempts.orderBy('id').each((attempt) => { latest.set(attempt.puzzleId, attempt); });
  return [...latest.values()]
    .filter((attempt) => isMiss(attempt) && todayKey(new Date(attempt.date)) !== today)
    .sort((left, right) => left.date.localeCompare(right.date));
}
