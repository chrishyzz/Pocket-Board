import type { PuzzleRecord } from '../db';
import PuzzleSolveView from './PuzzleSolveView';
import WoodpeckerView from './WoodpeckerView';

export type PuzzleSection = 'solve' | 'woodpecker';

interface PuzzlesViewProps {
  puzzles: PuzzleRecord[];
  section: PuzzleSection;
  onSectionChange: (section: PuzzleSection) => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

export default function PuzzlesView({ puzzles, section, onSectionChange, onViewInAnalysis }: PuzzlesViewProps) {
  return (
    <main className="screen puzzles-screen">
      <header className="screen-heading puzzle-heading">
        <div><p className="eyebrow">TACTICAL PRACTICE</p><h1>Puzzles</h1></div>
      </header>
      <div className="puzzle-segmented" role="tablist" aria-label="Puzzle practice mode">
        <button role="tab" aria-selected={section === 'solve'} className={section === 'solve' ? 'active' : ''} onClick={() => onSectionChange('solve')}>Solve</button>
        <button role="tab" aria-selected={section === 'woodpecker'} className={section === 'woodpecker' ? 'active' : ''} onClick={() => onSectionChange('woodpecker')}>Woodpecker</button>
      </div>
      {section === 'solve' ? <PuzzleSolveView puzzles={puzzles} onViewInAnalysis={onViewInAnalysis} /> : <WoodpeckerView puzzles={puzzles} onViewInAnalysis={onViewInAnalysis} />}
    </main>
  );
}