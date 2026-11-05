import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeUci, parseUci } from 'chessops/util';
import type { Color, Move } from 'chessops/types';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PuzzleRecord } from '../db';
import { Rating } from 'ts-fsrs';
import type { PuzzleReviewGrade } from '../lib/puzzleReviews';
import ChessBoard from './ChessBoard';

interface PositionFrame {
  fen: string;
  turn: Color;
  destinations: Map<number, number[]>;
  lastMove?: [Key, Key];
}

interface SolvedResult {
  timeMs: number;
  mistakes: number;
}

interface PuzzleSolverProps {
  puzzle: PuzzleRecord;
  progress?: string;
  nextLabel: string;
  canContinue?: boolean;
  onSolved: (result: SolvedResult) => void;
  onFailed?: (result: SolvedResult) => void;
  reviewGrade?: PuzzleReviewGrade;
  onGradeChange?: (grade: PuzzleReviewGrade) => void;
  onMistake?: () => void;
  onNext: () => void;
}

function parsePuzzle(puzzle: PuzzleRecord) {
  const setup = parseFen(puzzle.fen).unwrap();
  const position = Chess.fromSetup(setup).unwrap();
  const frames: PositionFrame[] = [];
  const moves: Move[] = [];

  const snapshot = (lastMove?: [Key, Key]): PositionFrame => ({
    fen: makeFen(position.toSetup()),
    turn: position.turn,
    destinations: new Map([...position.allDests()].map(([from, to]) => [from, [...to]])),
    lastMove,
  });
  frames.push(snapshot());

  for (const uci of puzzle.moves) {
    const move = parseUci(uci);
    if (!move || !position.isLegal(move)) throw new Error(`Invalid puzzle move: ${uci}`);
    position.play(move);
    moves.push(move);
    const lastMove: [Key, Key] | undefined = 'from' in move
      ? [squareKey(move.from), squareKey(move.to)]
      : undefined;
    frames.push(snapshot(lastMove));
  }
  if (moves.length < 2) throw new Error('This puzzle has no solution move.');
  return { frames, moves };
}

function squareKey(square: number): Key {
  const file = 'abcdefgh'[square % 8];
  const rank = String(Math.floor(square / 8) + 1);
  return `${file}${rank}` as Key;
}

function formatTime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function PuzzleSolver({ puzzle, progress, nextLabel, canContinue = true, onSolved, onFailed, reviewGrade, onGradeChange, onMistake, onNext }: PuzzleSolverProps) {
  const parsed = useMemo(() => {
    try {
      return { value: parsePuzzle(puzzle), error: '' };
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : 'Puzzle could not be loaded.' };
    }
  }, [puzzle]);
  const [moveIndex, setMoveIndex] = useState(1);
  const [mistakes, setMistakes] = useState(0);
  const [feedback, setFeedback] = useState<'wrong' | 'correct' | 'solved' | 'failed' | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const startedAt = useRef(Date.now());
  const feedbackTimer = useRef<number | undefined>(undefined);
  const solvedOnce = useRef(false);

  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);

  if (!parsed.value) {
    return <section className="puzzle-error" role="alert"><h2>Couldn't start puzzle</h2><p>{parsed.error}</p></section>;
  }

  const { frames, moves } = parsed.value;
  const frame = frames[moveIndex];
  const startedColor = frames[1].turn;

  function reportSolved() {
    if (solvedOnce.current) return;
    solvedOnce.current = true;
    const timeMs = Date.now() - startedAt.current;
    setFeedback('solved');
    onSolved({ timeMs, mistakes });
  }

  function reportFailed() {
    if (solvedOnce.current) return;
    solvedOnce.current = true;
    setFeedback('failed');
    onFailed?.({ timeMs: Date.now() - startedAt.current, mistakes });
  }

  function handleMove(from: string, to: string) {
    if (solvedOnce.current || feedback) return;
    const expectedMove = moves[moveIndex];
    const expectedUci = makeUci(expectedMove);
    const matches = expectedUci.slice(0, 4) === `${from}${to}`;
    if (!matches) {
      setMistakes((count) => count + 1);
      onMistake?.();
      setFeedback('wrong');
      setResetKey((value) => value + 1);
      feedbackTimer.current = window.setTimeout(() => setFeedback(null), 850);
      return;
    }

    const nextIndex = moveIndex + 1;
    setMoveIndex(nextIndex);
    if (nextIndex >= moves.length) reportSolved();
    else {
      setFeedback('correct');
      feedbackTimer.current = window.setTimeout(() => setFeedback(null), 430);
    }
  }

  return (
    <section className="puzzle-session">
      <div className="puzzle-session-heading">
        <div>
          {progress && <p className="puzzle-progress">{progress}</p>}
          <h2>{puzzle.themes.slice(0, 2).map((theme) => theme.replace(/([A-Z])/g, ' $1').toLowerCase()).join(' · ') || 'Puzzle'}</h2>
        </div>
        <span className="puzzle-rating">{puzzle.rating}</span>
      </div>
      <div className={`puzzle-feedback${feedback ? ` ${feedback}` : ''}`} role="status" aria-live="polite">
        {feedback === 'wrong' && 'Not that move. Try again.'}
        {feedback === 'correct' && 'Good. Keep going.'}
        {feedback === 'solved' && 'Puzzle solved'}
        {feedback === 'failed' && 'Puzzle not solved'}
        {!feedback && `Find the best move for ${startedColor === 'white' ? 'White' : 'Black'}`}
      </div>
      <ChessBoard
        fen={frame.fen}
        turnColor={frame.turn}
        orientation={startedColor}
        lastMove={frame.lastMove}
        destinations={frame.destinations}
        movable={feedback !== 'wrong' && feedback !== 'solved' && feedback !== 'failed'}
        positionKey={resetKey}
        onMove={handleMove}
      />
      <div className="puzzle-session-footer">
        <div className="puzzle-stat"><span>Time</span><strong>{feedback === 'solved' ? formatTime(Date.now() - startedAt.current) : 'Running'}</strong></div>
        <div className="puzzle-stat"><span>Mistakes</span><strong>{mistakes}</strong></div>
      </div>
      {(feedback === null || feedback === 'correct' || feedback === 'wrong') && onFailed && <button className="quiet-button puzzle-give-up" onClick={reportFailed}>Give up</button>}
      {feedback === 'solved' && onGradeChange && reviewGrade !== undefined && <div className="review-grade-picker" role="group" aria-label="Rate this review"><span>Rate this review</span><div>{[
        { value: Rating.Again, label: 'Again' },
        { value: Rating.Hard, label: 'Hard' },
        { value: Rating.Good, label: 'Good' },
        { value: Rating.Easy, label: 'Easy' },
      ].map((option) => <button key={option.value} disabled={!canContinue} className={reviewGrade === option.value ? 'selected' : ''} aria-pressed={reviewGrade === option.value} onClick={() => onGradeChange(option.value)}>{option.label}</button>)}</div></div>}
      {(feedback === 'solved' || feedback === 'failed') && <button className="primary-button puzzle-next" onClick={onNext} disabled={!canContinue}>{canContinue ? nextLabel : 'Saving review…'}<span>›</span></button>}
    </section>
  );
}