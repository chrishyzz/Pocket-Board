import type { PuzzleRecord } from '../db';

export interface PuzzleCategorySelection {
  theme: string;
  openingTag: string;
  minRating: number;
  maxRating: number;
}

function normalizeCategory(value: string) {
  return value.replace(/[_-]+/g, ' ').trim().toLowerCase();
}

export function formatPuzzleCategory(value: string) {
  return value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function puzzleMatchesCategories(puzzle: PuzzleRecord, selection: PuzzleCategorySelection) {
  const openingSearch = normalizeCategory(selection.openingTag);
  return (selection.theme === 'any' || puzzle.themes.includes(selection.theme))
    && (!openingSearch || puzzle.openingTags.some((tag) => normalizeCategory(tag).includes(openingSearch)))
    && puzzle.rating >= selection.minRating
    && puzzle.rating <= selection.maxRating;
}

export function getPuzzleRatingMaximum(puzzles: PuzzleRecord[]) {
  const highestRating = puzzles.reduce((highest, puzzle) => Math.max(highest, puzzle.rating), 0);
  return Math.max(3000, Math.ceil(highestRating / 100) * 100);
}
