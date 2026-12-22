import { useRef, useState } from 'react';
import type { DailyPuzzle, PuzzleRecord } from '../db';
import { recordDailyPuzzle } from '../lib/dailyPuzzles';
import PuzzleSolver from './PuzzleSolver';

export interface OpenDailyPuzzle {
  item: DailyPuzzle;
  puzzle: PuzzleRecord;
}

interface DailyPuzzlesViewProps {
  /** The ones still to do. */
  puzzles: OpenDailyPuzzle[];
  doneBefore: number;
  onBack: () => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

function describe({ source, missedAt }: DailyPuzzle) {
  if (source === 'woodpecker') return 'Woodpecker';
  if (source === 'new') return 'New';
  return missedAt ? `Missed ${new Date(missedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : 'Missed';
}

export default function DailyPuzzlesView({ puzzles, doneBefore, onBack, onViewInAnalysis }: DailyPuzzlesViewProps) {
  const [index, setIndex] = useState(0);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState('');
  const recording = useRef(false);
  const { item, puzzle } = puzzles[index];
  const isLast = index === puzzles.length - 1;

  async function finish(solved: boolean, result: { timeMs: number; mistakes: number }) {
    if (recording.current) return;
    recording.current = true;
    try {
      setNote(await recordDailyPuzzle(item, solved, result));
    } catch (reason) {
      setNote(reason instanceof Error ? `Could not save this result: ${reason.message}` : 'Could not save this result.');
    }
    setSaved(true);
  }

  function next() {
    if (isLast) return onBack();
    recording.current = false;
    setSaved(false);
    setNote('');
    setIndex(index + 1);
  }

  return <PuzzleSolver
    key={puzzle.id}
    puzzle={puzzle}
    backLabel="Today"
    onBack={onBack}
    progress={`${doneBefore + index + 1} of ${doneBefore + puzzles.length}`}
    detail={describe(item)}
    note={note}
    nextLabel={isLast ? 'Finish' : 'Next puzzle'}
    canContinue={saved}
    onSolved={(result) => void finish(true, result)}
    // A Woodpecker puzzle is always played to the end, as it is on the Puzzles tab.
    onFailed={item.source === 'woodpecker' ? undefined : (result) => void finish(false, result)}
    onNext={next}
    onViewInAnalysis={(fen) => onViewInAnalysis({ ...puzzle, fen })}
  />;
}
