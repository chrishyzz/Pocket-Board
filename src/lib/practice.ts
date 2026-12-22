import { DefaultScheduler, Rating } from 'ts-fsrs';
import type { Color } from 'chessops/types';
import { parseFen } from 'chessops/fen';
import { db, type MoveCard, type PracticeState, type StudyChapter, type StudyRecord } from '../db';
import { splitComment } from './comments';
import { positionKey, todayKey } from './daily';
import { parseMoveTree, type MoveTree, type MoveTreeNode } from './moveTree';

export const PRACTICE_COUNT = 10;

export interface PracticeAnswer {
  san: string;
  uci: string;
  fen: string;
  comment: string;
}

/** A position in a chapter where it is your move. */
export interface PracticePosition {
  key: string;
  fen: string;
  previousFen: string;
  previousUci?: string;
  /** The moves that led here. */
  line: string[];
  comment: string;
  answers: PracticeAnswer[];
}

export interface PracticeChapter {
  key: string;
  title: string;
  studyTitle: string;
  color: Color;
  /** The White and Black repertoire chapters, offered ahead of the rest of the study. */
  isMain: boolean;
  /** In the order they are first taught. */
  positions: Map<string, PracticePosition>;
}

const schedulerPromise = DefaultScheduler({ enableFuzz: false });
const mistakeSymbols = new Set(['?', '??', '?!']);

/** Lichess gives each chapter a lasting address, so a newer export is recognised as the same chapter. */
export function chapterKey(study: Pick<StudyRecord, 'title'>, chapter: Pick<StudyChapter, 'title' | 'headers'>) {
  return chapter.headers.ChapterURL || `${study.title}/${chapter.title || ''}`;
}

/** The chapters that hold the repertoire itself, by how they are named. */
export function isMainChapter(title: string) {
  return /^(white|black)\b/i.test(title.trim());
}

export function chapterTitle(chapter: Pick<StudyChapter, 'title' | 'event'>) {
  return chapter.title || chapter.event || 'Chapter';
}

function readChapter(tree: MoveTree, color: Color) {
  const found: { position: PracticePosition; detours: number; leftAt: number }[] = [];
  const byKey = new Map<string, PracticePosition>();
  const visit = (node: MoveTreeNode, previousFen: string, line: string[], detours: number, leftAt: number) => {
    const yourMove = parseFen(node.fen).unwrap().turn === color;
    // A move marked as a mistake is there as a warning, not as something to learn.
    const children = yourMove ? node.children.filter((child) => !child.symbols?.some((symbol) => mistakeSymbols.has(symbol))) : node.children;
    if (yourMove && children.length) {
      const key = positionKey(node.fen);
      let position = byKey.get(key);
      if (!position) {
        position = { key, fen: node.fen, previousFen, previousUci: node.move?.uci, line, comment: '', answers: [] };
        byKey.set(key, position);
        found.push({ position, detours, leftAt });
      }
      position.comment ||= splitComment(node.comment).text;
      for (const child of children) {
        const comment = splitComment(child.comment).text;
        const known = position.answers.find((answer) => answer.uci === child.move!.uci);
        if (known) known.comment ||= comment;
        else position.answers.push({ san: child.move!.san, uci: child.move!.uci, fen: child.fen, comment });
      }
    }
    children.forEach((child, index) => visit(child, node.fen, [...line, child.move!.san], detours + (index ? 1 : 0), index ? line.length : leftAt));
  };
  visit(tree.root, tree.root.fen, [], 0, 0);
  // The main line first, then the lines that leave it, earliest branch first: other openings before rare sidelines.
  found.sort((left, right) => left.detours - right.detours || left.leftAt - right.leftAt);
  return new Map(found.map(({ position }) => [position.key, position]));
}

export function practiceChapters(studies: StudyRecord[]): PracticeChapter[] {
  const chapters = new Map<string, PracticeChapter>();
  // If the same study was imported twice, the newest copy counts.
  for (const study of [...studies].sort((left, right) => right.createdAt - left.createdAt)) {
    for (const chapter of study.chapters) {
      const key = chapterKey(study, chapter);
      if (chapters.has(key)) continue;
      try {
        const tree = parseMoveTree(chapter.pgn);
        const color: Color = tree.headers.Orientation === 'black' ? 'black' : 'white';
        const positions = readChapter(tree, color);
        const title = chapterTitle(chapter);
        if (positions.size) chapters.set(key, { key, title, studyTitle: study.title, color, isMain: isMainChapter(title), positions });
      } catch {
        // A chapter that can't be read is reported in Library, where it can be fixed.
      }
    }
  }
  return [...chapters.values()];
}

/** A card only counts while the move it was learnt with is still in the notes. */
export function isLearnt(card: MoveCard | undefined, position: PracticePosition): card is MoveCard {
  return !!card && position.answers.some((answer) => answer.uci === card.answer);
}

/** Moves due for review, longest waiting first, then new ones. Whatever doesn't fit simply waits for another day. */
export function pickPositions(chapter: PracticeChapter, cards: Map<string, MoveCard>, count: number, now = new Date()): string[] {
  const today = todayKey(now);
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const due: MoveCard[] = [];
  const fresh: string[] = [];
  for (const position of chapter.positions.values()) {
    const card = cards.get(position.key);
    if (!isLearnt(card, position)) fresh.push(position.key);
    // A move missed today has already been repeated in its session, so it waits until tomorrow.
    else if (card.dueAt <= endOfDay && !(card.card.lastReviewAt && todayKey(card.card.lastReviewAt) === today)) due.push(card);
  }
  due.sort((left, right) => left.dueAt.getTime() - right.dueAt.getTime());
  return [...due.map((card) => card.positionKey), ...fresh].slice(0, count);
}

export async function loadPractice(): Promise<PracticeState> {
  const today = todayKey();
  const saved = await db.practiceState.get('practice');
  // An unfinished session isn't carried over, so nothing piles up after days away.
  return saved?.date === today ? saved : { id: 'practice', date: today, doneToday: 0, session: null };
}

/** Saves an answer and returns the updated state. Only the first try at a move changes when it comes back. */
export async function recordAnswer(state: PracticeState, position: PracticePosition, uci: string | null, now = new Date()): Promise<PracticeState> {
  const { session } = state;
  if (!session) return state;
  const scheduler = await schedulerPromise;
  const correct = position.answers.some((answer) => answer.uci === uci);
  const firstTry = !session.missed.includes(position.key);
  const queue = session.queue.filter((key) => key !== position.key);
  const next: PracticeState = {
    ...state,
    doneToday: state.doneToday + (correct ? 1 : 0),
    session: {
      ...session,
      queue: correct ? queue : [...queue, position.key],
      missed: correct || !firstTry ? session.missed : [...session.missed, position.key],
    },
  };
  await db.transaction('rw', db.moveCards, db.practiceState, async () => {
    if (firstTry) {
      const saved = await db.moveCards.get(position.key);
      const previous = isLearnt(saved, position) ? saved.card : scheduler.newCard({ now });
      const { card } = scheduler.review({ card: previous, grade: correct ? Rating.Good : Rating.Again, now });
      await db.moveCards.put({ positionKey: position.key, answer: correct ? uci! : position.answers[0].uci, card, dueAt: card.dueAt });
    }
    await db.practiceState.put(next);
  });
  return next;
}

export async function startPractice(state: PracticeState, chapter: PracticeChapter): Promise<PracticeState> {
  const cards = new Map((await db.moveCards.toArray()).map((card) => [card.positionKey, card]));
  // Switching chapter partway through the day only asks for what is left of the ten.
  const count = state.doneToday < PRACTICE_COUNT ? PRACTICE_COUNT - state.doneToday : PRACTICE_COUNT;
  const queue = pickPositions(chapter, cards, count);
  const next: PracticeState = { ...state, session: queue.length ? { chapterKey: chapter.key, total: queue.length, queue, missed: [] } : null };
  await db.practiceState.put(next);
  return next;
}
