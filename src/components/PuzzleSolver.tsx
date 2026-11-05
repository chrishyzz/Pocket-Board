import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import type { Color, Move } from 'chessops/types';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PuzzleRecord } from '../db';
import { Rating } from 'ts-fsrs';
import type { PuzzleReviewGrade } from '../lib/puzzleReviews';
import { formatPuzzleCategory, sortPuzzleThemes } from '../lib/puzzleCategories';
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
  onViewInAnalysis?: (fen: string) => void;
}

function parsePuzzle(puzzle: PuzzleRecord) {
  const setup = parseFen(puzzle.fen).unwrap();
  const position = Chess.fromSetup(setup).unwrap();
  const frames: PositionFrame[] = [];
  const moves: Move[] = [];
  const sanMoves: string[] = [];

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
    sanMoves.push(makeSan(position, move));
    position.play(move);
    moves.push(move);
    const lastMove: [Key, Key] | undefined = 'from' in move
      ? [squareKey(move.from), squareKey(move.to)]
      : undefined;
    frames.push(snapshot(lastMove));
  }
  if (moves.length < 2) throw new Error('This puzzle has no solution move.');
  return { frames, moves, sanMoves };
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

export default function PuzzleSolver({ puzzle, progress, nextLabel, canContinue = true, onSolved, onFailed, reviewGrade, onGradeChange, onMistake, onNext, onViewInAnalysis }: PuzzleSolverProps) {
  const parsed = useMemo(() => {
    try {
      return { value: parsePuzzle(puzzle), error: '' };
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : 'Puzzle could not be loaded.' };
    }
  }, [puzzle]);
  const [moveIndex, setMoveIndex] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [feedback, setFeedback] = useState<'wrong' | 'correct' | 'solved' | 'failed' | null>(null);
  const [countedMistake, setCountedMistake] = useState(false);
  const [playBothSides, setPlayBothSides] = useState(false);
  const [hintLevel, setHintLevel] = useState(0);
  const [solutionFrameIndex, setSolutionFrameIndex] = useState<number | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const startedAt = useRef(Date.now());
  const feedbackTimer = useRef<number | undefined>(undefined);
  const solvedOnce = useRef(false);
  const mistakeCount = useRef(0);
  const callbacks = useRef({ onSolved, onFailed });
  callbacks.current = { onSolved, onFailed };
  const parsedValue = parsed.value;
  const parsedFrames = parsedValue?.frames;
  const parsedMoves = parsedValue?.moves;
  const parsedStartedColor = parsedFrames?.[1].turn;
  const autoPlaying = !!parsedFrames
    && !!parsedMoves
    && !!parsedStartedColor
    && !playBothSides
    && moveIndex < parsedMoves.length
    && parsedFrames[moveIndex].turn !== parsedStartedColor;

  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);
  useEffect(() => {
    if (feedback === 'solved' || feedback === 'failed') return;
    const updateElapsed = () => setElapsedMs(Date.now() - startedAt.current);
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 250);
    return () => window.clearInterval(timer);
  }, [feedback]);

  useEffect(() => {
    if (!parsedFrames || !parsedMoves || !parsedStartedColor) return;
    if (moveIndex >= parsedMoves.length) {
      if (moveIndex > 0 && !solvedOnce.current) {
        solvedOnce.current = true;
        window.clearTimeout(feedbackTimer.current);
        const timeMs = Date.now() - startedAt.current;
        setElapsedMs(timeMs);
        setFeedback('solved');
        callbacks.current.onSolved({ timeMs, mistakes: mistakeCount.current });
      }
      return;
    }
    if (playBothSides || feedback === 'wrong' || feedback === 'failed' || feedback === 'solved' || parsedFrames[moveIndex].turn === parsedStartedColor) return;

    const timer = window.setTimeout(() => setMoveIndex((index) => index + 1), 380);
    return () => window.clearTimeout(timer);
  }, [feedback, moveIndex, parsedFrames, parsedMoves, parsedStartedColor, playBothSides]);

  if (!parsedValue) {
    return <section className="puzzle-error" role="alert"><h2>Couldn't start puzzle</h2><p>{parsed.error}</p></section>;
  }

  const { frames, moves, sanMoves } = parsedValue;
  const startedColor = frames[1].turn;

  function reportFailed() {
    if (solvedOnce.current) return;
    solvedOnce.current = true;
    setElapsedMs(Date.now() - startedAt.current);
    setFeedback('failed');
    callbacks.current.onFailed?.({ timeMs: Date.now() - startedAt.current, mistakes: mistakeCount.current });
  }

  function handleMove(from: string, to: string) {
    if (solvedOnce.current || feedback) return;
    setSolutionFrameIndex(null);
    const expectedMove = moves[moveIndex];
    const expectedUci = makeUci(expectedMove);
    const matches = expectedUci.slice(0, 4) === `${from}${to}`;
    if (!matches) {
      const countsAsMistake = frames[moveIndex].turn === startedColor;
      setCountedMistake(countsAsMistake);
      if (countsAsMistake) {
        mistakeCount.current += 1;
        setMistakes(mistakeCount.current);
        onMistake?.();
      }
      setFeedback('wrong');
      window.clearTimeout(feedbackTimer.current);
      setResetKey((value) => value + 1);
      feedbackTimer.current = window.setTimeout(() => setFeedback(null), 850);
      return;
    }

    const nextIndex = moveIndex + 1;
    setMoveIndex(nextIndex);
    setHintLevel(0);
    setFeedback('correct');
    window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 430);
  }

  const frame = frames[solutionFrameIndex ?? moveIndex];
  const expectedUci = moveIndex < moves.length ? makeUci(moves[moveIndex]) : '';
  const hint = hintLevel > 0 && expectedUci
    ? hintLevel === 1 ? `Hint: move the piece on ${expectedUci.slice(0, 2)}.` : `Hint: ${expectedUci.slice(0, 2)} to ${expectedUci.slice(2, 4)}.`
    : '';
  const hintLabel = hintLevel === 0 ? 'Hint' : hintLevel === 1 ? 'Reveal move' : 'Hint shown';
  const boardIsActive = feedback !== 'solved' && feedback !== 'failed' && solutionFrameIndex === null && !autoPlaying;

  return (
    <section className="puzzle-session">
      <div className="puzzle-session-heading">
        <div>
          {progress && <p className="puzzle-progress">{progress}</p>}
          <h2>{sortPuzzleThemes(puzzle.themes).map(formatPuzzleCategory).join(' · ') || 'Puzzle'}</h2>
        </div>
        <span className="puzzle-rating">{puzzle.rating}</span>
      </div>
      <div className="puzzle-category-tags">
        <span className="puzzle-category-label">Themes</span>
        {sortPuzzleThemes(puzzle.themes).map((theme) => <span className="puzzle-category-tag" key={theme}>{formatPuzzleCategory(theme)}</span>)}
        {puzzle.openingTags.length > 0 && <>
          <span className="puzzle-category-label">Opening</span>
          {puzzle.openingTags.map((tag) => <span className="puzzle-category-tag" key={tag}>{formatPuzzleCategory(tag)}</span>)}
        </>}
      </div>
      <div className="puzzle-source-meta">
        <span>Rating deviation ±{puzzle.ratingDeviation}</span>
        <span>Popularity {puzzle.popularity}</span>
        <span>{puzzle.nbPlays.toLocaleString()} plays</span>
        {puzzle.dailyDate !== undefined && <span>Daily · {new Date(puzzle.dailyDate).toLocaleDateString()}</span>}
        <a href={puzzle.gameUrl} target="_blank" rel="noreferrer">Source game ↗</a>
      </div>
      <div className={`puzzle-feedback${feedback ? ` ${feedback}` : ''}`} role="status" aria-live="polite">
        {feedback === 'wrong' && (countedMistake ? 'Not that move. Try again.' : 'Try the expected move. No mistake counted for this side.')}
        {feedback === 'correct' && 'Good. Keep going.'}
        {feedback === 'solved' && 'Puzzle solved'}
        {feedback === 'failed' && 'Puzzle not solved. Click a move below to review the solution.'}
        {!feedback && autoPlaying && 'Opponent is making a move…'}
        {!feedback && !autoPlaying && `Find the best move for ${playBothSides ? (frame.turn === 'white' ? 'White' : 'Black') : (startedColor === 'white' ? 'White' : 'Black')}`}
      </div>
      <ChessBoard
        fen={frame.fen}
        turnColor={frame.turn}
        orientation={startedColor}
        lastMove={frame.lastMove}
        destinations={frame.destinations}
        movable={boardIsActive && feedback !== 'wrong'}
        positionKey={resetKey}
        onMove={handleMove}
      />
      {hint && feedback !== 'failed' && <p className="puzzle-hint" role="status">{hint}</p>}
      <div className="puzzle-solving-actions">
        <button type="button" className={`puzzle-mode-toggle${playBothSides ? ' active' : ''}`} aria-pressed={playBothSides} onClick={() => setPlayBothSides((enabled) => !enabled)} disabled={feedback === 'solved' || feedback === 'failed'}>
          {playBothSides ? '✓ ' : ''}Play both sides
        </button>
        <button type="button" className="puzzle-hint-button" onClick={() => setHintLevel((level) => Math.min(level + 1, 2))} disabled={hintLevel >= 2 || moveIndex >= moves.length || autoPlaying || feedback === 'wrong' || feedback === 'solved' || feedback === 'failed'}>
          {hintLabel}
        </button>
        {(feedback === null || feedback === 'correct' || feedback === 'wrong') && onFailed && <button type="button" className="puzzle-give-up" onClick={reportFailed}>Give up</button>}
      </div>
      {feedback === 'failed' && (
        <section className="puzzle-solution" aria-label="Puzzle solution">
          <div className="puzzle-solution-heading">
            <strong>Solution PGN</strong>
            <span>Click a move to inspect the position</span>
          </div>
          <div className="puzzle-solution-notation">
            <button type="button" className={solutionFrameIndex === 0 ? 'selected' : ''} onClick={() => setSolutionFrameIndex(0)}>Start</button>
            {moves.map((move, index) => {
              const setup = parseFen(frames[index].fen).unwrap();
              const prefix = `${setup.fullmoves}${setup.turn === 'white' ? '.' : '...'}`;
              return (
                <span className="puzzle-notation-move" key={`${makeUci(move)}-${index}`}>
                  <small>{prefix}</small>
                  <button type="button" className={solutionFrameIndex === index + 1 ? 'selected' : ''} aria-current={solutionFrameIndex === index + 1 ? 'step' : undefined} onClick={() => setSolutionFrameIndex(index + 1)}>{sanMoves[index]}</button>
                </span>
              );
            })}
          </div>
          {solutionFrameIndex !== null && <button type="button" className="puzzle-solution-return" onClick={() => setSolutionFrameIndex(null)}>Return to puzzle position</button>}
        </section>
      )}
      <div className="puzzle-session-footer">
        <div className="puzzle-stat"><span>Time</span><strong>{formatTime(elapsedMs)}</strong></div>
        <div className="puzzle-stat"><span>Mistakes</span><strong>{mistakes}</strong></div>
      </div>
      {feedback === 'solved' && onGradeChange && reviewGrade !== undefined && <div className="review-grade-picker" role="group" aria-label="Rate this review"><span>Rate this review</span><div>{[
        { value: Rating.Again, label: 'Again' },
        { value: Rating.Hard, label: 'Hard' },
        { value: Rating.Good, label: 'Good' },
        { value: Rating.Easy, label: 'Easy' },
      ].map((option) => <button key={option.value} disabled={!canContinue} className={reviewGrade === option.value ? 'selected' : ''} aria-pressed={reviewGrade === option.value} onClick={() => onGradeChange(option.value)}>{option.label}</button>)}</div></div>}
      {(feedback === 'solved' || feedback === 'failed') && <button className="primary-button puzzle-next" onClick={onNext} disabled={!canContinue}>{canContinue ? nextLabel : 'Saving review…'}<span>›</span></button>}
      {onViewInAnalysis && <button type="button" className="secondary-button puzzle-analysis-button" onClick={() => onViewInAnalysis(frames[1].fen)}>View in analysis</button>}
    </section>
  );
}