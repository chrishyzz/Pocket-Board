import { parsePgn } from 'chessops/pgn';
import { toStoredGame, type StoredGame } from './db';

const headerPattern = /^\s*\[([A-Za-z][A-Za-z0-9_]*)\s+"((?:\\.|[^"\\])*)"\s*\]\s*$/;

function unescapeHeader(value: string) {
  return value.replace(/\\([\\"])/g, '$1');
}

export function splitPgnGames(input: string): StoredGame[] {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let seenMovetext = false;

  const flush = () => {
    const block = current.join('\n').trim();
    if (block) blocks.push(block);
    current = [];
    seenMovetext = false;
  };

  for (const line of lines) {
    const isHeader = headerPattern.test(line);
    if (isHeader && seenMovetext) flush();
    current.push(line);
    const content = line.trim();
    if (content && !isHeader && !content.startsWith('{') && !content.startsWith(';') && !content.startsWith('%')) {
      seenMovetext = true;
    }
  }
  flush();

  return blocks.map((block) => {
    const headers: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const match = line.match(headerPattern);
      if (match) headers[match[1]] = unescapeHeader(match[2]);
    }
    return toStoredGame(block, headers);
  });
}

export function validateStoredGame(value: unknown): value is StoredGame {
  if (!value || typeof value !== 'object') return false;
  const game = value as Partial<StoredGame>;
  return typeof game.pgn === 'string'
    && !!game.headers
    && typeof game.headers === 'object'
    && ['white', 'black', 'result', 'event', 'date'].every((key) => typeof game[key as keyof StoredGame] === 'string')
    && typeof game.importedAt === 'number';
}

export function isParsablePgn(pgn: string) {
  return parsePgn(pgn).length > 0;
}