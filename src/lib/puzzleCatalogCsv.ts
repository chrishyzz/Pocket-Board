import type { PuzzleRecord } from '../db';

const requiredColumns = [
  'PuzzleId',
  'FEN',
  'Moves',
  'Rating',
  'RatingDeviation',
  'Popularity',
  'NbPlays',
  'Themes',
  'GameUrl',
  'OpeningTags',
  'DailyDate',
];

export function parsePuzzleCatalogCsv(text: string): PuzzleRecord[] {
  const rows = parseCsvRows(text.replace(/^\uFEFF/, ''));
  const header = rows.shift();
  if (!header) throw new Error('Puzzle CSV is empty.');

  const columns = new Map(header.map((name, index) => [name, index]));
  const missingColumns = requiredColumns.filter((name) => !columns.has(name));
  if (missingColumns.length) {
    throw new Error(`Puzzle CSV is missing required columns: ${missingColumns.join(', ')}.`);
  }

  const puzzles: PuzzleRecord[] = [];
  const seenIds = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (row.length === 1 && !row[0].trim()) continue;
    const lineNumber = index + 2;
    const field = (name: string) => row[columns.get(name)!] ?? '';
    const id = field('PuzzleId');
    const rating = parseNumber(field('Rating'), 'Rating', lineNumber);
    const ratingDeviation = parseNumber(field('RatingDeviation'), 'RatingDeviation', lineNumber);
    const popularity = parseNumber(field('Popularity'), 'Popularity', lineNumber);
    const nbPlays = parseNumber(field('NbPlays'), 'NbPlays', lineNumber);
    const dailyDateValue = field('DailyDate').trim();
    const dailyDate = dailyDateValue ? parseNumber(dailyDateValue, 'DailyDate', lineNumber) : undefined;
    const fen = field('FEN');
    const moves = field('Moves').trim().split(/\s+/).filter(Boolean);

    if (!id || !fen || moves.length < 2) throw new Error(`Puzzle CSV has invalid puzzle data on line ${lineNumber}.`);
    if (seenIds.has(id)) throw new Error(`Puzzle CSV contains duplicate puzzle ID "${id}" on line ${lineNumber}.`);
    seenIds.add(id);

    puzzles.push({
      id,
      fen,
      moves,
      rating,
      ratingDeviation,
      popularity,
      nbPlays,
      themes: field('Themes').trim().split(/\s+/).filter(Boolean),
      gameUrl: field('GameUrl'),
      openingTags: field('OpeningTags').trim().split(/\s+/).filter(Boolean),
      ...(dailyDate === undefined ? {} : { dailyDate }),
    });
  }
  return puzzles;
}

function parseNumber(value: string, field: string, lineNumber: number) {
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed)) {
    throw new Error(`Puzzle CSV has an invalid ${field} value on line ${lineNumber}.`);
  }
  return parsed;
}

function parseCsvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted && character === '"' && text[index + 1] === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === ',') {
      row.push(field);
      field = '';
    } else if (!quoted && (character === '\n' || character === '\r')) {
      row.push(field);
      if (row.some((value) => value.length)) rows.push(row);
      row = [];
      field = '';
      if (character === '\r' && text[index + 1] === '\n') index += 1;
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error('Puzzle CSV contains an unterminated quoted field.');
  if (field.length || row.length) {
    row.push(field);
    if (row.some((value) => value.length)) rows.push(row);
  }
  return rows;
}
