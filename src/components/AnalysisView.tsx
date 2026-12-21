import { useCallback, useEffect, useState } from 'react';
import { INITIAL_FEN } from 'chessops/fen';
import type { Color } from 'chessops/types';
import { db, type StoredGame } from '../db';
import { splitPgnGames } from '../pgn';
import AnalysisBoardView from './AnalysisBoardView';
import FreeBoardView from './FreeBoardView';
import GamesView from './GamesView';
import SettingsPanel from './SettingsPanel';
import type { LibraryTool } from './StudyView';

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
  /** Which screen to open on. */
  start: LibraryTool;
  initialPosition?: InitialAnalysisPosition | null;
  exitLabel: string;
  onExit: () => void;
  onSpar: (fen: string, title: string, color: Color) => void;
}

/** Boards and games that aren't part of a study. */
export default function AnalysisView({ start, initialPosition, exitLabel, onExit, onSpar }: AnalysisViewProps) {
  const [screen, setScreen] = useState<LibraryTool>(start);
  const [games, setGames] = useState<StoredGame[]>([]);
  const [selectedGame, setSelectedGame] = useState<StoredGame>(() => makeStartingGame(initialPosition));
  const [setupFen, setSetupFen] = useState(INITIAL_FEN);
  const [sessionKey, setSessionKey] = useState(0);

  const refreshGames = useCallback(async () => {
    setGames(await db.games.orderBy('importedAt').reverse().toArray());
  }, []);

  useEffect(() => {
    void refreshGames();
  }, [refreshGames]);

  useEffect(() => { window.scrollTo(0, 0); }, [screen]);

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

  function openBoard(game: StoredGame) {
    setSelectedGame(game);
    setSessionKey((key) => key + 1);
    setScreen('board');
  }

  if (screen === 'backup') {
    return <SettingsPanel games={games} onClose={onExit} onRestored={refreshGames} />;
  }

  if (screen === 'setup') {
    return <FreeBoardView backLabel={start === 'setup' ? exitLabel : 'Board'} onCancel={() => start === 'setup' ? onExit() : setScreen('board')} onAnalyze={openBoard} initialFen={setupFen} />;
  }

  if (screen === 'games') {
    return <GamesView games={games} onImport={importPgn} onOpen={openBoard} onDelete={(id) => void deleteGame(id)} onBack={onExit} />;
  }

  return <AnalysisBoardView
    key={sessionKey}
    game={selectedGame}
    title={selectedGame.event}
    backLabel={start === 'games' ? 'Single games' : exitLabel}
    onBack={() => {
      if (start !== 'games') return onExit();
      void refreshGames();
      setScreen('games');
    }}
    onSpar={(fen, color) => onSpar(fen, selectedGame.event, color)}
    onSetupPosition={(fen) => { setSetupFen(fen); setScreen('setup'); }}
    onGameChange={setSelectedGame}
  />;
}
