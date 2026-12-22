import type { DrawShape } from 'chessground/draw';
import { makeBoardFen, parseBoardFen, parseFen } from 'chessops/fen';
import type { Board } from 'chessops/board';
import type { Color, Role } from 'chessops/types';
import { kingCastlesTo, makeSquare, parseSquare, parseUci, rookCastlesTo } from 'chessops/util';
import { db, type DailyItem, type DailyState, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { splitComment } from './comments';
import { addMove, exportMoveTree, parseMoveTree, type MoveTree, type MoveTreeNode } from './moveTree';

export const DAILY_COUNT = 5;
export const LINE_LENGTH = 8;
const FIRST_PLY = 8;
// Piece setups start by move 4 and end by move 8. Later than that, too much depends on the middlegame to guess.
const SETUP_FIRST_PLY = 4;
const SETUP_LAST_PLY = 7;
const SETUP_END_PLY = 16;
const SETUP_MIN_PLIES = 8;

/** Where a position sits in the library, so a line can be added back to it. */
export interface NoteSource {
  studyId: number;
  chapterId: string;
  chapterTitle: string;
  path: string[];
}

export interface NoteNode {
  node: MoveTreeNode;
  source: NoteSource;
  orientation: Color;
}

export interface NoteMove {
  san: string;
  uci: string;
  fen: string;
  comment: string;
}

export interface NoteLine {
  moves: NoteMove[];
  truncated: boolean;
}

export interface PositionNotes {
  comments: string[];
  shapes: DrawShape[];
  lines: NoteLine[];
  source: NoteSource;
  orientation: Color;
}

export interface SetupPiece {
  role: Role;
  from: string;
  /** Final square in the notes, or undefined when the piece is traded off. */
  to?: string;
}

export interface SetupNotes {
  startFen: string;
  endFen: string;
  color: Color;
  pieces: SetupPiece[];
  moves: NoteMove[];
  source: NoteSource;
}

interface Candidate {
  item: DailyItem;
  group: string;
  source: NoteSource;
}

export interface NotesLibrary {
  index: Map<string, NoteNode[]>;
  moves: Candidate[];
  setups: Candidate[];
  chapterCount: number;
}

/** Same pieces and side to move, whatever the move order or move counters. */
export function positionKey(fen: string) {
  return fen.split(' ').slice(0, 2).join(' ');
}

export function plyOf(fen: string) {
  const setup = parseFen(fen).unwrap();
  return (setup.fullmoves - 1) * 2 + (setup.turn === 'black' ? 1 : 0);
}

/** "7 Nf3" for White and "7… g6" for Black, given the position before the move. */
export function numberedMove(fenBefore: string, san: string) {
  const setup = parseFen(fenBefore).unwrap();
  return `${setup.fullmoves}${setup.turn === 'white' ? '' : '…'} ${san}`;
}

function mainLine(node: MoveTreeNode, limit: number) {
  const line: MoveTreeNode[] = [];
  for (let next: MoveTreeNode | undefined = node.children[0]; next && line.length < limit; next = next.children[0]) line.push(next);
  return line;
}

function toNoteMove(node: MoveTreeNode): NoteMove {
  return {
    san: `${node.move!.san}${node.symbols?.filter((symbol) => !symbol.startsWith('$')).join('') || ''}`,
    uci: node.move!.uci,
    fen: node.fen,
    comment: splitComment(node.comment).text,
  };
}

function linesFrom(node: MoveTreeNode): NoteLine[] {
  return node.children.map((child) => {
    const nodes = [child, ...mainLine(child, LINE_LENGTH)];
    return { moves: nodes.slice(0, LINE_LENGTH).map(toNoteMove), truncated: nodes.length > LINE_LENGTH };
  });
}

function sharedMoves(left: string[], right: string[]) {
  let count = 0;
  while (count < left.length && left[count] === right[count]) count += 1;
  return count;
}

export function notesAt(library: NotesLibrary, key: string, preferred?: NoteSource): PositionNotes | null {
  const found = library.index.get(key);
  if (!found?.length) return null;
  const nodes = [...found].sort((left, right) => right.node.children.length - left.node.children.length);
  const main = nodes.find(({ source }) => source.chapterId === preferred?.chapterId && source.path.join() === preferred.path.join()) || nodes[0];
  const ordered = [main, ...nodes.filter((item) => item !== main)];
  const lines: NoteLine[] = [];
  for (const line of ordered.flatMap(({ node }) => linesFrom(node))) {
    const moves = line.moves.map((move) => move.uci);
    const same = lines.findIndex((other) => {
      const otherMoves = other.moves.map((move) => move.uci);
      return sharedMoves(moves, otherMoves) === Math.min(moves.length, otherMoves.length);
    });
    if (same < 0) lines.push(line);
    else if (line.moves.length > lines[same].moves.length) lines[same] = line;
  }
  const written = ordered.map(({ node }) => splitComment(node.comment));
  return {
    comments: [...new Set(written.map(({ text }) => text).filter(Boolean))],
    shapes: written.find(({ shapes }) => shapes.length)?.shapes || [],
    lines,
    source: main.source,
    orientation: main.orientation,
  };
}

/** Puts the saved line that follows the entered moves furthest at the front. */
export function closestLineFirst(lines: NoteLine[], entered: string[]) {
  const score = (line: NoteLine) => sharedMoves(line.moves.map((move) => move.uci), entered);
  return [...lines].sort((left, right) => score(right) - score(left));
}

export function setupFrom(noteNode: NoteNode): SetupNotes | null {
  const { node, orientation: color, source } = noteNode;
  const startPly = plyOf(node.fen);
  if (startPly < SETUP_FIRST_PLY || startPly > SETUP_LAST_PLY) return null;
  const line = mainLine(node, SETUP_END_PLY - startPly);
  if (line.length < SETUP_MIN_PLIES) return null;
  const setup = parseFen(node.fen).unwrap();
  const squares = new Map<number, string>();
  for (const square of setup.board[color]) {
    if (setup.board.getRole(square) !== 'pawn') squares.set(square, makeSquare(square));
  }
  const roles = new Map([...squares].map(([square, id]) => [id, setup.board.getRole(square)!]));
  let turn = setup.turn;
  for (const step of line) {
    const move = parseUci(step.move!.uci);
    if (!move || !('from' in move)) return null;
    const id = squares.get(move.from);
    if (turn === color) {
      const rook = squares.get(move.to);
      if (id && rook) {
        const side = move.to < move.from ? 'a' : 'h';
        squares.delete(move.from);
        squares.delete(move.to);
        squares.set(kingCastlesTo(color, side), id);
        squares.set(rookCastlesTo(color, side), rook);
      } else if (id) {
        squares.delete(move.from);
        squares.set(move.to, id);
      }
    } else {
      squares.delete(move.to);
    }
    turn = turn === 'white' ? 'black' : 'white';
  }
  const finals = new Map([...squares].map(([square, id]) => [id, makeSquare(square)]));
  const pieces = [...roles].map(([from, role]) => ({ role, from, to: finals.get(from) as string | undefined }));
  const moved = pieces.filter((piece) => piece.to && piece.to !== piece.from).length;
  const traded = pieces.filter((piece) => !piece.to).length;
  if (moved < 3 || traded > 1) return null;
  return { startFen: node.fen, endFen: line[line.length - 1].fen, color, pieces, moves: line.map(toNoteMove), source };
}

export function setupAt(library: Pick<NotesLibrary, 'index'>, key: string) {
  for (const node of library.index.get(key) || []) {
    const setup = setupFrom(node);
    if (setup) return setup;
  }
  return null;
}

function isWorthShowing(node: MoveTreeNode) {
  if (!node.children.length || mainLine(node, 3).length < 3) return false;
  if (node.children.length > 1) return true;
  return [node, ...mainLine(node, 4)].some((item) => {
    const { text, shapes } = splitComment(item.comment);
    return !!text || shapes.length > 0;
  });
}

/** Chapters that are only a starting position can also borrow notes from a wider library. */
export function buildLibrary(studies: StudyRecord[], borrowFrom?: NotesLibrary): NotesLibrary {
  const index: NotesLibrary['index'] = new Map();
  const interesting: { node: NoteNode; previousFen: string }[] = [];
  // One per final setup, from the latest start, so neighbouring moves of a line don't repeat it.
  const setupStarts = new Map<string, { node: NoteNode; previousFen: string; color: Color }>();
  const starts: { fen: string; title: string; orientation: Color }[] = [];
  let chapterCount = 0;

  for (const study of studies) {
    for (const chapter of study.chapters) {
      if (study.id === undefined) continue;
      let tree: MoveTree;
      try {
        tree = parseMoveTree(chapter.pgn);
      } catch {
        continue;
      }
      chapterCount += 1;
      const orientation: Color = tree.headers.Orientation === 'black' ? 'black' : 'white';
      const chapterTitle = tree.headers.ChapterName || chapter.title || chapter.event || 'Chapter';
      if (!tree.root.children.length) {
        if (tree.headers.FEN) starts.push({ fen: tree.root.fen, title: chapterTitle, orientation });
        continue;
      }
      const visit = (node: MoveTreeNode, path: string[], previousFen: string) => {
        const noteNode: NoteNode = { node, orientation, source: { studyId: study.id!, chapterId: chapter.id, chapterTitle, path } };
        const key = positionKey(node.fen);
        const known = index.get(key);
        if (known) known.push(noteNode);
        else index.set(key, [noteNode]);
        if (node.move && plyOf(node.fen) >= FIRST_PLY && isWorthShowing(node)) interesting.push({ node: noteNode, previousFen });
        const setup = node.move && setupFrom(noteNode);
        if (setup) setupStarts.set(`${setup.color} ${positionKey(setup.endFen)}`, { node: noteNode, previousFen, color: setup.color });
        node.children.forEach((child) => visit(child, [...path, child.move!.uci], node.fen));
      };
      visit(tree.root, [], tree.root.fen);
    }
  }

  const moves: Candidate[] = [];
  const setups: Candidate[] = [];
  const used = { moves: new Set<string>(), setup: new Set<string>() };
  const add = (kind: DailyItem['kind'], noteNode: NoteNode, title: string, detail: string, group: string, orientation: Color, fen: string) => {
    const key = positionKey(fen);
    if (used[kind].has(key)) return;
    used[kind].add(key);
    (kind === 'moves' ? moves : setups).push({
      group,
      source: noteNode.source,
      item: { kind, positionKey: key, title, detail, fen, orientation, done: false },
    });
  };

  // Chapters that are only a starting position borrow the notes saved for it elsewhere.
  for (const { fen, title, orientation } of starts) {
    const key = positionKey(fen);
    const matches = (index.get(key) || borrowFrom?.index.get(key))?.filter(({ node }) => node.children.length) || [];
    if (!matches.length) continue;
    add('moves', matches[0], title, 'Starting position', 'positions', orientation, fen);
  }
  for (const { node, previousFen } of interesting) {
    const { chapterId, chapterTitle } = node.source;
    const detail = `After ${numberedMove(previousFen, node.node.move!.san)}`;
    add('moves', node, chapterTitle, detail, chapterId, node.orientation, node.node.fen);
  }
  for (const { node, previousFen, color } of setupStarts.values()) {
    const { chapterId, chapterTitle } = node.source;
    if (setupAt({ index }, positionKey(node.node.fen))?.color !== color) continue;
    add('setup', node, chapterTitle, `After ${numberedMove(previousFen, node.node.move!.san)}`, chapterId, color, node.node.fen);
  }
  return { index, moves, setups, chapterCount };
}

export function seenKey(item: Pick<DailyItem, 'kind' | 'positionKey'>) {
  return `${item.kind}:${item.positionKey}`;
}

/** Two positions a few moves apart in one line would feel like the same exercise. */
function overlaps(left: Candidate, right: Candidate) {
  if (left.item.positionKey === right.item.positionKey) return true;
  if (left.source.chapterId !== right.source.chapterId) return false;
  const [short, long] = [left.source.path, right.source.path].sort((a, b) => a.length - b.length);
  return long.length - short.length < 8 && sharedMoves(short, long) >= short.length - 2;
}

export function isOffered(library: NotesLibrary, item: DailyItem) {
  return (item.kind === 'setup' ? library.setups : library.moves).some((candidate) => candidate.item.positionKey === item.positionKey);
}

/** Fills the day up around the items to keep. */
export function pickDailyItems(library: NotesLibrary, seen: Record<string, number>, keep: DailyItem[] = [], random = Math.random): DailyItem[] {
  const room = DAILY_COUNT - keep.length;
  if (room <= 0) return keep;
  const kept = new Set(keep.map(seenKey));
  const rank = (candidates: Candidate[]) => candidates
    .filter(({ item }) => !kept.has(seenKey(item)))
    .map((candidate) => ({ candidate, seenAt: seen[seenKey(candidate.item)] || 0, order: random() }))
    .sort((left, right) => left.seenAt - right.seenAt || left.order - right.order)
    .map(({ candidate }) => candidate);
  const picked: Candidate[] = [];
  const setup = keep.some((item) => item.kind === 'setup') ? undefined : rank(library.setups)[0];
  if (setup) picked.push(setup);

  const groups = new Map<string, Candidate[]>();
  for (const candidate of rank(library.moves)) groups.set(candidate.group, [...(groups.get(candidate.group) || []), candidate]);
  const queues = [...groups.values()];
  // One from each chapter in turn, then relax the overlap rule if a small library runs out.
  for (const allowOverlap of [false, true]) {
    let added = true;
    while (picked.length < room && added) {
      added = false;
      for (const queue of queues) {
        if (picked.length >= room) break;
        const next = queue.findIndex((candidate) => !picked.includes(candidate)
          && (allowOverlap || !picked.some((other) => overlaps(other, candidate))));
        if (next < 0) continue;
        picked.push(...queue.splice(next, 1));
        added = true;
      }
    }
  }
  const items = picked.map(({ item }) => ({ ...item }));
  // Open with the main exercise and keep the piece setup second.
  if (setup && items.length > 1) items.splice(1, 0, items.shift()!);
  return [...keep, ...items];
}

export function todayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export async function loadDailyState(): Promise<DailyState> {
  return await db.dailyState.get('daily') || { id: 'daily', date: '', items: [], seen: {} };
}

/** The chosen study, or the only one it could be. With several and no choice made, the person is asked. */
export function repertoireStudy(studies: StudyRecord[], state: DailyState | null) {
  const chosen = studies.find((study) => study.id === state?.repertoireId);
  if (chosen) return chosen;
  const candidates = studies.filter((study) => !state?.excludedStudyIds?.includes(study.id!));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export interface GameCheck {
  fen: string;
  positionKey: string;
  startFen: string;
  /** The game's moves up to that position. */
  leadUp: NoteMove[];
  /** The move played from that position, or undefined when the game ends inside the notes. */
  playedMove?: NoteMove;
  /** Whether you or your opponent made the move that left the notes. */
  leftBy: 'you' | 'opponent';
  notesContinue: boolean;
  side: Color;
}

/** Recognises your side when a player's name matches the Lichess account your studies were exported from. */
export function detectSide(input: string, studies: StudyRecord[]): Color | null {
  const headers = splitPgnGames(input)[0]?.headers;
  if (!headers) return null;
  const names = new Set(studies.flatMap((study) => study.chapters)
    .map((chapter) => chapter.headers.Annotator?.match(/lichess\.org\/@\/([\w-]+)/i)?.[1].toLowerCase())
    .filter(Boolean));
  if (headers.White && names.has(headers.White.toLowerCase())) return 'white';
  if (headers.Black && names.has(headers.Black.toLowerCase())) return 'black';
  return null;
}

/** Finds the last position of a game that is also in the notes. */
export function findWhereGameLeft(library: NotesLibrary, input: string, side: Color): GameCheck {
  const [game] = splitPgnGames(input);
  if (!game) throw new Error('Paste a game first.');
  const tree = parseMoveTree(game.pgn);
  const nodes = [tree.root, ...mainLine(tree.root, Infinity)];
  if (nodes.length < 2) throw new Error('No moves found in that game.');
  let last = -1;
  nodes.forEach((node, index) => {
    if (library.index.has(positionKey(node.fen))) last = index;
  });
  if (last < 1) throw new Error('This game doesn’t match any line in your notes.');
  const matches = library.index.get(positionKey(nodes[last].fen))!;
  return {
    fen: nodes[last].fen,
    positionKey: positionKey(nodes[last].fen),
    startFen: tree.root.fen,
    leadUp: nodes.slice(1, last + 1).map(toNoteMove),
    playedMove: nodes[last + 1] && toNoteMove(nodes[last + 1]),
    leftBy: parseFen(nodes[last].fen).unwrap().turn === side ? 'you' : 'opponent',
    notesContinue: matches.some(({ node }) => node.children.length > 0),
    side,
  };
}

export async function addLineToNotes(source: NoteSource, moves: string[]) {
  await db.transaction('rw', db.studies, async () => {
    const study = await db.studies.get(source.studyId);
    const chapter = study?.chapters.find((item) => item.id === source.chapterId);
    if (!study || !chapter) throw new Error('That chapter is no longer in your library.');
    const tree = parseMoveTree(chapter.pgn);
    let node = tree.root;
    for (const uci of source.path) {
      const next = node.children.find((child) => child.move?.uci === uci);
      if (!next) throw new Error('That line has changed in your library.');
      node = next;
    }
    for (const uci of moves) node = addMove(tree, node, uci);
    const pgn = exportMoveTree(tree);
    const chapters = study.chapters.map((item) => item.id === chapter.id ? { ...item, pgn } : item);
    await db.studies.update(source.studyId, { chapters, updatedAt: Date.now() });
  });
}

export function movePiece(boardFen: string, from: string, to: string) {
  const board: Board = parseBoardFen(boardFen).unwrap();
  const piece = board.take(parseSquare(from)!);
  if (piece) board.set(parseSquare(to)!, piece);
  return makeBoardFen(board);
}

/** Every empty square is allowed: this is about where pieces belong, not the route there. */
export function setupDestinations(boardFen: string, color: Color) {
  const board = parseBoardFen(boardFen).unwrap();
  const empty = Array.from({ length: 64 }, (_, square) => square).filter((square) => !board.occupied.has(square));
  return new Map([...board[color]].map((square) => [square, empty]));
}
