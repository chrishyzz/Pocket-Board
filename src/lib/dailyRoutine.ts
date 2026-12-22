import { db, type DailyRoutine } from '../db';

export const DEFAULT_PUZZLE_COUNT = 6;

export async function loadRoutine(): Promise<DailyRoutine> {
  return await db.dailyRoutine.get('routine')
    || { id: 'routine', sparPlayed: {}, puzzleCount: DEFAULT_PUZZLE_COUNT, puzzleDate: '', puzzles: [] };
}
