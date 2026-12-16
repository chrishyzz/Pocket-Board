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
  const [previousTab, setPreviousTab] = useState<AppTab | null>(null);
  const [analysisMode, setAnalysisMode] = useState<'analysis' | 'sparring'>('analysis');
  const [choosingStudyPosition, setChoosingStudyPosition] = useState(false);
  const [studyPosition, setStudyPosition] = useState<{ fen: string; title: string } | null>(null);
  const [section, setSection] = useState<PuzzleSection>('solve');
  const [analysisPosition, setAnalysisPosition] = useState<AnalysisPosition | null>(null);
  const [puzzles, setPuzzles] = useState<PuzzleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const showPuzzleView = tab === 'puzzles' || (tab === 'analysis' && analysisPosition !== null);
  const tabLabels: Record<AppTab, string> = { puzzles: 'Puzzles', study: 'Study', analysis: 'Analysis' };

  function navigateToTab(nextTab: AppTab) {
    if (nextTab === tab) return;
    setPreviousTab(tab);
    setTab(nextTab);
    if (tab === 'study' && choosingStudyPosition) setChoosingStudyPosition(false);
  }

  function goBack() {
    if (!previousTab) return;
    setTab(previousTab);
    setPreviousTab(null);
    if (tab === 'study' && choosingStudyPosition) setChoosingStudyPosition(false);
    if (previousTab === 'puzzles') setAnalysisPosition(null);
  }

  function choosePositionFromStudy(fen: string, title: string) {
    setStudyPosition({ fen, title });
    setChoosingStudyPosition(false);
    setPreviousTab('study');
    setAnalysisMode('sparring');
    setTab('analysis');
  }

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
      {previousTab && <div className="app-back-row">
        <button type="button" className="app-back-button" onClick={goBack}>‹ Back to {tabLabels[previousTab]}</button>
      </div>}
      <div hidden={!showPuzzleView}>
        {loading ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p>Preparing positions on this device…</p></main>
          : loadError ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p className="error-message" role="alert">{loadError}</p></main>
            : <PuzzlesView
              puzzles={puzzles}
              section={section}
              onSectionChange={setSection}
              onViewInAnalysis={(puzzle) => {
                setPreviousTab('puzzles');
                setAnalysisPosition({ fen: puzzle.fen, title: `Puzzle ${puzzle.id}` });
                setAnalysisMode('analysis');
                setTab('analysis');
              }}
            />}
      </div>
      {tab === 'study' && <StudyView onChooseSparringPosition={choosingStudyPosition ? choosePositionFromStudy : undefined} />}
      {(tab === 'analysis' || choosingStudyPosition) && <div hidden={tab !== 'analysis'}>
        <AnalysisView
          initialPosition={analysisPosition}
          mode={analysisMode}
          onModeChange={setAnalysisMode}
          studyPosition={studyPosition}
          onChooseFromStudies={() => {
            setChoosingStudyPosition(true);
            navigateToTab('study');
          }}
        />
      </div>}
      <BottomTabs active={tab} onChange={navigateToTab} />
    </div>
  );
}