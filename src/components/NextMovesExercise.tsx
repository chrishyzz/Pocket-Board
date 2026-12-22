import type { DrawShape } from 'chessground/draw';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color } from 'chessops/types';
import { makeUci } from 'chessops/util';
import { useMemo, useState } from 'react';
import { legalDestinations, moveFromBoard, squaresOf } from '../lib/boardMoves';
import { addLineToNotes, closestLineFirst, numberedMove, plyOf, type PositionNotes } from '../lib/daily';
import ChessBoard from './ChessBoard';
import MoveLine from './MoveLine';
import StepControls from './StepControls';

const MAX_MOVES = 6;

interface EnteredMove {
  san: string;
  uci: string;
  fen: string;
}

interface NextMovesExerciseProps {
  fen: string;
  orientation: Color;
  notes: PositionNotes;
  title: string;
  intro: string;
  /** What happened in the game being checked, shown beside the notes. */
  gameMove?: string;
  /** The moves that reached this position, to step back through. */
  leadUp?: { startFen: string; moves: EnteredMove[] };
  nextLabel: string;
  onNext: () => void;
  onSpar: () => void;
  onNotesChanged: () => void;
}

function joinWords(words: string[]) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export default function NextMovesExercise({ fen, orientation, notes: currentNotes, title, intro, gameMove, leadUp, nextLabel, onNext, onSpar, onNotesChanged }: NextMovesExerciseProps) {
  // Kept as they were when the exercise opened, so adding a line doesn't change the comparison.
  const [notes] = useState(currentNotes);
  const [entered, setEntered] = useState<EnteredMove[]>([]);
  const [revealed, setRevealed] = useState(false);
  // Moves on the board after the exercise's position. Below zero is back in the moves that led to it.
  const [step, setStep] = useState(0);
  // The line on the board: one of the saved lines, or the moves that were entered.
  const [shown, setShown] = useState<number | 'entered'>(0);
  const [flipped, setFlipped] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');

  const lines = useMemo(() => closestLineFirst(notes.lines, entered.map((move) => move.uci)), [notes, revealed]);
  const shownMoves = !revealed || shown === 'entered' ? entered : lines[shown]?.moves || [];
  const earlier = leadUp?.moves || [];
  const moveAt = (at: number) => at > 0 ? shownMoves[at - 1] : earlier[earlier.length + at - 1];
  const fenAt = (at: number) => at === 0 ? fen : moveAt(at)?.fen || leadUp?.startFen || fen;
  const currentFen = fenAt(step);
  const position = useMemo(() => Chess.fromSetup(parseFen(currentFen).unwrap()).unwrap(), [currentFen]);
  const destinations = useMemo(() => legalDestinations(position), [position]);
  const currentMove = moveAt(step);
  const lastUci = currentMove?.uci;
  const lastFen = currentMove ? fenAt(step - 1) : fen;
  const canEnter = !revealed && step === entered.length && entered.length < MAX_MOVES;
  const lastMove = useMemo(() => squaresOf(lastFen, lastUci), [lastFen, lastUci]);
  const drawnByHand = notes.shapes.length > 0;
  const firstMoves = useMemo(() => [...new Map(notes.lines.map(({ moves }) => [moves[0].uci, moves[0].san])).entries()], [notes]);
  const shapes = useMemo<DrawShape[]>(() => {
    if (!revealed || step) return [];
    if (drawnByHand) return notes.shapes;
    return firstMoves.flatMap(([uci]) => {
      const squares = squaresOf(fen, uci);
      return squares ? [{ orig: squares[0], dest: squares[1], brush: 'green' }] : [];
    });
  }, [revealed, step, notes, firstMoves, drawnByHand]);

  const firstEntered = entered[0];
  const firstSquares = squaresOf(fen, firstEntered?.uci);
  const firstIsDrawn = !!firstSquares && shapes.some((shape) => shape.orig === firstSquares[0] && shape.dest === firstSquares[1]);
  const alreadySaved = notes.lines.some(({ moves }) => entered.every((move, index) => moves[index]?.uci === move.uci));

  function play(from: string, to: string) {
    if (!canEnter) return;
    const move = moveFromBoard(position, from, to);
    if (!move) return;
    const next = position.clone();
    const san = makeSan(next, move);
    next.play(move);
    setEntered((previous) => [...previous, { san, uci: makeUci(move), fen: makeFen(next.toSetup()) }]);
    setStep(entered.length + 1);
  }

  function undo() {
    setEntered(entered.slice(0, -1));
    setStep(entered.length - 1);
  }

  function show(next: number | 'entered', nextStep: number) {
    setShown(next);
    setStep(nextStep);
  }

  function lineComments(index: number) {
    const moves = lines[index]?.moves || [];
    return moves.map((move, position) => move.comment && <div className="daily-move-comment" key={`${index}-${position}`}>
      <button type="button" onClick={() => show(index, position + 1)}>{numberedMove(position ? moves[position - 1].fen : fen, move.san)}</button>
      <blockquote className="daily-quote">{move.comment}</blockquote>
    </div>);
  }

  async function saveLine() {
    setSaveState('saving');
    setError('');
    try {
      await addLineToNotes(notes.source, entered.map((move) => move.uci));
      setSaveState('saved');
      onNotesChanged();
    } catch (reason) {
      setSaveState('idle');
      setError(reason instanceof Error ? reason.message : 'Could not add your line.');
    }
  }

  const controls = <StepControls
    label={currentMove ? numberedMove(lastFen, currentMove.san) : leadUp ? 'Start of the game' : 'Tap a move to see it'}
    canGoBack={step > -earlier.length}
    canGoForward={step < shownMoves.length}
    onStep={(change) => setStep((value) => value + change)}
    onFlip={() => setFlipped((value) => !value)}
  />;

  // Three slots at a time keeps the buttons on screen on a phone.
  const firstSlot = Math.max(0, Math.min(entered.length, MAX_MOVES - 1) - 2);
  const slots = Array.from({ length: 3 }, (_, offset) => {
    const index = firstSlot + offset;
    const ply = plyOf(fen) + index;
    return { label: `${Math.floor(ply / 2) + 1} ${ply % 2 ? 'Black' : 'White'}`, move: entered[index]?.san };
  });

  return (
    <div className={`daily-exercise${revealed ? ' revealed' : ''}`}>
      <header className="daily-exercise-heading">
        <h1>{title}</h1>
        <p>{intro}</p>
      </header>
      <ChessBoard
        fen={currentFen}
        turnColor={position.turn}
        orientation={flipped ? (orientation === 'white' ? 'black' : 'white') : orientation}
        lastMove={lastMove}
        destinations={destinations}
        bestMoves={shapes}
        movable={canEnter}
        autoCastle
        positionKey={entered.length}
        onMove={play}
      />
      {!revealed ? <>
        {leadUp && controls}
        <ol className="daily-slots" aria-label="Your moves">
          {slots.map((slot) => <li key={slot.label} className={slot.move ? 'filled' : ''}><span>{slot.label}</span><strong>{slot.move || '…'}</strong></li>)}
        </ol>
        <div className="daily-actions with-undo">
          <button type="button" className="secondary-button" onClick={undo} disabled={!entered.length}>Undo</button>
          <button type="button" className="primary-button" onClick={() => { setRevealed(true); setStep(0); setShown(0); }}>Show my notes</button>
        </div>
        <div className="daily-hint">
          <p>Stop whenever you like. Nothing is marked right or wrong.</p>
          {!leadUp && <button type="button" className="quiet-button" onClick={() => setFlipped((value) => !value)}>Flip</button>}
        </div>
      </> : <>
        {controls}
        {notes.comments.map((comment) => <blockquote className="daily-quote" key={comment}>{comment}</blockquote>)}
        {shapes.length > 0 && <p className="daily-note">
          {drawnByHand ? 'The arrows are the ideas you drew here.' : `Your notes continue with ${joinWords(firstMoves.map(([, san]) => san))}.`}
          {drawnByHand && firstIsDrawn && ` ${firstEntered.san} is one of them.`}
        </p>}
        <div className="daily-compare">
          <section><h2>You played</h2><div>{entered.length ? <MoveLine startFen={fen} moves={entered} step={shown === 'entered' ? step : undefined} onSelect={(next) => show('entered', next)} /> : 'No moves'}</div>{gameMove && <p className="daily-note">In the game: {gameMove}</p>}</section>
          <section><h2>Your notes</h2><div>{lines[0] ? <MoveLine startFen={fen} moves={lines[0].moves} truncated={lines[0].truncated} step={shown === 0 ? step : undefined} onSelect={(next) => show(0, next)} /> : 'Nothing saved after this'}</div></section>
        </div>
        {lineComments(0)}
        {lines.length > 1 && <section className="daily-other-lines">
          <h2>Other lines in your notes</h2>
          {lines.slice(1).map((other, offset) => {
            const index = offset + 1;
            return <div key={other.moves.map((move) => move.uci).join()}>
              <MoveLine startFen={fen} moves={other.moves} truncated={other.truncated} step={shown === index ? step : undefined} onSelect={(next) => show(index, next)} />
              {shown === index && lineComments(index)}
            </div>;
          })}
        </section>}
        {error && <p className="error-message" role="alert">{error}</p>}
        <div className="daily-actions">
          {entered.length > 0 && (!alreadySaved || saveState === 'saved')
            ? <button type="button" className="secondary-button" onClick={() => void saveLine()} disabled={saveState !== 'idle'}>{saveState === 'saved' ? 'Added' : saveState === 'saving' ? 'Adding…' : 'Add my line'}</button>
            : <button type="button" className="secondary-button" onClick={onSpar}>Spar this</button>}
          <button type="button" className="primary-button" onClick={onNext}>{nextLabel}</button>
        </div>
        {saveState === 'saved' && <p className="success-message" role="status">Added to {notes.source.chapterTitle}.</p>}
        {entered.length > 0 && !alreadySaved && <button type="button" className="quiet-button daily-spar-link" onClick={onSpar}>Spar this position</button>}
      </>}
      {leadUp && <section>
        <h2>How you got here</h2>
        <MoveLine startFen={leadUp.startFen} moves={earlier} step={step <= 0 ? earlier.length + step : undefined} onSelect={(next) => setStep(next - earlier.length)} />
      </section>}
    </div>
  );
}
