import type { Chess } from 'chessops/chess';
import { kingCastlesTo, makeSquare, parseUci } from 'chessops/util';

/** Legal moves for the board, with castling shown as the king's destination square. */
export function legalDestinations(position: Chess) {
  return new Map([...position.allDests()].map(([from, squares]) => {
    const piece = position.board.get(from);
    const rooks = position.castles.rook[position.turn];
    const destinations = Array.from(squares, (square) => {
      if (piece?.role !== 'king') return square;
      if (square === rooks.a) return kingCastlesTo(position.turn, 'a');
      if (square === rooks.h) return kingCastlesTo(position.turn, 'h');
      return square;
    });
    return [from, destinations];
  }));
}

/** Turns a two-square king move into the king-takes-rook form that chessops uses for castling. */
export function normalizeUci(position: Chess, uci: string) {
  const move = parseUci(uci);
  if (!move || !('from' in move)) return uci;
  const piece = position.board.get(move.from);
  if (piece?.role !== 'king' || Math.abs((move.to % 8) - (move.from % 8)) !== 2) return uci;
  const side = move.to < move.from ? 'a' : 'h';
  const rook = position.castles.rook[position.turn][side];
  return rook === undefined ? uci : `${makeSquare(move.from)}${makeSquare(rook)}`;
}
