import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [inputPath, requestedTarget = '20000', requestedOutputPath] = process.argv.slice(2);
if (!inputPath) {
  console.error('Usage: node scripts/build-puzzle-data.mjs /path/to/lichess_db_puzzle.csv [target-count] [output-json]');
  process.exit(1);
}

const target = Number.parseInt(requestedTarget, 10);
if (!Number.isInteger(target) || target < 1) throw new Error('Target count must be a positive integer.');

const outputPath = resolve(requestedOutputPath || 'public/data/puzzles.json');
const popularityThreshold = 70;
const themes = [
  'advantage', 'crushing', 'defensiveMove', 'discoveredAttack', 'endgame', 'equality',
  'fork', 'hangingPiece', 'mateIn1', 'mateIn2', 'mateIn3', 'pin', 'promotion',
  'queenEndgame', 'sacrifice', 'skewer', 'trappedPiece', 'xRayAttack',
];
const ratingBands = [0, 1000, 1400, 1800, 2200, Number.POSITIVE_INFINITY];
const cells = themes.flatMap((theme) => ratingBands.slice(0, -1).map((_, index) => `${theme}:${index}`));
const perCell = Math.ceil(target / cells.length);
const buckets = new Map(cells.map((cell) => [cell, []]));
const fallback = [];
let eligibleCount = 0;

function parseCsvRow(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted && character === '"' && line[index + 1] === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else {
      field += character;
    }
  }
  fields.push(field);
  return fields;
}

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function reservoirPush(list, value, capacity, seen) {
  if (list.length < capacity) list.push(value);
  else {
    const slot = stableHash(`${value.id}:${seen}`) % seen;
    if (slot < capacity) list[slot] = value;
  }
}

function ratingBand(rating) {
  for (let index = 0; index < ratingBands.length - 1; index += 1) {
    if (rating >= ratingBands[index] && rating < ratingBands[index + 1]) return index;
  }
  return ratingBands.length - 2;
}

const lines = createInterface({ input: createReadStream(resolve(inputPath)), crlfDelay: Infinity });
let columns;
for await (const line of lines) {
  if (!columns) {
    columns = parseCsvRow(line.replace(/^\uFEFF/, ''));
    continue;
  }
  if (!line) continue;
  const values = parseCsvRow(line);
  const row = Object.fromEntries(columns.map((column, index) => [column, values[index] ?? '']));
  const rating = Number(row.Rating);
  const popularity = Number(row.Popularity);
  const puzzleThemes = (row.Themes || '').split(/\s+/).filter(Boolean);
  if (!row.PuzzleId || !row.FEN || !row.Moves || !Number.isFinite(rating) || popularity < popularityThreshold) continue;

  const puzzle = {
    id: row.PuzzleId,
    fen: row.FEN,
    moves: row.Moves.trim().split(/\s+/),
    rating,
    themes: puzzleThemes,
    openingTags: (row.OpeningTags || '').split(/\s+/).filter(Boolean),
  };
  eligibleCount += 1;
  reservoirPush(fallback, puzzle, target, eligibleCount);

  const primaryTheme = themes.find((theme) => puzzleThemes.includes(theme));
  if (primaryTheme) {
    const cell = `${primaryTheme}:${ratingBand(rating)}`;
    const bucket = buckets.get(cell);
    const seen = (bucket.seen || 0) + 1;
    bucket.seen = seen;
    reservoirPush(bucket, puzzle, perCell, seen);
  }
}

if (!columns?.includes('PuzzleId') || !columns.includes('FEN') || !columns.includes('Moves')) {
  throw new Error('CSV header is missing required Lichess puzzle columns.');
}

const selected = [];
const selectedIds = new Set();
for (const bucket of buckets.values()) {
  for (const puzzle of bucket) {
    if (!selectedIds.has(puzzle.id) && selected.length < target) {
      selected.push(puzzle);
      selectedIds.add(puzzle.id);
    }
  }
}
for (const puzzle of fallback) {
  if (!selectedIds.has(puzzle.id) && selected.length < target) {
    selected.push(puzzle);
    selectedIds.add(puzzle.id);
  }
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(selected)}\n`);
console.log(`Read ${basename(inputPath)}: ${eligibleCount} puzzles passed popularity >= ${popularityThreshold}.`);
console.log(`Wrote ${selected.length} balanced puzzles to ${outputPath}.`);