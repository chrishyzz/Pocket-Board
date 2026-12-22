import { db, type DailyPuzzle, type DailyRoutine, type WoodpeckerSet } from '../db';
import { ensurePuzzleCatalog } from '../puzzleData';
import { todayKey } from './daily';
import { loadRoutine } from './dailyRoutine';
import { loadMissedAttempts } from './missedPuzzles';
import { DEFAULT_PUZZLE_RATING, PUZZLE_RATING_SPREAD } from './puzzleCategories';
import { autoGradePuzzle, getPuzzleStudySettings, recordPuzzleReview, reserveNewPuzzle } from './puzzleReviews';
import { advanceSet } from './woodpecker';

interface PuzzleResult {
  timeMs: number;
  mistakes: number;
}

/** The set worked on last, or the newest one if none has been started. */
async function currentSet(): Promise<WoodpeckerSet | undefined> {
  const lastAttempt = await db.attempts.where('mode').equals('woodpecker').last();
  return (lastAttempt?.setId !== undefined && await db.woodpeckerSets.get(lastAttempt.setId))
    || await db.woodpeckerSets.orderBy('createdAt').last();
}

function comingUp(set: WoodpeckerSet | undefined): DailyPuzzle[] {
  return set ? set.puzzleIds.slice(set.currentIndex).map((puzzleId) => ({ puzzleId, source: 'woodpecker', setId: set.id, done: false })) : [];
}

/** Puzzles never tried, at the rating chosen on the Puzzles tab. */
async function pickNew(count: number, taken: Set<string>): Promise<DailyPuzzle[]> {
  const rating = (await getPuzzleStudySettings()).puzzleRating ?? DEFAULT_PUZZLE_RATING;
  const [matching, tried, reviewed, sets] = await Promise.all([
    db.puzzles.where('rating').between(rating - PUZZLE_RATING_SPREAD, rating + PUZZLE_RATING_SPREAD, true, true).primaryKeys(),
    db.attempts.orderBy('puzzleId').uniqueKeys(),
    db.reviewCards.toCollection().primaryKeys(),
    db.woodpeckerSets.toArray(),
  ]);
  const known = new Set<unknown>([...taken, ...tried, ...reviewed, ...sets.flatMap((set) => set.puzzleIds)]);
  const unseen = matching.filter((id) => !known.has(id));
  const picked: DailyPuzzle[] = [];
  while (picked.length < count && unseen.length) {
    const [puzzleId] = unseen.splice(Math.floor(Math.random() * unseen.length), 1);
    picked.push({ puzzleId, source: 'new', done: false });
  }
  return picked;
}

/** An even share of missed, Woodpecker and new puzzles. When one kind runs out, the others fill the gap. */
async function pickPuzzles(count: number, keep: DailyPuzzle[]): Promise<DailyPuzzle[]> {
  const taken = new Set(keep.map(({ puzzleId }) => puzzleId));
  // A set is solved strictly in order, so it stops at a puzzle already on today's list, and wins if one was also missed.
  const upcoming = comingUp(await currentSet()).slice(0, count);
  const repeat = upcoming.findIndex(({ puzzleId }) => taken.has(puzzleId));
  const woodpecker = repeat < 0 ? upcoming : upcoming.slice(0, repeat);
  const inSet = new Set(upcoming.map(({ puzzleId }) => puzzleId));
  const missed: DailyPuzzle[] = (await loadMissedAttempts())
    .filter(({ puzzleId }) => !taken.has(puzzleId) && !inSet.has(puzzleId))
    .map(({ puzzleId, date }) => ({ puzzleId, source: 'missed', missedAt: date, done: false }));
  const fresh = await pickNew(count, taken);
  const pools = [woodpecker, missed, fresh];
  const picked: DailyPuzzle[] = [];
  let added = true;
  while (keep.length + picked.length < count && added) {
    added = false;
    for (const pool of pools) {
      if (keep.length + picked.length >= count) break;
      const next = pool.shift();
      if (!next) continue;
      picked.push(next);
      added = true;
    }
  }
  const order = ['missed', 'woodpecker', 'new'];
  picked.sort((left, right) => order.indexOf(left.source) - order.indexOf(right.source));
  return [...keep, ...picked];
}

/** Sets may have moved on, or gone, since today's puzzles were picked. */
async function isCurrent(puzzles: DailyPuzzle[]) {
  const waiting = puzzles.filter((item) => !item.done && item.source === 'woodpecker');
  if (!waiting.length) return true;
  const set = waiting[0].setId === undefined ? undefined : await db.woodpeckerSets.get(waiting[0].setId);
  return waiting.every(({ puzzleId }, index) => set?.puzzleIds[set.currentIndex + index] === puzzleId);
}

async function updatePuzzles(change: (routine: DailyRoutine) => Promise<DailyRoutine>) {
  await ensurePuzzleCatalog();
  return db.transaction('rw', [db.dailyRoutine, db.puzzles, db.attempts, db.reviewCards, db.woodpeckerSets, db.studySettings], async () => {
    const routine = await loadRoutine();
    const updated = await change(routine);
    if (updated !== routine) await db.dailyRoutine.put(updated);
    return updated;
  });
}

export function preparePuzzles(): Promise<DailyRoutine> {
  return updatePuzzles(async (routine) => {
    const today = todayKey();
    const sameDay = routine.puzzleDate === today;
    if (sameDay && routine.puzzles.length && await isCurrent(routine.puzzles)) return routine;
    const keep = sameDay ? routine.puzzles.filter((item) => item.done) : [];
    return { ...routine, puzzleDate: today, puzzles: await pickPuzzles(routine.puzzleCount, keep) };
  });
}

export function choosePuzzleCount(puzzleCount: number) {
  return updatePuzzles(async (routine) => {
    const done = routine.puzzles.filter((item) => item.done);
    return { ...routine, puzzleCount, puzzleDate: todayKey(), puzzles: await pickPuzzles(puzzleCount, done) };
  });
}

export function pickMorePuzzles() {
  return updatePuzzles(async (routine) => ({ ...routine, puzzleDate: todayKey(), puzzles: await pickPuzzles(routine.puzzleCount, []) }));
}

async function recordWoodpecker(item: DailyPuzzle, result: PuzzleResult) {
  return db.transaction('rw', db.woodpeckerSets, db.attempts, async () => {
    const set = item.setId === undefined ? undefined : await db.woodpeckerSets.get(item.setId);
    await db.attempts.add({ puzzleId: item.puzzleId, result: 'solved', ...result, date: new Date().toISOString(), mode: 'woodpecker', setId: item.setId, cycle: set?.cycle });
    if (!set || set.puzzleIds[set.currentIndex] !== item.puzzleId) return '';
    const advanced = advanceSet({
      ...set,
      cycleStartedAt: undefined,
      cycleElapsedMs: (set.cycleElapsedMs || 0) + result.timeMs,
      cycleMistakes: result.mistakes ? { ...set.cycleMistakes, [item.puzzleId]: result.mistakes } : set.cycleMistakes,
    }, item.puzzleId, result.mistakes);
    await db.woodpeckerSets.put(advanced);
    return advanced.cycle > set.cycle ? `That finishes round ${set.cycle} of “${set.name}”.` : '';
  });
}

/** Saves a finished puzzle where its kind is kept, and returns a line to show about it. */
export async function recordDailyPuzzle(item: DailyPuzzle, solved: boolean, result: PuzzleResult): Promise<string> {
  let note = '';
  if (item.source === 'woodpecker') {
    note = await recordWoodpecker(item, result);
  } else {
    const isNew = item.source === 'new';
    await db.attempts.add({ puzzleId: item.puzzleId, result: solved ? 'solved' : 'abandoned', ...result, date: new Date().toISOString(), mode: isNew ? 'solve' : 'missed' });
    // Puzzles from Solve already have a review date. Counting this go stops the same puzzle coming up again there straight after.
    if (isNew || await db.reviewCards.get(item.puzzleId)) {
      await recordPuzzleReview({ puzzleId: item.puzzleId, grade: autoGradePuzzle(solved, result.timeMs, result.mistakes), ...result, wasNew: isNew });
    }
    if (isNew) await reserveNewPuzzle();
  }
  await db.transaction('rw', db.dailyRoutine, async () => {
    const routine = await loadRoutine();
    await db.dailyRoutine.put({ ...routine, puzzles: routine.puzzles.map((other) => other.puzzleId === item.puzzleId ? { ...other, done: true } : other) });
  });
  if (!solved || result.mistakes) return [note, 'This one will come back another day.'].filter(Boolean).join(' ');
  return note || (item.source === 'missed' ? 'This one won’t come back as missed unless you miss it again.' : '');
}
