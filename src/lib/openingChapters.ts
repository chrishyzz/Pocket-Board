import type { StudyRecord } from '../db';
import { buildLibrary, type NotesLibrary } from './daily';
import { chapterKey, chapterTitle, isMainChapter } from './practice';

export interface OpeningChapter {
  key: string;
  title: string;
  chosen: boolean;
}

/** Which chapters the daily openings come from: the ones chosen, or else the White and Black ones, or else all of them. */
export function openingChapters(study: StudyRecord, chosenKeys?: string[]): OpeningChapter[] {
  const chapters = study.chapters.map((chapter) => ({ key: chapterKey(study, chapter), title: chapterTitle(chapter) }));
  const rules = [
    ({ key }: { key: string }) => !!chosenKeys?.includes(key),
    ({ title }: { title: string }) => isMainChapter(title),
    () => true,
  ];
  const rule = rules.find((matches) => chapters.some(matches)) || rules[2];
  return chapters.map((chapter) => ({ ...chapter, chosen: rule(chapter) }));
}

export function openingLibrary(study: StudyRecord, chosenKeys: string[] | undefined, whole: NotesLibrary): NotesLibrary {
  const chosen = new Set(openingChapters(study, chosenKeys).filter((chapter) => chapter.chosen).map(({ key }) => key));
  const chapters = study.chapters.filter((chapter) => chosen.has(chapterKey(study, chapter)));
  return chapters.length === study.chapters.length ? whole : buildLibrary([{ ...study, chapters }], whole);
}
