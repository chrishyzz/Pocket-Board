import type { PuzzleRecord } from '../db';

export const DEFAULT_PUZZLE_RATING_MAXIMUM = 2500;

export interface PuzzleCategorySelection {
  theme: string;
  openingTag: string;
  minRating: number;
  maxRating: number;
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
