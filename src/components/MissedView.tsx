import { useRef, useState } from 'react';
import type { PuzzleRecord } from '../db';
import { recordMissedAttempt, type MissedPuzzle } from '../lib/missedPuzzles';
import PuzzleSolver from './PuzzleSolver';

interface MissedViewProps {
  puzzles: MissedPuzzle[];
  onBack: () => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

/** Another go at puzzles that were missed before. */
export default function MissedView({ puzzles, onBack, onViewInAnalysis }: MissedViewProps) {
  const [index, setIndex] = useState(0);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState('');
  const recording = useRef(false);
  const { puzzle, missedAt } = puzzles[index];
  const isLast = index === puzzles.length - 1;

  async function finish(solved: boolean, result: { timeMs: number; mistakes: number }) {
    if (recording.current) return;
    recording.current = true;
    try {
      await recordMissedAttempt(puzzle.id, solved, result);
      setNote(solved && !result.mistakes
        ? 'This one won’t come back here unless you miss it again.'
        : 'This one will come back another day.');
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
    progress={`${index + 1} of ${puzzles.length}`}
    detail={`Missed ${missedAt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`}
    note={note}
    nextLabel={isLast ? 'Finish' : 'Next puzzle'}
    canContinue={saved}
    onSolved={(result) => void finish(true, result)}
    onFailed={(result) => void finish(false, result)}
    onNext={next}
    onViewInAnalysis={(fen) => onViewInAnalysis({ ...puzzle, fen })}
  />;
}
