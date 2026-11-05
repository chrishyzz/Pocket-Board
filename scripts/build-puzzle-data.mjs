import { createReadStream } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [inputPath, requestedOutputPath] = process.argv.slice(2);
if (!inputPath) {
  console.error('Usage: node scripts/build-puzzle-data.mjs /path/to/puzzles.csv [output-csv]');
  process.exit(1);
}

const outputPath = resolve(requestedOutputPath || 'public/data/puzzles.csv');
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
  if (quoted) throw new Error('Input CSV contains an unterminated quoted field.');
  fields.push(field);
  return fields;
}

const lines = createInterface({ input: createReadStream(resolve(inputPath)), crlfDelay: Infinity });
let header;
let puzzleCount = 0;
const ids = new Set();
for await (const line of lines) {
  if (!header) {
    header = parseCsvRow(line.replace(/^\uFEFF/, ''));
    const missing = requiredColumns.filter((column) => !header.includes(column));
    if (missing.length) throw new Error(`Input CSV is missing required columns: ${missing.join(', ')}.`);
    continue;
  }
  if (!line) continue;
  const values = parseCsvRow(line);
  const row = Object.fromEntries(header.map((column, index) => [column, values[index] ?? '']));
  if (!row.PuzzleId || !row.FEN || row.Moves.trim().split(/\s+/).length < 2) {
    throw new Error(`Input CSV contains invalid puzzle data near row ${puzzleCount + 2}.`);
  }
  if (ids.has(row.PuzzleId)) throw new Error(`Input CSV contains duplicate puzzle ID "${row.PuzzleId}".`);
  ids.add(row.PuzzleId);
  for (const column of ['Rating', 'RatingDeviation', 'Popularity', 'NbPlays']) {
    if (!Number.isFinite(Number(row[column]))) throw new Error(`Puzzle "${row.PuzzleId}" has an invalid ${column}.`);
  }
  if (row.DailyDate && !Number.isFinite(Number(row.DailyDate))) {
    throw new Error(`Puzzle "${row.PuzzleId}" has an invalid DailyDate.`);
  }
  puzzleCount += 1;
}

if (!header || puzzleCount === 0) throw new Error('Input CSV contains no puzzle records.');
await mkdir(dirname(outputPath), { recursive: true });
await copyFile(resolve(inputPath), outputPath);
console.log(`Validated ${puzzleCount.toLocaleString()} puzzles from ${basename(inputPath)}.`);
console.log(`Copied all source columns and categories to ${outputPath}.`);
