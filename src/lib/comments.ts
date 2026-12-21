import type { DrawShape } from 'chessground/draw';
import { parseComment } from 'chessops/pgn';
import { makeSquare } from 'chessops/util';

const markupPattern = /\[%[a-z]+\s[^\]]*\]/gi;

export interface SplitComment {
  text: string;
  shapes: DrawShape[];
}

/** Separates what a person wrote from Lichess markup such as [%cal Gb6b2] or [%eval 0.2]. */
export function splitComment(comment?: string): SplitComment {
  if (!comment) return { text: '', shapes: [] };
  return {
    text: comment.replace(markupPattern, '').split('\n').map((line) => line.trim()).filter(Boolean).join('\n'),
    shapes: parseComment(comment).shapes.map((shape) => ({
      orig: makeSquare(shape.from),
      dest: shape.to === shape.from ? undefined : makeSquare(shape.to),
      brush: shape.color,
    })),
  };
}

/** Replaces the written part of a comment and keeps its markup, so exports still carry the arrows. */
export function replaceCommentText(comment: string | undefined, text: string) {
  return [text.trim(), ...(comment?.match(markupPattern) || [])].filter(Boolean).join('\n');
}
