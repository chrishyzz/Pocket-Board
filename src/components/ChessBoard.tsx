import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Color, Key } from 'chessground/types';
import { makeSquare } from 'chessops/util';
import { useEffect, useRef } from 'react';

interface ChessBoardProps {
  fen: string;
  turnColor: Color;
  orientation: Color;
  lastMove?: [Key, Key];
  destinations?: Map<number, number[]>;
  movable: boolean;
  positionKey?: number;
  autoCastle?: boolean;
  bestMoves?: DrawShape[];
  annotation?: { square: Key; symbol: string; tone: string };
  onMove?: (from: string, to: string) => void;
  onSquareClick?: (square: Key) => void;
}

export default function ChessBoard({
  fen,
  turnColor,
  orientation,
  lastMove,
  destinations,
  movable,
  positionKey,
  autoCastle,
  bestMoves,
  annotation,
  onMove,
  onSquareClick,
}: ChessBoardProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  const onSquareClickRef = useRef(onSquareClick);
  onMoveRef.current = onMove;
  onSquareClickRef.current = onSquareClick;

  useEffect(() => {
    if (!elementRef.current) return;
    const element = elementRef.current;
    boardRef.current = Chessground(element, { coordinates: true });
    boardRef.current.state.drawable.brushes.darkGreen = {
      key: 'dg',
      color: '#105f16',
      opacity: 0.28,
      lineWidth: 15,
    };
    const handleClick = (event: MouseEvent) => {
      const square = boardRef.current?.getKeyAtDomPos([event.clientX, event.clientY]);
      if (square) onSquareClickRef.current?.(square);
    };
    element.addEventListener('click', handleClick);
    return () => {
      element.removeEventListener('click', handleClick);
      boardRef.current?.destroy();
      boardRef.current = null;
    };
  }, []);

  useEffect(() => {
    boardRef.current?.set({
      fen,
      orientation,
      turnColor,
      ...(autoCastle === undefined ? {} : { autoCastle }),
      lastMove,
      viewOnly: !movable,
      movable: {
        free: false,
        color: movable ? turnColor : undefined,
        dests: destinations
          ? new Map([...destinations].map(([from, to]) => [makeSquare(from), to.map(makeSquare)]))
          : undefined,
        events: { after: (from, to) => onMoveRef.current?.(from, to) },
      },
      drawable: { enabled: false, visible: true },
      animation: { enabled: true, duration: 160 },
    });
  }, [fen, turnColor, orientation, lastMove, destinations, movable, positionKey]);

  useEffect(() => {
    boardRef.current?.setAutoShapes(bestMoves || []);
  }, [bestMoves]);

  const file = annotation ? annotation.square.charCodeAt(0) - 97 : 0;
  const rank = annotation ? Number(annotation.square[1]) - 1 : 0;
  const column = orientation === 'white' ? file + 1 : 8 - file;
  const row = orientation === 'white' ? 8 - rank : rank + 1;

  return <div className="board-frame">
    <div className="cg-wrap" ref={elementRef} />
    {annotation && <div className="board-annotation-grid" aria-hidden="true"><span className={`board-annotation board-annotation-${annotation.tone}`} style={{ gridColumn: column, gridRow: row }}>{annotation.symbol}</span></div>}
  </div>;
}