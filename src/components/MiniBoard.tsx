import { parseBoardFen } from 'chessops/fen';
import type { Color } from 'chessops/types';
import { useMemo } from 'react';

/** A small, static position for lists. */
export default function MiniBoard({ fen, orientation }: { fen: string; orientation: Color }) {
  // chessground's piece artwork is keyed to its own <piece> element, which React doesn't recognise as a tag.
  const pieces = useMemo(() => [...parseBoardFen(fen.split(' ')[0]).unwrap()].map(([square, piece]) => {
    const file = square % 8;
    const rank = Math.floor(square / 8);
    const left = orientation === 'white' ? file : 7 - file;
    const top = orientation === 'white' ? 7 - rank : rank;
    return `<piece class="${piece.role} ${piece.color}" style="left:${left * 12.5}%;top:${top * 12.5}%"></piece>`;
  }).join(''), [fen, orientation]);
  return <span className="mini-board cg-wrap" aria-hidden="true" dangerouslySetInnerHTML={{ __html: pieces }} />;
}
