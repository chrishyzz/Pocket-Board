import type { Color } from 'chessops/types';
import { lazy, Suspense, useEffect, useState } from 'react';
import BottomTabs, { type AppTab } from './components/BottomTabs';
import AnalysisView from './components/AnalysisView';
import DailyView from './components/DailyView';
import PuzzlesView, { type PuzzleSection } from './components/PuzzlesView';
import StudyView from './components/StudyView';
import { db, type PuzzleRecord } from './db';
import { ensurePuzzleCatalog } from './puzzleData';

const SparringView = lazy(() => import('./components/SparringView'));

interface AnalysisPosition {
  fen: string;
  title: string;
}

type LibrarySection = 'studies' | 'analysis';

const tabLabels: Record<AppTab, string> = { today: 'Today', puzzles: 'Puzzles', spar: 'Spar', library: 'Library' };

export default function App() {
  const [tab, setTab] = useState<AppTab>('today');
  // Goes up when Today is tapped while already open, which takes it back to its first screen.
  const [todayTaps, setTodayTaps] = useState(0);
  const [previousTab, setPreviousTab] = useState<AppTab | null>(null);
  const [librarySection, setLibrarySection] = useState<LibrarySection>('studies');
  const [choosingStudyPosition, setChoosingStudyPosition] = useState(false);
  const [sparringPosition, setSparringPosition] = useState<{ fen: string; title: string; color?: Color } | null>(null);
  const [section, setSection] = useState<PuzzleSection>('solve');
  const [analysisPosition, setAnalysisPosition] = useState<AnalysisPosition | null>(null);
  const [puzzles, setPuzzles] = useState<PuzzleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  function navigateToTab(nextTab: AppTab) {
    if (nextTab === tab) {
      if (tab === 'today') setTodayTaps((count) => count + 1);
      return;
    }
    setPreviousTab(tab);
    setTab(nextTab);
    if (tab === 'library') setChoosingStudyPosition(false);
  }

  function goBack() {
    if (!previousTab) return;
    setTab(previousTab);
    setPreviousTab(null);
    if (tab === 'library') setChoosingStudyPosition(false);
    if (previousTab === 'puzzles') setAnalysisPosition(null);
  }

  function sparFrom(fen: string, title: string, color?: Color) {
    setSparringPosition({ fen, title, color });
    setChoosingStudyPosition(false);
    setPreviousTab(tab);
    setTab('spar');
  }

  useEffect(() => {
    void navigator.storage?.persist?.();
    void ensurePuzzleCatalog()
      .then(async () => setPuzzles(await db.puzzles.toArray()))
      .catch((reason: unknown) => setLoadError(reason instanceof Error ? reason.message : 'Puzzle catalog could not be opened.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className={`app-shell${tab === 'library' || tab === 'spar' ? ' analysis-app-shell' : ''}`}>
      <div className="topline"><span className="brand-mark">PB</span><span>POCKET BOARD</span><span className="offline-indicator"><i /> OFFLINE</span></div>
      {previousTab && tab !== 'today' && <div className="app-back-row">
        <button type="button" className="app-back-button" onClick={goBack}>‹ Back to {tabLabels[previousTab]}</button>
      </div>}
      <div hidden={tab !== 'today'}>
        <DailyView
          active={tab === 'today'}
          homeSignal={todayTaps}
          onOpenPuzzles={() => navigateToTab('puzzles')}
          onOpenSpar={() => navigateToTab('spar')}
          onOpenLibrary={() => { setLibrarySection('studies'); navigateToTab('library'); }}
          onSpar={sparFrom}
        />
      </div>
      <div hidden={tab !== 'puzzles'}>
        {loading ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p>Preparing positions on this device…</p></main>
          : loadError ? <main className="screen catalog-loading"><p className="eyebrow">LOCAL PUZZLE LIBRARY</p><h1>Puzzles</h1><p className="error-message" role="alert">{loadError}</p></main>
            : <PuzzlesView
              puzzles={puzzles}
              section={section}
              onSectionChange={setSection}
              onViewInAnalysis={(puzzle) => {
                setPreviousTab('puzzles');
                setAnalysisPosition({ fen: puzzle.fen, title: `Puzzle ${puzzle.id}` });
                setLibrarySection('analysis');
                setTab('library');
              }}
            />}
      </div>
      {(tab === 'spar' || choosingStudyPosition) && <div hidden={tab !== 'spar'}>
        <Suspense fallback={<main className="screen"><p className="muted-copy">Loading Sparring…</p></main>}>
          <SparringView
            studyPosition={sparringPosition}
            onChooseFromStudies={() => {
              setChoosingStudyPosition(true);
              setLibrarySection('studies');
              navigateToTab('library');
            }}
          />
        </Suspense>
      </div>}
      {tab === 'library' && <>
        {!choosingStudyPosition && <nav className="analysis-mode-tabs" aria-label="Library sections">
          <button type="button" className={librarySection === 'studies' ? 'active' : ''} aria-pressed={librarySection === 'studies'} onClick={() => setLibrarySection('studies')}>Studies</button>
          <button type="button" className={librarySection === 'analysis' ? 'active' : ''} aria-pressed={librarySection === 'analysis'} onClick={() => setLibrarySection('analysis')}>Analysis board</button>
        </nav>}
        {librarySection === 'studies'
          ? <StudyView onChooseSparringPosition={choosingStudyPosition ? sparFrom : undefined} />
          : <AnalysisView initialPosition={analysisPosition} />}
      </>}
      <BottomTabs active={tab} onChange={navigateToTab} />
    </div>
  );
}
