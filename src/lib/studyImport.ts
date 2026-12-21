import type { StudyChapter, StudyRecord } from '../db';
import { numberedMove } from './daily';
import { parseMoveTree, type MoveTreeNode } from './moveTree';

/** The Lichess study a chapter was exported from. */
function lichessStudyId(chapter: StudyChapter) {
  return chapter.headers.ChapterURL?.match(/lichess\.org\/study\/(\w+)/)?.[1];
}

/** Finds a study in the library that an imported file is a newer copy of. */
export function findEarlierCopy(studies: StudyRecord[], chapters: StudyChapter[]) {
  const ids = new Set(chapters.map(lichessStudyId).filter(Boolean));
  if (ids.size !== 1) return undefined;
  return [...studies]
    .sort((left, right) => right.createdAt - left.createdAt)
    .find((study) => study.chapters.some((chapter) => ids.has(lichessStudyId(chapter))));
}

function sameChapter(left: StudyChapter, right: StudyChapter) {
  return !!left.headers.ChapterURL && left.headers.ChapterURL === right.headers.ChapterURL;
}

/** Keeps each chapter's identity in the app, so anything that points to it still works. */
export function withEarlierIds(study: StudyRecord, chapters: StudyChapter[]) {
  return chapters.map((chapter) => ({ ...chapter, id: study.chapters.find((old) => sameChapter(old, chapter))?.id || chapter.id }));
}

/** Lines in the app's copy that the new file doesn't have, given by the move where each one starts. */
export function linesOnlyInLibrary(study: StudyRecord, chapters: StudyChapter[]) {
  const missing: string[] = [];
  for (const old of study.chapters) {
    const title = old.title || old.event || 'Chapter';
    const next = chapters.find((chapter) => sameChapter(old, chapter));
    if (!next) {
      missing.push(`${title}: the whole chapter`);
      continue;
    }
    const compare = (before: MoveTreeNode, after: MoveTreeNode) => {
      for (const child of before.children) {
        const match = after.children.find((other) => other.move?.uci === child.move?.uci);
        if (match) compare(child, match);
        else {
          const moves: string[] = [];
          let fen = before.fen;
          for (let node: MoveTreeNode | undefined = child; node; node = node.children[0]) {
            moves.push(moves.length && fen.split(' ')[1] === 'b' ? node.move!.san : numberedMove(fen, node.move!.san));
            fen = node.fen;
          }
          missing.push(`${title}: ${moves.slice(0, 6).join(' ')}${moves.length > 6 ? ' …' : ''}`);
        }
      }
    };
    try {
      compare(parseMoveTree(old.pgn).root, parseMoveTree(next.pgn).root);
    } catch {
      missing.push(`${title}: this chapter couldn’t be compared`);
    }
  }
  return missing;
}
