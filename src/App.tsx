import type { Color } from 'chessops/types';
import { lazy, Suspense, useEffect, useState } from 'react';
import BottomTabs, { type AppTab } from './components/BottomTabs';
import AnalysisView from './components/AnalysisView';
import DailyView from './components/DailyView';
import PuzzlesView from './components/PuzzlesView';
import StudyView, { type LibraryTool } from './components/StudyView';
import { db, type PuzzleRecord } from './db';
import { ensurePuzzleCatalog } from './puzzleData';

const SparringView = lazy(() => import('./components/SparringView'));

interface OpenTool {
  tool: LibraryTool;
  position?: { fen: string; title: string };
}

const tabLabels: Record<AppTab, string> = { today: 'Today', puzzles: 'Puzzles', spar: 'Spar', library: 'Library' };

export default function App() {
  const [tab, setTab] = useState<AppTab>('today');
  // Each goes up when its tab is tapped while already open, which takes it back to its first screen.
  const [homeTaps, setHomeTaps] = useState<Record<AppTab, number>>({ today: 0, puzzles: 0, spar: 0, library: 0 });
  /** The tab a button came from, so the screen it opened can lead back there. Tapping a tab clears it. */
  const [cameFrom, setCameFrom] = useState<AppTab | null>(null);
  const [openTool, setOpenTool] = useState<OpenTool | null>(null);
  const [choosingStudyPosition, setChoosingStudyPosition] = useState(false);
  const [sparringPosition, setSparringPosition] = useState<{ fen: string; title: string; color?: Color } | null>(null);
  const [puzzles, setPuzzles] = useState<PuzzleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  function changeTab(nextTab: AppTab, from: AppTab | null) {
    setCameFrom(from);
    setChoosingStudyPosition(false);
    if (nextTab === 'library') setOpenTool(null);
    setTab(nextTab);
    window.scrollTo(0, 0);
  }

  function tapTab(nextTab: AppTab) {
    if (nextTab === tab) setHomeTaps((taps) => ({ ...taps, [tab]: taps[tab] + 1 }));
    // Spar can be in the middle of a game, so it keeps its way back.
    if (nextTab !== tab || tab !== 'spar') changeTab(nextTab, null);
  }

  function goBack() {
    if (!cameFrom) return;
    // The Library stays as it was left, down to the position on the board.
    setCameFrom(null);
    setTab(cameFrom);
    window.scrollTo(0, 0);
  }

  function sparFrom(fen: string, title: string, color?: Color) {
    setSparringPosition({ fen, title, color });
    changeTab('spar', choosingStudyPosition ? null : tab);
  }

  function analysePuzzle(puzzle: PuzzleRecord) {
    changeTab('library', tab);
    setOpenTool({ tool: 'board', position: { fen: puzzle.fen, title: `Puzzle ${puzzle.id}` } });
  }

  useEffect(() => {
    void navigator.storage?.persist?.();
    void ensurePuzzleCatalog()
      .then(async () => setPuzzles(await db.puzzles.toArray()))
      .catch((reason: unknown) => setLoadError(reason instanceof Error ? reason.message : 'Puzzle catalog could not be opened.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="app-shell">
      <div hidden={tab !== 'today'}>
        <DailyView
          active={tab === 'today'}
          homeSignal={homeTaps.today}
          onOpenPuzzles={() => changeTab('puzzles', null)}
          onOpenSpar={() => changeTab('spar', null)}
          onOpenLibrary={() => changeTab('library', null)}
          onSpar={sparFrom}
          onViewInAnalysis={analysePuzzle}
        />
      </div>
      <div hidden={tab !== 'puzzles'}>
        {loading || loadError ? <main className="screen stack"><h1>Puzzles</h1>{loadError ? <p className="error-message" role="alert">{loadError}</p> : <p className="lead">Getting the puzzles ready…</p>}</main>
          : <PuzzlesView puzzles={puzzles} active={tab === 'puzzles'} homeSignal={homeTaps.puzzles} onViewInAnalysis={analysePuzzle} />}
      </div>
      {(tab === 'spar' || choosingStudyPosition) && <div hidden={tab !== 'spar'}>
        <Suspense fallback={<main className="screen"><h1>Spar</h1></main>}>
          <SparringView
            studyPosition={sparringPosition}
            homeSignal={homeTaps.spar}
            back={cameFrom ? { label: tabLabels[cameFrom], onBack: goBack } : undefined}
            onChooseFromStudies={() => {
              changeTab('library', null);
              setChoosingStudyPosition(true);
            }}
          />
        </Suspense>
      </div>}
      {(tab === 'library' || cameFrom === 'library') && <div hidden={tab !== 'library'}>{openTool
        ? <AnalysisView
          start={openTool.tool}
          initialPosition={openTool.position}
          exitLabel={tab === 'library' && cameFrom ? tabLabels[cameFrom] : 'Library'}
          onExit={() => cameFrom ? goBack() : setOpenTool(null)}
          onSpar={sparFrom}
        />
        : <StudyView
          active={tab === 'library'}
          homeSignal={homeTaps.library}
          backToSpar={choosingStudyPosition ? () => changeTab('spar', null) : undefined}
          onSpar={sparFrom}
          onOpenTool={(tool) => setOpenTool({ tool })}
        />}</div>}
      <BottomTabs active={tab} onChange={tapTab} />
    </div>
  );
}
