import type { PuzzleRecord } from '../db';

export const MIN_PUZZLE_RATING = 1300;
export const MAX_PUZZLE_RATING = 2900;
export const PUZZLE_RATING_STEP = 100;
export const DEFAULT_PUZZLE_RATING = 1800;
/** How far below and above the chosen rating puzzles are taken from. */
export const PUZZLE_RATING_SPREAD = 100;
const OLD_DEFAULT_RATING_MAXIMUM = 2500;

export interface PuzzleCategorySelection {
  theme: string;
  openingTag: string;
  rating: number;
}

const themeOrder = [
  'opening',
  'middlegame',
  'endgame',
  'rookEndgame',
  'bishopEndgame',
  'pawnEndgame',
  'knightEndgame',
  'queenEndgame',
  'queenRookEndgame',
  'mateIn1',
  'mateIn2',
  'mateIn3',
  'mateIn4',
  'mateIn5',
  'fork',
  'pin',
  'skewer',
  'discoveredAttack',
  'doubleCheck',
  'capturingDefender',
  'deflection',
  'attraction',
  'intermezzo',
  'sacrifice',
  'attackingF2F7',
  'overloading',
  'trappedPiece',
  'windmill',
  'xRayAttack',
];

const themeLabels: Record<string, string> = {
  attackingF2F7: 'Attacking f2/f7',
  attraction: 'Decoy',
  capturingDefender: 'Removal of the Defender',
  intermezzo: 'Zwischenzug',
  queenRookEndgame: 'Queen and Rook',
  xRayAttack: 'X-Ray Attack',
};

function normalizeCategory(value: string) {
  return value.replace(/[_-]+/g, ' ').trim().toLowerCase();
}

export function formatPuzzleCategory(value: string) {
  if (themeLabels[value]) return themeLabels[value];
  return value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function sortPuzzleThemes(themes: string[]) {
  return [...themes].sort((left, right) => {
    const leftOrder = themeOrder.indexOf(left);
    const rightOrder = themeOrder.indexOf(right);
    const leftRank = leftOrder < 0 ? Number.POSITIVE_INFINITY : leftOrder;
    const rightRank = rightOrder < 0 ? Number.POSITIVE_INFINITY : rightOrder;
    return leftRank - rightRank || formatPuzzleCategory(left).localeCompare(formatPuzzleCategory(right));
  });
}

export function clampPuzzleRating(value: number) {
  const bounded = Math.min(MAX_PUZZLE_RATING, Math.max(MIN_PUZZLE_RATING, Number.isFinite(value) ? value : DEFAULT_PUZZLE_RATING));
  return Math.round(bounded / PUZZLE_RATING_STEP) * PUZZLE_RATING_STEP;
}

/** Where the slider starts. A highest rating typed into an earlier version is kept as the top of the range. */
export function startingPuzzleRating(rating?: number, oldMaximum?: number) {
  if (rating !== undefined) return clampPuzzleRating(rating);
  if (oldMaximum === undefined || oldMaximum === OLD_DEFAULT_RATING_MAXIMUM) return DEFAULT_PUZZLE_RATING;
  return clampPuzzleRating(oldMaximum - PUZZLE_RATING_SPREAD);
}

/** Theme and opening only. Reviews that are due use this, so a rating change never hides them. */
export function puzzleMatchesKind(puzzle: PuzzleRecord, { theme, openingTag }: Omit<PuzzleCategorySelection, 'rating'>) {
  const openingSearch = normalizeCategory(openingTag);
  return (theme === 'any' || puzzle.themes.includes(theme))
    && (!openingSearch || puzzle.openingTags.some((tag) => normalizeCategory(tag).includes(openingSearch)));
}

export function puzzleMatchesCategories(puzzle: PuzzleRecord, selection: PuzzleCategorySelection) {
  return Math.abs(puzzle.rating - selection.rating) <= PUZZLE_RATING_SPREAD && puzzleMatchesKind(puzzle, selection);
}
