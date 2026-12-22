import Dexie, { type EntityTable } from 'dexie';
import type { DefaultSchedulerCard, DefaultSchedulerRevlog } from 'ts-fsrs';

export interface StoredGame {
  id?: number;
  pgn: string;
  headers: Record<string, string>;
  white: string;
  black: string;
  result: string;
  event: string;
  date: string;
  importedAt: number;
}

export interface StudyChapter extends Omit<StoredGame, 'id'> {
  id: string;
  title?: string;
}

export interface StudyRecord {
  id?: number;
  title: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  chapters: StudyChapter[];
}

export interface SparringPosition {
  id?: number;
  title: string;
  fen: string;
  pgn: string;
  importedAt: number;
}

export interface PgnDatabase {
  id?: number;
  name: string;
  importedAt: number;
  gameCount: number;
}

export interface PgnDatabaseGame {
  id?: number;
  databaseId: number;
  headers: Record<string, string>;
  white: string;
  black: string;
  result: string;
  event: string;
  date: string;
  opening: string;
  eco: string;
  importedAt: number;
}

export interface PgnDatabaseGameContent {
  id: number;
  pgn: string;
}

export interface PuzzleRecord {
  id: string;
  fen: string;
  moves: string[];
  rating: number;
  ratingDeviation: number;
  popularity: number;
  nbPlays: number;
  themes: string[];
  gameUrl: string;
  openingTags: string[];
  dailyDate?: number;
}

export interface PuzzleCatalogMetadata {
  id: 'puzzles';
  version: number;
  puzzleCount: number;
}

export interface PuzzleAttempt {
  id?: number;
  puzzleId: string;
  result: 'solved' | 'abandoned';
  timeMs: number;
  mistakes: number;
  date: string;
  /** 'missed' is a second go at a missed puzzle, from Today. */
  mode: 'solve' | 'woodpecker' | 'missed';
  setId?: number;
  cycle?: number;
}

export interface PuzzleReviewHistoryEntry {
  id: string;
  reviewedAt: Date;
  grade: 1 | 2 | 3 | 4;
  timeMs: number;
  mistakes: number;
  wasNew: boolean;
  previousCard: DefaultSchedulerCard;
  revlog: DefaultSchedulerRevlog;
}

export interface PuzzleReviewCard {
  puzzleId: string;
  card: DefaultSchedulerCard;
  dueAt: Date;
  history: PuzzleReviewHistoryEntry[];
}

export interface PuzzleStudySettings {
  id: 'puzzle-study';
  dailyNewLimit: number;
  newCountDate: string;
  newCount: number;
  /** From when a highest rating was typed in. Only read to choose where the slider starts. */
  puzzleRatingMaximum?: number;
  /** The rating chosen on the slider. Puzzles come from a little below it to a little above. */
  puzzleRating?: number;
}

export interface WoodpeckerCycle {
  number: number;
  durationMs: number;
  mistakesByPuzzle: Record<string, number>;
  completedAt: string;
}

export interface WoodpeckerSet {
  id?: number;
  name: string;
  puzzleIds: string[];
  currentIndex: number;
  cycle: number;
  cycleStartedAt?: number;
  cycleElapsedMs?: number;
  cycleMistakes: Record<string, number>;
  cycles: WoodpeckerCycle[];
  createdAt: number;
}

export interface DailyItem {
  kind: 'moves' | 'setup';
  positionKey: string;
  title: string;
  detail: string;
  fen: string;
  orientation: 'white' | 'black';
  done: boolean;
  takeaway?: string;
}

export interface DailyState {
  id: 'daily';
  date: string;
  items: DailyItem[];
  /** When each exercise was last finished, so sessions favour positions not seen for longest. */
  seen: Record<string, number>;
  /** The one study that Today works from. */
  repertoireId?: number;
  /** From when several studies could be used at once. Only read to carry an earlier choice over. */
  excludedStudyIds?: number[];
  /** The chapters of that study to take openings from. Left out until chosen, which means the White and Black ones. */
  chapterKeys?: string[];
}

export interface DailySpar {
  date: string;
  studyId: number;
  positionKey: string;
  title: string;
  fen: string;
  color: 'white' | 'black';
  done: boolean;
}

export interface DailyPuzzle {
  puzzleId: string;
  source: 'missed' | 'woodpecker' | 'new';
  /** The Woodpecker set it is next in. */
  setId?: number;
  missedAt?: string;
  done: boolean;
}

/** The sparring and puzzles on Today. The openings have their own record, DailyState. */
export interface DailyRoutine {
  id: 'routine';
  /** The study that the daily sparring position comes from. */
  sparStudyId?: number;
  spar?: DailySpar;
  /** When each position was last played, so the study is worked through in turn. */
  sparPlayed: Record<string, number>;
  /** How the last daily game was set up. No minutes means no clock. */
  sparSettings?: SparSettings;
  puzzleCount: number;
  puzzleDate: string;
  puzzles: DailyPuzzle[];
}

export interface SparSettings {
  elo: number;
  minutes: number;
  increment: number;
}

/** When one of your own opening moves should come back. Kept by position, so it survives importing the study again. */
export interface MoveCard {
  positionKey: string;
  /** The move it was learnt with. If the notes change to another move, the card starts again. */
  answer: string;
  card: DefaultSchedulerCard;
  dueAt: Date;
}

export interface PracticeSession {
  chapterKey: string;
  total: number;
  /** Positions still to answer, in order. A missed one goes to the back. */
  queue: string[];
  missed: string[];
}

export interface PracticeState {
  id: 'practice';
  date: string;
  doneToday: number;
  session: PracticeSession | null;
}

class PocketBoardDatabase extends Dexie {
  games!: EntityTable<StoredGame, 'id'>;
  puzzles!: EntityTable<PuzzleRecord, 'id'>;
  attempts!: EntityTable<PuzzleAttempt, 'id'>;
  woodpeckerSets!: EntityTable<WoodpeckerSet, 'id'>;
  reviewCards!: EntityTable<PuzzleReviewCard, 'puzzleId'>;
  studySettings!: EntityTable<PuzzleStudySettings, 'id'>;
  puzzleCatalogMetadata!: EntityTable<PuzzleCatalogMetadata, 'id'>;
  studies!: EntityTable<StudyRecord, 'id'>;
  sparringPositions!: EntityTable<SparringPosition, 'id'>;
  pgnDatabases!: EntityTable<PgnDatabase, 'id'>;
  pgnDatabaseGames!: EntityTable<PgnDatabaseGame, 'id'>;
  pgnDatabaseGameContent!: EntityTable<PgnDatabaseGameContent, 'id'>;
  dailyState!: EntityTable<DailyState, 'id'>;
  dailyRoutine!: EntityTable<DailyRoutine, 'id'>;
  moveCards!: EntityTable<MoveCard, 'positionKey'>;
  practiceState!: EntityTable<PracticeState, 'id'>;

  constructor() {
    super('pocket-board');
    this.version(1).stores({
      games: '++id, white, black, event, date, importedAt',
    });
    this.version(2).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
    });
    this.version(3).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
      reviewCards: '&puzzleId, dueAt',
      studySettings: '&id',
    });
    this.version(4).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes, *openingTags',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
      reviewCards: '&puzzleId, dueAt',
      studySettings: '&id',
      puzzleCatalogMetadata: '&id',
    });
    this.version(5).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes, *openingTags',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
      reviewCards: '&puzzleId, dueAt',
      studySettings: '&id',
      puzzleCatalogMetadata: '&id',
      studies: '++id, title, createdAt, updatedAt, *tags',
    });
    this.version(6).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes, *openingTags',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
      reviewCards: '&puzzleId, dueAt',
      studySettings: '&id',
      puzzleCatalogMetadata: '&id',
      studies: '++id, title, createdAt, updatedAt, *tags',
      pgnDatabases: '++id, name, importedAt',
      pgnDatabaseGames: '++id, databaseId, white, black, result, event, date, opening, eco',
      pgnDatabaseGameContent: '&id',
    });
    this.version(7).stores({
      games: '++id, white, black, event, date, importedAt',
      puzzles: '&id, rating, *themes, *openingTags',
      attempts: '++id, puzzleId, date, mode, setId, cycle',
      woodpeckerSets: '++id, name, createdAt',
      reviewCards: '&puzzleId, dueAt',
      studySettings: '&id',
      puzzleCatalogMetadata: '&id',
      studies: '++id, title, createdAt, updatedAt, *tags',
      sparringPositions: '++id, importedAt, title',
      pgnDatabases: '++id, name, importedAt',
      pgnDatabaseGames: '++id, databaseId, white, black, result, event, date, opening, eco',
      pgnDatabaseGameContent: '&id',
    });
    this.version(8).stores({
      dailyState: '&id',
    });
    this.version(9).stores({
      moveCards: '&positionKey',
      practiceState: '&id',
    });
    this.version(10).stores({
      dailyRoutine: '&id',
    });
  }
}

export const db = new PocketBoardDatabase();

export function toStoredGame(pgn: string, headers: Record<string, string>): StoredGame {
  return {
    pgn,
    headers,
    white: headers.White || 'Unknown',
    black: headers.Black || 'Unknown',
    result: headers.Result || '*',
    event: headers.Event || 'Unlabelled game',
    date: headers.Date || '',
    importedAt: Date.now(),
  };
}

export async function restoreGames(
  games: StoredGame[],
  reviewCards?: PuzzleReviewCard[],
  studySettings?: PuzzleStudySettings[],
) {
  await db.transaction('rw', db.games, db.reviewCards, db.studySettings, async () => {
    await db.games.clear();
    await db.games.bulkAdd(games.map(({ id: _id, ...game }) => game));
    if (reviewCards) {
      await db.reviewCards.clear();
      if (reviewCards.length) await db.reviewCards.bulkPut(reviewCards);
    }
    if (studySettings) {
      await db.studySettings.clear();
      if (studySettings.length) await db.studySettings.bulkPut(studySettings);
    }
  });
}