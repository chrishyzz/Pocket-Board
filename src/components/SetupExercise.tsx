import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { parseSquare } from 'chessops/util';
import { useMemo, useState } from 'react';
import { movePiece, numberedMove, setupDestinations, type SetupNotes, type SetupPiece } from '../lib/daily';
import ChessBoard from './ChessBoard';
import MoveLine from './MoveLine';

interface SetupExerciseProps {
  setup: SetupNotes;
  detail: string;
  nextLabel: string;
  onNext: () => void;
}

function pieceName({ role, from }: SetupPiece) {
  if (role === 'king' || role === 'queen') return role === 'king' ? 'King' : 'Queen';
  if (role === 'bishop') {
    const square = parseSquare(from)!;
    return (square % 8 + Math.floor(square / 8)) % 2 ? 'Light bishop' : 'Dark bishop';
  }
  return `${role === 'knight' ? 'Knight' : 'Rook'} from ${from}`;
}

export default function SetupExercise({ setup, detail, nextLabel, onNext }: SetupExerciseProps) {
  const [moves, setMoves] = useState<{ from: string; to: string }[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [step, setStep] = useState(setup.moves.length);
  const atEnd = step === setup.moves.length;
  const side = setup.color === 'white' ? 'White' : 'Black';
  const startBoard = setup.startFen.split(' ')[0];
  const board = useMemo(() => moves.reduce((fen, move) => movePiece(fen, move.from, move.to), startBoard), [moves, startBoard]);
  const destinations = useMemo(() => setupDestinations(board, setup.color), [board, setup.color]);
  const rows = useMemo(() => setup.pieces.map((piece) => ({
    piece,
    yours: moves.reduce((square, move) => square === move.from ? move.to : square, piece.from),
  })).filter(({ piece, yours }) => yours !== piece.from || piece.to !== piece.from), [moves, setup]);
  const differences = useMemo<DrawShape[]>(() => revealed && atEnd
    ? rows.filter(({ piece, yours }) => piece.to && piece.to !== yours).map(({ piece }) => ({ orig: piece.to as Key, brush: 'yellow' }))
    : [], [revealed, atEnd, rows]);
  const moveLabel = (index: number) => numberedMove(index ? setup.moves[index - 1].fen : setup.startFen, setup.moves[index].san);

  return (
    <div className={`daily-exercise${revealed ? ' revealed' : ''}`}>
      <header className="daily-exercise-heading">
        <h1>Where do {side}’s pieces go?</h1>
        <p>{revealed ? 'This is the setup your notes reach.' : `From “${detail}”. Move ${side}’s pieces and pawns to where you’d like them. The other side stays still.`}</p>
      </header>
      <ChessBoard
        fen={revealed ? (step ? setup.moves[step - 1].fen : setup.startFen) : board}
        turnColor={setup.color}
        orientation={setup.color}
        destinations={destinations}
        movable={!revealed}
        autoCastle={false}
        positionKey={moves.length}
        bestMoves={differences}
        onMove={(from, to) => setMoves((previous) => [...previous, { from, to }])}
      />
      {!revealed ? <div className="daily-actions with-undo">
        <button type="button" className="secondary-button" onClick={() => setMoves((previous) => previous.slice(0, -1))} disabled={!moves.length}>Undo</button>
        <button type="button" className="primary-button" onClick={() => setRevealed(true)}>Show my notes</button>
      </div> : <>
        <div className="daily-line-controls">
          <button type="button" aria-label="Previous move" onClick={() => setStep((value) => value - 1)} disabled={!step}>‹</button>
          <span role="status">{atEnd ? 'Final setup' : step ? moveLabel(step - 1) : 'Starting position'}</span>
          <button type="button" aria-label="Next move" onClick={() => setStep((value) => value + 1)} disabled={atEnd}>›</button>
        </div>
        <table className="daily-setup-table">
          <thead><tr><th scope="col">Piece</th><th scope="col">You</th><th scope="col">Notes</th></tr></thead>
          <tbody>{rows.map(({ piece, yours }) => <tr key={piece.from}>
            <th scope="row">{pieceName(piece)}</th>
            <td>{yours}</td>
            <td className={piece.to === yours ? '' : 'different'}>{piece.to || 'traded'}</td>
          </tr>)}</tbody>
        </table>
        <section className="daily-other-lines">
          <h2>How your notes get there</h2>
          <div><MoveLine startFen={setup.startFen} moves={setup.moves} step={step} onSelect={setStep} /></div>
        </section>
        {setup.moves.map((move, index) => move.comment && <div className="daily-move-comment" key={index}>
          <button type="button" onClick={() => setStep(index + 1)}>{moveLabel(index)}</button>
          <blockquote className="daily-quote">{move.comment}</blockquote>
        </div>)}
        <button type="button" className="primary-button daily-wide" onClick={onNext}>{nextLabel}</button>
      </>}
    </div>
  );
}
