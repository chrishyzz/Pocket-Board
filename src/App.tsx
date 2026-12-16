import { useEffect, useState } from 'react';
import BottomTabs, { type AppTab } from './components/BottomTabs';
import AnalysisView from './components/AnalysisView';
import PuzzlesView, { type PuzzleSection } from './components/PuzzlesView';
import StudyView from './components/StudyView';
import { db, type PuzzleRecord } from './db';
import { ensurePuzzleCatalog } from './puzzleData';

interface AnalysisPosition {
  fen: string;
  title: string;
}

export default function App() {
  const [tab, setTab] = useState<AppTab>('puzzles');
  const [section, setSection] = useState<PuzzleSection>('solve');
  const [analysisPosition, setAnalysisPosition] = useState<AnalysisPosition | null>(null);
  const [puzzles, setPuzzles] = useState<PuzzleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const showPuzzleView = tab === 'puzzles' || (tab === 'analysis' && analysisPosition !== null);

  useEffect(() => {
    void navigator.storage?.persist?.();
    void ensurePuzzleCatalog()
      .then(async () => setPuzzles(await db.puzzles.toArray()))
      .catch((reason: unknown) => setLoadError(reason instanceof Error ? reason.message : 'Puzzle catalog could not be opened.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className={`app-shell${tab !== 'puzzles' ? ' analysis-app-shell' : ''}`}>
      <div className="topline"><span className="brand-mark">PB</span><span>POCKET BOARD</span><span className="offline-indicator"><i /> OFFLINE</span></div>
      <div hidden={!showPuzzleView}>
        {loading ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p>Preparing positions on this device…</p></main>
          : loadError ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p className="error-message" role="alert">{loadError}</p></main>
            : <PuzzlesView
              puzzles={puzzles}
              section={section}
              onSectionChange={setSection}
              onViewInAnalysis={(puzzle) => {
                setAnalysisPosition({ fen: puzzle.fen, title: `Puzzle ${puzzle.id}` });
                setTab('analysis');
              }}
            />}
      </div>
      {tab === 'study' ? <StudyView /> : tab === 'analysis' && <>
        {analysisPosition && <button
          type="button"
          className="back-link puzzle-analysis-return"
          onClick={() => {
            setAnalysisPosition(null);
            setTab('puzzles');
          }}
        >‹ Back to puzzle</button>}
        <AnalysisView initialPosition={analysisPosition} />
      </>}
      <BottomTabs active={tab} onChange={(nextTab) => {
        if (nextTab !== 'analysis') setAnalysisPosition(null);
        setTab(nextTab);
      }} />
    </div>
  );
}