import { plyOf } from '../lib/daily';

interface MoveLineProps {
  startFen: string;
  moves: { san: string }[];
  /** How many moves of this line are on the board, or undefined when another line is showing. */
  step?: number;
  truncated?: boolean;
  onSelect: (step: number) => void;
}

/** A line of moves where tapping one puts that position on the board. */
export default function MoveLine({ startFen, moves, step, truncated, onSelect }: MoveLineProps) {
  const firstPly = plyOf(startFen);
  return (
    <span className="move-line">
      {moves.map((move, index) => {
        const ply = firstPly + index;
        const number = `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : ''}`;
        const current = step === index + 1;
        return (
          <button type="button" key={index} className={current ? 'current' : ''} aria-current={current ? 'step' : undefined} aria-label={`Show ${number} ${move.san} on the board`} onClick={() => onSelect(index + 1)}>
            {(ply % 2 === 0 || index === 0) && <small>{number}</small>}{move.san}
          </button>
        );
      })}
      {truncated && <span>…</span>}
    </span>
  );
}
