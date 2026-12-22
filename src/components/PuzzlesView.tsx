import { useEffect, useState } from 'react';
import type { PuzzleRecord } from '../db';
import PuzzleSolveView from './PuzzleSolveView';
import WoodpeckerView from './WoodpeckerView';

export type PuzzleMode = 'home' | 'solve' | 'woodpecker';

interface PuzzlesViewProps {
  puzzles: PuzzleRecord[];
  active: boolean;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

/** The first screen is shared: Solve at the top and the Woodpecker sets under it. */
export default function PuzzlesView({ puzzles, active, homeSignal, onViewInAnalysis }: PuzzlesViewProps) {
  const [mode, setMode] = useState<PuzzleMode>('home');
  const home = mode === 'home';

  useEffect(() => { if (homeSignal) setMode('home'); }, [homeSignal]);
  useEffect(() => { if (active) window.scrollTo(0, 0); }, [mode]);

  return (
    <div className={home ? 'screen stack' : undefined} role={home ? 'main' : undefined}>
      {home && <h1>Puzzles</h1>}
      <PuzzleSolveView puzzles={puzzles} mode={mode} active={active} onModeChange={setMode} onViewInAnalysis={onViewInAnalysis} />
      <WoodpeckerView puzzles={puzzles} mode={mode} active={active} homeSignal={homeSignal} onModeChange={setMode} onViewInAnalysis={onViewInAnalysis} />
    </div>
  );
}
