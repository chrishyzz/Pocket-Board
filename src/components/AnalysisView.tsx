import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { INITIAL_FEN } from 'chessops/fen';
import { db, type StoredGame } from '../db';
import { splitPgnGames } from '../pgn';
import AnalysisBoardView from './AnalysisBoardView';
import FreeBoardView from './FreeBoardView';
import GamesView from './GamesView';
import SettingsPanel from './SettingsPanel';

const SparringView = lazy(() => import('./SparringView'));

interface InitialAnalysisPosition {
  fen: string;
  title: string;
}

function makeStartingGame(initialPosition?: InitialAnalysisPosition | null): StoredGame {
  const headers: Record<string, string> = {
    Event: initialPosition?.title || 'Analysis',
    White: 'White',
    Black: 'Black',
    Result: '*',
  };
  if (initialPosition) {
    headers.SetUp = '1';
    headers.FEN = initialPosition.fen;
  }
  const pgnHeaders = Object.entries(headers).map(([name, value]) =>
    `[${name} "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`,
  ).join('\n');
  const pgn = `${pgnHeaders}\n\n*`;
  return {
    pgn,
    headers,
    white: headers.White,
    black: headers.Black,
    result: headers.Result,
    event: headers.Event,
    date: '',
    importedAt: Date.now(),
  };
}

interface AnalysisViewProps {
  initialPosition?: InitialAnalysisPosition | null;
  mode: 'analysis' | 'sparring';
  onModeChange: (mode: 'analysis' | 'sparring') => void;
  studyPosition: { fen: string; title: string } | null;
  onChooseFromStudies: () => void;
}

function AnalysisWorkspace({ initialPosition }: Pick<AnalysisViewProps, 'initialPosition'>) {
  const [games, setGames] = useState<StoredGame[]>([]);
  const [selectedGame, setSelectedGame] = useState<StoredGame>(() => makeStartingGame(initialPosition));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [gamesOpen, setGamesOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupFen, setSetupFen] = useState(initialPosition?.fen || INITIAL_FEN);
  const [sessionKey, setSessionKey] = useState(0);
  const [engineInitiallyEnabled] = useState(false);

  const refreshGames = useCallback(async () => {
    setGames(await db.games.orderBy('importedAt').reverse().toArray());
  }, []);

  useEffect(() => {
    void refreshGames();
  }, [refreshGames]);

  async function importPgn(text: string) {
    const imported = splitPgnGames(text);
    if (imported.length) {
      await db.games.bulkAdd(imported);
      await refreshGames();
    }
    return imported.length;
  }

  async function deleteGame(id: number) {
    await db.games.delete(id);
    await refreshGames();
  }

  if (settingsOpen) {
    return <SettingsPanel games={games} onClose={() => setSettingsOpen(false)} onRestored={refreshGames} />;
  }

  if (setupOpen) {
    return <FreeBoardView onCancel={() => setSetupOpen(false)} onAnalyze={(game) => {
      setSelectedGame(game);
      setSessionKey((key) => key + 1);
      setSetupOpen(false);
    }} initialFen={setupFen} />;
  }

  if (gamesOpen) {
    return (
      <GamesView
        games={games}
        onImport={importPgn}
        onOpen={(game) => {
          setSelectedGame(game);
          setSessionKey((key) => key + 1);
          setGamesOpen(false);
        }}
        onDelete={(id) => void deleteGame(id)}
        onSettings={() => setSettingsOpen(true)}
        onFreeBoard={() => { setSetupFen(INITIAL_FEN); setGamesOpen(false); setSetupOpen(true); }}
        onBack={() => setGamesOpen(false)}
      />
    );
  }

  return <AnalysisBoardView
    key={sessionKey}
    game={selectedGame}
    initialEngineEnabled={engineInitiallyEnabled}
    onBack={() => setGamesOpen(true)}
    onOpenGames={() => { void refreshGames(); setGamesOpen(true); }}
    onSetupPosition={(fen) => { setSetupFen(fen); setSetupOpen(true); }}
    onGameChange={setSelectedGame}
  />;
}

export default function AnalysisView({ initialPosition, mode, onModeChange, studyPosition, onChooseFromStudies }: AnalysisViewProps) {
  return (
    <>
      <nav className="analysis-mode-tabs" aria-label="Analysis tools">
        <button type="button" className={mode === 'analysis' ? 'active' : ''} aria-pressed={mode === 'analysis'} onClick={() => onModeChange('analysis')}>Analysis</button>
        <button type="button" className={mode === 'sparring' ? 'active' : ''} aria-pressed={mode === 'sparring'} onClick={() => onModeChange('sparring')}>Sparring</button>
      </nav>
      {mode === 'analysis'
        ? <AnalysisWorkspace initialPosition={initialPosition} />
        : <Suspense fallback={<main className="screen"><p className="muted-copy">Loading Sparring…</p></main>}><SparringView studyPosition={studyPosition} onChooseFromStudies={onChooseFromStudies} /></Suspense>}
    </>
  );
}