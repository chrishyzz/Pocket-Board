import type { Key } from 'chessground/types';
import type { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { kingCastlesTo, makeSquare, parseSquare, parseUci } from 'chessops/util';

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

/** The legal move made by dragging or tapping from one square to another. */
export function moveFromBoard(position: Chess, from: string, to: string) {
  const piece = position.board.get(parseSquare(from)!);
  // Promotions are rare in opening lines, so they become a queen.
  const promotion = piece?.role === 'pawn' && /[18]$/.test(to) ? 'q' : '';
  const move = parseUci(`${normalizeUci(position, `${from}${to}`)}${promotion}`);
  return move && position.isLegal(move) ? move : undefined;
}

/** The squares to highlight for a move. Castling is stored as king takes rook, so show the king's destination. */
export function squaresOf(fenBefore: string, uci?: string): [Key, Key] | undefined {
  const move = uci ? parseUci(uci) : undefined;
  if (!move || !('from' in move)) return undefined;
  const { board } = parseFen(fenBefore).unwrap();
  const king = board.get(move.from);
  const castles = king?.role === 'king' && board.get(move.to)?.color === king.color;
  return [makeSquare(move.from), makeSquare(castles ? kingCastlesTo(king.color, move.to < move.from ? 'a' : 'h') : move.to)];
}
