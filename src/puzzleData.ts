import { db, type PuzzleRecord } from './db';

let seedTask: Promise<number> | undefined;

export function ensurePuzzleCatalog() {
  if (!seedTask) {
    seedTask = (async () => {
      const existing = await db.puzzles.count();
      if (existing > 0) return existing;

      const response = await fetch('/data/puzzles.json');
      if (!response.ok) throw new Error('Puzzle data could not be loaded from this installation.');
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error('Puzzle data has an unexpected format.');
      const puzzles = data.filter(isPuzzleRecord);
      if (!puzzles.length) throw new Error('No valid puzzles were found in the local dataset.');
      await db.puzzles.bulkPut(puzzles);
      return puzzles.length;
    })().catch((error: unknown) => {
      seedTask = undefined;
      throw error;
    });
  }
  return seedTask;
}

function isPuzzleRecord(value: unknown): value is PuzzleRecord {
  if (!value || typeof value !== 'object') return false;
  const puzzle = value as Partial<PuzzleRecord>;
  return typeof puzzle.id === 'string'
    && typeof puzzle.fen === 'string'
    && Array.isArray(puzzle.moves)
    && puzzle.moves.length > 1
    && puzzle.moves.every((move) => typeof move === 'string')
    && typeof puzzle.rating === 'number'
    && Array.isArray(puzzle.themes)
    && puzzle.themes.every((theme) => typeof theme === 'string');
}