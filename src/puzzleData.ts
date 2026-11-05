import { db, type PuzzleCatalogMetadata } from './db';

const puzzleCatalogVersion = 3;
const importBatchSize = 1000;

let seedTask: Promise<number> | undefined;

export function ensurePuzzleCatalog() {
  if (!seedTask) {
    seedTask = (async () => {
      const [metadata, existingCount] = await Promise.all([
        db.puzzleCatalogMetadata.get('puzzles'),
        db.puzzles.count(),
      ]);
      if (metadata?.version === puzzleCatalogVersion && metadata.puzzleCount === existingCount) return existingCount;

      const response = await fetch('/data/puzzles.csv');
      if (!response.ok) throw new Error('Puzzle data could not be loaded from this installation.');
      const { parsePuzzleCatalogCsv } = await import('./lib/puzzleCatalogCsv');
      const puzzles = parsePuzzleCatalogCsv(await response.text());
      if (!puzzles.length) throw new Error('No valid puzzles were found in the local dataset.');

      const catalogMetadata: PuzzleCatalogMetadata = {
        id: 'puzzles',
        version: puzzleCatalogVersion,
        puzzleCount: puzzles.length,
      };
      await db.transaction(
        'rw',
        db.puzzles,
        db.puzzleCatalogMetadata,
        db.woodpeckerSets,
        db.attempts,
        db.reviewCards,
        async () => {
          await db.puzzles.clear();
          await db.woodpeckerSets.clear();
          await db.attempts.clear();
          await db.reviewCards.clear();
          for (let offset = 0; offset < puzzles.length; offset += importBatchSize) {
            await db.puzzles.bulkPut(puzzles.slice(offset, offset + importBatchSize));
          }
          await db.puzzleCatalogMetadata.put(catalogMetadata);
        },
      );
      return puzzles.length;
    })().catch((error: unknown) => {
      seedTask = undefined;
      throw error;
    });
  }
  return seedTask;
}
