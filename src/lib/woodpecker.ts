import type { WoodpeckerSet } from '../db';

/** Moves a set past the puzzle that was just solved, into the next round when it was the last one. */
export function advanceSet(set: WoodpeckerSet, puzzleId: string, mistakes: number, now = Date.now()): WoodpeckerSet {
  const nextIndex = set.currentIndex + 1;
  if (nextIndex < set.puzzleIds.length) return { ...set, currentIndex: nextIndex };
  return {
    ...set,
    currentIndex: 0,
    cycle: set.cycle + 1,
    cycleStartedAt: undefined,
    cycleElapsedMs: 0,
    cycleMistakes: {},
    cycles: [...set.cycles, {
      number: set.cycle,
      durationMs: (set.cycleElapsedMs || 0) + Math.max(0, now - (set.cycleStartedAt || now)),
      mistakesByPuzzle: { ...set.cycleMistakes, [puzzleId]: mistakes },
      completedAt: new Date(now).toISOString(),
    }],
  };
}
