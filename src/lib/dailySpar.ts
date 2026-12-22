import type { Color } from 'chessops/types';
import { INITIAL_FEN } from 'chessops/fen';
import { db, type DailyRoutine, type SparSettings, type StudyRecord } from '../db';
import { positionKey, todayKey } from './daily';
import { loadRoutine } from './dailyRoutine';
import { chapterTitle } from './practice';
import { normalizeFen } from './sparring';

export const DEFAULT_SPAR_SETTINGS: SparSettings = { elo: 1500, minutes: 5, increment: 0 };

export interface SparPosition {
  key: string;
  title: string;
  fen: string;
  color: Color;
}

/** One for each chapter that starts from a position of its own. */
export function sparPositions(study: StudyRecord): SparPosition[] {
  const found = new Map<string, SparPosition>();
  for (const chapter of study.chapters) {
    if (!chapter.headers.FEN) continue;
    try {
      const { fen, position } = normalizeFen(chapter.headers.FEN);
      const key = positionKey(fen);
      if (found.has(key) || key === positionKey(INITIAL_FEN) || position.outcome()) continue;
      const { Orientation: orientation } = chapter.headers;
      found.set(key, { key, title: chapterTitle(chapter), fen, color: orientation === 'white' || orientation === 'black' ? orientation : position.turn });
    } catch {
      // A position that can't be read can't be played either.
    }
  }
  return [...found.values()];
}

/** The position after this one in its study, starting over after the last. The preferred study is looked in first. */
export function nextSparPosition(studies: StudyRecord[], startFen: string, preferredStudyId?: number) {
  const key = positionKey(startFen);
  for (const study of [...studies].sort((left, right) => Number(right.id === preferredStudyId) - Number(left.id === preferredStudyId))) {
    // Saved sparring games also start from a position, but they aren't a set to work through.
    const positions = sparPositions({ ...study, chapters: study.chapters.filter(({ headers }) => headers.Event !== 'Sparring') });
    const index = positions.findIndex((position) => position.key === key);
    if (index >= 0 && positions.length > 1) return positions[(index + 1) % positions.length];
  }
  return undefined;
}

/** Today's position. One left unplayed waits, and `another` moves on from one that is done. */
export function prepareSpar(another = false): Promise<DailyRoutine> {
  return db.transaction('rw', db.dailyRoutine, db.studies, async () => {
    const routine = await loadRoutine();
    const study = routine.sparStudyId === undefined ? undefined : await db.studies.get(routine.sparStudyId);
    const positions = study ? sparPositions(study) : [];
    const { spar } = routine;
    const today = todayKey();
    const stillThere = spar?.studyId === study?.id && positions.some(({ key }) => key === spar?.positionKey);
    if (stillThere && !another && (spar?.date === today || !spar?.done)) return routine;
    // Never played comes first, in the study's own order, then the one played longest ago.
    const [next] = [...positions].sort((left, right) => (routine.sparPlayed[left.key] || 0) - (routine.sparPlayed[right.key] || 0));
    if (!next && !spar) return routine;
    const updated: DailyRoutine = {
      ...routine,
      spar: next && { date: today, studyId: study!.id!, positionKey: next.key, title: next.title, fen: next.fen, color: next.color, done: false },
    };
    await db.dailyRoutine.put(updated);
    return updated;
  });
}

export async function chooseSparStudy(studyId: number) {
  await db.transaction('rw', db.dailyRoutine, async () => {
    await db.dailyRoutine.put({ ...await loadRoutine(), sparStudyId: studyId });
  });
  return prepareSpar();
}

export function saveSparSettings(sparSettings: SparSettings) {
  return db.transaction('rw', db.dailyRoutine, async () => {
    await db.dailyRoutine.put({ ...await loadRoutine(), sparSettings });
  });
}

/** Any finished game from the chosen study counts as played, and one from today's position also finishes today's sparring. */
export function recordSparFinished(startFen: string) {
  return db.transaction('rw', db.dailyRoutine, db.studies, async () => {
    const routine = await loadRoutine();
    const { spar } = routine;
    const key = positionKey(startFen);
    const isToday = spar?.positionKey === key;
    const study = routine.sparStudyId === undefined ? undefined : await db.studies.get(routine.sparStudyId);
    if (!isToday && !(study && sparPositions(study).some((position) => position.key === key))) return;
    await db.dailyRoutine.put({
      ...routine,
      spar: spar && isToday ? { ...spar, date: todayKey(), done: true } : spar,
      sparPlayed: { ...routine.sparPlayed, [key]: Date.now() },
    });
  });
}
