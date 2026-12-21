import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import type { Color, Move } from 'chessops/types';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PuzzleRecord } from '../db';
import { Rating } from 'ts-fsrs';
import type { PuzzleReviewGrade } from '../lib/puzzleReviews';
import { formatPuzzleCategory, sortPuzzleThemes } from '../lib/puzzleCategories';
import ChessBoard from './ChessBoard';
import MoveLine from './MoveLine';
import { MoreMenu, type SheetAction } from './Sheet';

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
  backLabel: string;
  onBack: () => void;
  /** Where this puzzle sits in a set or a review, shown at the top. */
  progress?: string;
  /** Beside the title until the puzzle is finished. */
  detail?: string;
  solvedTitle?: string;
  /** Shown once the puzzle is finished. */
  note?: ReactNode;
  menuActions?: SheetAction[];
  menuNote?: string;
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

export default function PuzzleSolver({ puzzle, backLabel, onBack, progress, detail, solvedTitle = 'Solved', note, menuActions = [], menuNote, nextLabel, canContinue = true, onSolved, onFailed, reviewGrade, onGradeChange, onMistake, onNext, onViewInAnalysis }: PuzzleSolverProps) {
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
    return <main className="screen stack puzzle-session"><button type="button" className="back-link" onClick={onBack}>‹ {backLabel}</button><h1>Couldn’t start puzzle</h1><p className="error-message" role="alert">{parsed.error}</p></main>;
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
    ? hintLevel === 1 ? `Move the piece on ${expectedUci.slice(0, 2)}.` : `${expectedUci.slice(0, 2)} to ${expectedUci.slice(2, 4)}.`
    : '';
  const finished = feedback === 'solved' || feedback === 'failed';
  const boardIsActive = !finished && solutionFrameIndex === null && !autoPlaying;
  const sideToFind = (playBothSides ? frame.turn : startedColor) === 'white' ? 'White' : 'Black';
  const status = feedback === 'wrong' ? (countedMistake ? 'Not that move. Try again.' : 'That isn’t the reply. Try again, it doesn’t count.')
    : feedback === 'correct' ? 'Good. Keep going.'
      : hint;
  const time = formatTime(elapsedMs);
  const summary = mistakes ? `${time}, ${mistakes} ${mistakes === 1 ? 'mistake' : 'mistakes'}` : `${time}, no mistakes`;
  const details = [`Rated ${puzzle.rating}`, ...sortPuzzleThemes(puzzle.themes).map((theme) => formatPuzzleCategory(theme).toLowerCase()), ...puzzle.openingTags.map(formatPuzzleCategory)].join(', ');

  return (
    <main className="screen stack puzzle-session">
      <div className="screen-top">
        <button type="button" className="back-link" onClick={onBack}>‹ {backLabel}</button>
        {progress && <span>{progress}</span>}
        {!finished && <MoreMenu title="This puzzle" note={menuNote} actions={[
          { label: playBothSides ? 'Stop playing both sides' : 'Play both sides', detail: playBothSides ? 'The replies play themselves' : 'Find the replies as well', onSelect: () => setPlayBothSides((enabled) => !enabled) },
          ...(onViewInAnalysis ? [{ label: 'Open in analysis', onSelect: () => onViewInAnalysis(frames[1].fen) }] : []),
          ...menuActions,
        ]} />}
      </div>
      <header className="title-row">
        <h1>{feedback === 'solved' ? solvedTitle : feedback === 'failed' ? 'The solution' : `${sideToFind} to move`}</h1>
        <span>{feedback === 'solved' ? summary : !finished && detail}</span>
      </header>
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
      {!finished && <>
        <p className={`status-line${feedback === 'wrong' ? ' wrong' : ''}`} role="status">{status}</p>
        <div className={onFailed ? 'button-pair' : 'stack'}>
          <button type="button" className="secondary-button" onClick={() => setHintLevel((level) => Math.min(level + 1, 2))} disabled={hintLevel >= 2 || moveIndex >= moves.length || autoPlaying || feedback === 'wrong'}>{hintLevel === 0 ? 'Hint' : 'Show the move'}</button>
          {onFailed && <button type="button" className="secondary-button" onClick={reportFailed}>Show solution</button>}
        </div>
      </>}
      {finished && <>
        <MoveLine startFen={frames[0].fen} moves={sanMoves.map((san) => ({ san }))} step={solutionFrameIndex ?? moveIndex} onSelect={setSolutionFrameIndex} />
        {feedback === 'solved' && onGradeChange && reviewGrade !== undefined && <div className="field" role="group" aria-label="How was it?"><span>How was it?</span><div className="choice-row four">{[
          { value: Rating.Again, label: 'Again' },
          { value: Rating.Hard, label: 'Hard' },
          { value: Rating.Good, label: 'Good' },
          { value: Rating.Easy, label: 'Easy' },
        ].map((option) => <button type="button" key={option.value} disabled={!canContinue} className={reviewGrade === option.value ? 'active' : ''} aria-pressed={reviewGrade === option.value} onClick={() => onGradeChange(option.value)}>{option.label}</button>)}</div></div>}
        {note && <p className="note" role="status">{note}</p>}
        <div className={onViewInAnalysis ? 'button-pair with-main' : 'stack'}>
          {onViewInAnalysis && <button type="button" className="secondary-button" onClick={() => onViewInAnalysis(frames[1].fen)}>Analyse</button>}
          <button type="button" className="primary-button" onClick={onNext} disabled={!canContinue}>{canContinue ? nextLabel : 'Saving…'}</button>
        </div>
        <div className="puzzle-details">
          <span>{details}</span>
          <a href={puzzle.gameUrl} target="_blank" rel="noreferrer">Game ↗</a>
        </div>
        {puzzle.dailyDate !== undefined && <p className="note">Daily puzzle, {new Date(puzzle.dailyDate).toLocaleDateString()}</p>}
      </>}
    </main>
  );
}
