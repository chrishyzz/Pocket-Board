import { parseFen } from 'chessops/fen';
import { useMemo, useState } from 'react';
import { squaresOf } from '../lib/boardMoves';
import { numberedMove, type GameCheck, type PositionNotes } from '../lib/daily';
import ChessBoard from './ChessBoard';
import MoveLine from './MoveLine';
import StepControls from './StepControls';

interface GameLeftViewProps {
  game: GameCheck;
  notes: PositionNotes | null;
  onSpar: (fen: string) => void;
  onDone: () => void;
}

/** Where a game went past the notes, with the moves that led there. */
export default function GameLeftView({ game, notes, onSpar, onDone }: GameLeftViewProps) {
  const moves = useMemo(() => game.playedMove ? [...game.leadUp, game.playedMove] : game.leadUp, [game]);
  const you = game.leftBy === 'you';
  const [step, setStep] = useState(you ? game.leadUp.length : moves.length);
  const [flipped, setFlipped] = useState(false);

  const fenAt = (index: number) => index ? moves[index - 1].fen : game.startFen;
  const fen = fenAt(step);
  const fenBefore = fenAt(Math.max(0, step - 1));
  const lastMove = useMemo(() => step ? squaresOf(fenBefore, moves[step - 1].uci) : undefined, [step, moves, fenBefore]);
  const moveNumber = Number(game.fen.split(' ')[5]);
  const played = game.playedMove && numberedMove(game.fen, game.playedMove.san);
  const expected = [...new Set(notes?.lines.map((line) => line.moves[0].san))];

  return (
    <div className="daily-exercise">
      <header className="daily-exercise-heading">
        <h1>{!played ? 'The whole game is in your notes' : game.notesContinue ? `Your opponent left your notes at move ${moveNumber}` : `Your notes stop at move ${moveNumber}`}</h1>
        <p>{!played ? 'It ended before leaving any line you have saved.'
          : game.notesContinue ? `You were still in your notes. Your opponent played ${played}, which isn’t in them.`
            : `The game followed them all the way, then ${you ? 'you' : 'your opponent'} played ${played}.`}</p>
      </header>
      <ChessBoard
        fen={fen}
        turnColor={parseFen(fen).unwrap().turn}
        orientation={flipped ? (game.side === 'white' ? 'black' : 'white') : game.side}
        lastMove={lastMove}
        movable={false}
      />
      <StepControls
        label={step ? numberedMove(fenBefore, moves[step - 1].san) : 'Start of the game'}
        canGoBack={step > 0}
        canGoForward={step < moves.length}
        onStep={(change) => setStep((value) => value + change)}
        onFlip={() => setFlipped((value) => !value)}
      />
      {played && game.notesContinue && <p className="daily-note">At move {moveNumber} your notes cover {expected.join(', ')}.</p>}
      {notes?.comments.map((comment) => <blockquote className="daily-quote" key={comment}>{comment}</blockquote>)}
      <div className="daily-actions">
        <button type="button" className="secondary-button" onClick={() => onSpar(fen)}>Spar from here</button>
        <button type="button" className="primary-button" onClick={onDone}>Done</button>
      </div>
      <section>
        <h2>How you got here</h2>
        <MoveLine startFen={game.startFen} moves={moves} step={step} onSelect={setStep} />
      </section>
    </div>
  );
}
