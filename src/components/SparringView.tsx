import { Maia3 } from 'maia3-js/web';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeSquare, kingCastlesTo, parseSquare, parseUci } from 'chessops/util';
import type { Color } from 'chessops/types';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db, type SparringPosition, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { makeSparringPgn, normalizeFen, parseSparringPositions, resultAfterMove, saveSparringGameToStudy } from '../lib/sparring';
import { SparringStockfish } from '../lib/sparringStockfish';
import ChessBoard from './ChessBoard';

type Opponent = 'maia' | 'stockfish';
type TimeControl = { minutes: number; increment: number } | null;
type GameMove = { fen: string; fenAfter: string; uci: string; san: string; color: Color };

const MIN_MAIA_ELO = 600;
const MAX_MAIA_ELO = 2600;
const MAIA_ELO_STEP = 100;
const DEFAULT_MAIA_ELO = 1500;

interface SparringGame {
  position: Chess;
  initialFen: string;
  userColor: Color;
  opponent: Opponent;
  elo: number;
  stockfishLevel: number;
  timeControl: TimeControl;
  clocks: Record<Color, number> | null;
  moves: GameMove[];
  result?: string;
  resultMessage?: string;
  flipped: boolean;
}

interface SparringViewProps {
  studyPosition: { fen: string; title: string } | null;
  onChooseFromStudies: () => void;
}

function otherColor(color: Color): Color {
  return color === 'white' ? 'black' : 'white';
}

function clampMaiaElo(value: number) {
  const bounded = Math.min(MAX_MAIA_ELO, Math.max(MIN_MAIA_ELO, Number.isFinite(value) ? value : DEFAULT_MAIA_ELO));
  return MIN_MAIA_ELO + Math.round((bounded - MIN_MAIA_ELO) / MAIA_ELO_STEP) * MAIA_ELO_STEP;
}

function resultText(result: string, userColor: Color) {
  if (result === '1/2-1/2') return 'Draw';
  return (result === (userColor === 'white' ? '1-0' : '0-1')) ? 'You win' : 'Opponent wins';
}

function formatClock(milliseconds: number) {
  const totalSeconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function currentFen(position: Chess) {
  return makeFen(position.toSetup());
}

async function fetchMaiaModel(onProgress: (loaded: number, total: number) => void) {
  const response = await fetch('/models/maia3_5m.onnx');
  if (!response.ok) throw new Error(`Could not load the offline Maia model (HTTP ${response.status}).`);
  const total = Number(response.headers.get('content-length')) || 22 * 1024 * 1024;
  if (!response.body) {
    const bytes = await response.arrayBuffer();
    onProgress(bytes.byteLength, total);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

function repetitionKey(fen: string) {
  return fen.split(/\s+/).slice(0, 4).join(' ');
}

function repetitionCount(game: SparringGame) {
  const current = repetitionKey(currentFen(game.position));
  return [game.initialFen, ...game.moves.map((move) => move.fenAfter)]
    .filter((fen) => repetitionKey(fen) === current)
    .length;
}

function legalDestinations(position: Chess) {
  return new Map([...position.allDests()].map(([from, squares]) => {
    const piece = position.board.get(from);
    const rooks = position.castles.rook[position.turn];
    const destinations = Array.from(squares, (square) => {
      if (piece?.role !== 'king') return square;
      if (square === rooks.a) return kingCastlesTo(position.turn, 'a');
      if (square === rooks.h) return kingCastlesTo(position.turn, 'h');
      return square;
    });
    return [from, destinations];
  }));
}

function normalizeUci(position: Chess, uci: string) {
  const move = parseUci(uci);
  if (!move || !('from' in move)) return uci;
  const piece = position.board.get(move.from);
  if (piece?.role !== 'king' || Math.abs((move.to % 8) - (move.from % 8)) !== 2) return uci;
  const side = move.to < move.from ? 'a' : 'h';
  const rook = position.castles.rook[position.turn][side];
  return rook === undefined ? uci : `${makeSquare(move.from)}${makeSquare(rook)}`;
}

function standardUci(position: Chess, uci: string) {
  const move = parseUci(uci);
  if (!move || !('from' in move)) return uci;
  const piece = position.board.get(move.from);
  const rooks = position.castles.rook[position.turn];
  if (piece?.role === 'king' && (move.to === rooks.a || move.to === rooks.h)) {
    const side = move.to === rooks.a ? 'a' : 'h';
    const destination = kingCastlesTo(position.turn, side);
    return `${makeSquare(move.from)}${makeSquare(destination)}`;
  }
  return uci;
}

function makeStudyChapter(pgn: string, title: string): StudyChapter {
  const imported = splitPgnGames(pgn)[0];
  if (!imported) throw new Error('Could not create a Study chapter from this position.');
  return {
    id: crypto.randomUUID(),
    title,
    pgn: imported.pgn,
    headers: imported.headers,
    white: imported.white,
    black: imported.black,
    result: imported.result,
    event: imported.event,
    date: imported.date,
    importedAt: imported.importedAt,
  };
}

export default function SparringView({ studyPosition, onChooseFromStudies }: SparringViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const gameRef = useRef<SparringGame | null>(null);
  const maiaRef = useRef<Maia3 | null>(null);
  const stockfishRef = useRef<SparringStockfish | null>(null);
  const clockLastUpdated = useRef(0);
  const botThinkingRef = useRef(false);
  const botRequestId = useRef(0);
  const [positions, setPositions] = useState<SparringPosition[]>([]);
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [selectedPositionId, setSelectedPositionId] = useState<number | null>(null);
  const [customPosition, setCustomPosition] = useState<SparringPosition | null>(null);
  const [opponent, setOpponent] = useState<Opponent>('maia');
  const [maiaElo, setMaiaElo] = useState(DEFAULT_MAIA_ELO);
  const [stockfishLevel, setStockfishLevel] = useState(10);
  const [userColor, setUserColor] = useState<Color>('white');
  const [timed, setTimed] = useState(false);
  const [minutes, setMinutes] = useState(5);
  const [increment, setIncrement] = useState(0);
  const [game, setGame] = useState<SparringGame | null>(null);
  const [promotionRequest, setPromotionRequest] = useState<{ from: string; to: string } | null>(null);
  const [boardRevision, setBoardRevision] = useState(0);
  const [page, setPage] = useState<'setup' | 'position' | 'game'>('setup');
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [loadingModel, setLoadingModel] = useState(false);
  const [modelProgress, setModelProgress] = useState<{ loaded: number; total: number }>({ loaded: 0, total: 0 });
  const [botThinking, setBotThinking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');
  const [saveStudyId, setSaveStudyId] = useState('');
  const [newStudyTitle, setNewStudyTitle] = useState('Sparring games');
  const [customFen, setCustomFen] = useState('');
  const [error, setError] = useState('');

  async function refreshLibrary() {
    const [savedPositions, savedStudies] = await Promise.all([
      db.sparringPositions.orderBy('importedAt').reverse().toArray(),
      db.studies.orderBy('updatedAt').reverse().toArray(),
    ]);
    setPositions(savedPositions);
    setStudies(savedStudies);
    if (selectedPositionId === null && savedPositions[0]?.id !== undefined) setSelectedPositionId(savedPositions[0].id);
  }

  useEffect(() => {
    void refreshLibrary()
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'The sparring library could not be opened.'))
      .finally(() => setLoadingLibrary(false));
    return () => {
      gameRef.current = null;
      botRequestId.current += 1;
      stockfishRef.current?.close();
      stockfishRef.current = null;
      void maiaRef.current?.close();
      maiaRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!studyPosition) return;
    setCustomPosition({ ...studyPosition, pgn: '', importedAt: Date.now() });
    setSelectedPositionId(null);
    setCustomFen(studyPosition.fen);
    setPage('position');
    setError('');
    setSavedMessage('Position selected from Study.');
  }, [studyPosition]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = gameRef.current;
      if (!current || current.result || !current.clocks) return;
      const now = performance.now();
      const elapsed = Math.max(0, now - clockLastUpdated.current);
      if (!elapsed) return;
      clockLastUpdated.current = now;
      const activeColor = current.position.turn;
      const remaining = current.clocks[activeColor] - elapsed;
      current.clocks = { ...current.clocks, [activeColor]: Math.max(0, remaining) };
      if (remaining <= 0) {
        const winner = otherColor(activeColor);
        const result = current.position.hasInsufficientMaterial(winner)
          ? '1/2-1/2'
          : winner === 'white' ? '1-0' : '0-1';
        finishGame(current, result, result === '1/2-1/2' ? 'Flag fall — draw by insufficient material' : 'Flag fall');
      } else {
        publishGame(current);
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  const selectedPosition = customPosition || positions.find((item) => item.id === selectedPositionId);
  const destinations = useMemo(() => game ? legalDestinations(game.position) : undefined, [game?.position]);
  const lastMove = useMemo<[Key, Key] | undefined>(() => {
    const uci = game?.moves.at(-1)?.uci;
    const move = uci ? parseUci(uci) : undefined;
    return move && 'from' in move ? [makeSquare(move.from), makeSquare(move.to)] : undefined;
  }, [game?.moves]);

  function publishGame(next: SparringGame) {
    gameRef.current = next;
    setGame({ ...next });
  }

  function finishGame(current: SparringGame, result: string, reason: string) {
    if (current.result) return;
    botRequestId.current += 1;
    current.result = result;
    current.resultMessage = `${reason} · ${resultText(result, current.userColor)}`;
    publishGame(current);
    if (current.opponent === 'stockfish') {
      stockfishRef.current?.close();
      stockfishRef.current = null;
    }
    botThinkingRef.current = false;
    setBotThinking(false);
  }

  async function ensureMaia() {
    if (!maiaRef.current) {
      const modelBytes = await fetchMaiaModel((loaded, total) => setModelProgress({ loaded, total }));
      maiaRef.current = new Maia3({ variant: '5m', modelBytes, numThreads: 1 });
    }
    try {
      if (!maiaRef.current.isLoaded()) await maiaRef.current.load();
    } catch (reason) {
      await maiaRef.current.close();
      maiaRef.current = null;
      throw reason;
    }
  }

  async function startGame(position: SparringPosition) {
    botRequestId.current += 1;
    botThinkingRef.current = false;
    setBotThinking(false);
    setError('');
    setSavedMessage('');
    setPromotionRequest(null);
    if (opponent === 'maia') {
      setLoadingModel(true);
      setModelProgress({ loaded: 0, total: 22 * 1024 * 1024 });
      try {
        await ensureMaia();
      } catch (reason) {
        setError(reason instanceof Error ? `Maia could not load: ${reason.message}` : 'Maia could not load.');
        setLoadingModel(false);
        return;
      }
      setLoadingModel(false);
    }

    try {
      const { fen, position: chessPosition } = normalizeFen(position.fen);
      if (chessPosition.outcome() || chessPosition.halfmoves >= 150) throw new Error('This position is already finished and cannot start a sparring game.');
      const timeControl: TimeControl = timed ? { minutes, increment } : null;
      const nextGame: SparringGame = {
        position: chessPosition,
        initialFen: fen,
        userColor,
        opponent,
        elo: clampMaiaElo(maiaElo),
        stockfishLevel,
        timeControl,
        clocks: timeControl ? { white: minutes * 60_000, black: minutes * 60_000 } : null,
        moves: [],
        flipped: false,
      };
      stockfishRef.current?.close();
      stockfishRef.current = opponent === 'stockfish' ? new SparringStockfish() : null;
      clockLastUpdated.current = performance.now();
      publishGame(nextGame);
      setPage('game');
      setSaveStudyId('');
      setNewStudyTitle('Sparring games');
      if (chessPosition.turn !== userColor) void playOpponentMove();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not start this sparring game.');
    }
  }

  function recordMove(uci: string) {
    const current = gameRef.current;
    if (!current || current.result) return;
    const now = performance.now();
    const mover = current.position.turn;
    if (current.clocks && current.timeControl) {
      const elapsed = Math.max(0, now - clockLastUpdated.current);
      const remaining = current.clocks[mover] - elapsed;
      if (remaining <= 0) {
        current.clocks = { ...current.clocks, [mover]: 0 };
        const winner = otherColor(mover);
        const result = current.position.hasInsufficientMaterial(winner) ? '1/2-1/2' : winner === 'white' ? '1-0' : '0-1';
        finishGame(current, result, result === '1/2-1/2' ? 'Flag fall — draw by insufficient material' : 'Flag fall');
        return;
      }
      current.clocks = {
        ...current.clocks,
        [mover]: remaining + current.timeControl.increment * 1000,
      };
    }

    const normalizedUci = normalizeUci(current.position, uci);
    const historyUci = standardUci(current.position, uci);
    const nextPosition = Chess.fromSetup(current.position.toSetup()).unwrap();
    try {
      const move = parseUci(normalizedUci);
      if (!move || !nextPosition.isLegal(move)) throw new Error(`Illegal move: ${uci}`);
      const san = makeSan(nextPosition, move);
      const beforeFen = currentFen(current.position);
      nextPosition.play(move);
      current.position = nextPosition;
      const afterFen = currentFen(nextPosition);
      current.moves = [...current.moves, { fen: beforeFen, fenAfter: afterFen, uci: historyUci, san, color: mover }];
      clockLastUpdated.current = now;
      const result = resultAfterMove(nextPosition)
        || (nextPosition.halfmoves >= 150 || repetitionCount(current) >= 5 ? '1/2-1/2' : undefined);
      if (result) {
        const automaticDraw = result === '1/2-1/2' && !resultAfterMove(nextPosition);
        finishGame(current, result, automaticDraw ? 'Automatic draw' : result === '1/2-1/2' ? 'Draw' : 'Checkmate');
      } else {
        publishGame(current);
        if (nextPosition.turn !== current.userColor) void playOpponentMove();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not play that move.');
    }
  }

  async function playOpponentMove() {
    const current = gameRef.current;
    if (!current || current.result || current.position.turn === current.userColor || botThinkingRef.current) return;
    const requestId = ++botRequestId.current;
    botThinkingRef.current = true;
    setBotThinking(true);
    setError('');
    try {
      const fen = currentFen(current.position);
      const uci = current.opponent === 'maia'
        ? (await maiaRef.current!.predict({
          fen,
          selfElo: current.elo,
          oppoElo: current.elo,
          priorMoves: current.moves.map((move) => move.uci),
          baseFen: current.initialFen,
          temperature: 0.6,
          topP: 0.9,
        })).bestMove
        : await stockfishRef.current!.move(fen, current.stockfishLevel);
      if (requestId !== botRequestId.current || gameRef.current !== current || current.result) return;
      recordMove(uci);
    } catch (reason) {
      if (requestId === botRequestId.current && gameRef.current === current && !current.result) setError(reason instanceof Error ? reason.message : 'The opponent could not find a move.');
    } finally {
      if (requestId === botRequestId.current) {
        botThinkingRef.current = false;
        setBotThinking(false);
      }
    }
  }

  function handleBoardMove(from: string, to: string) {
    const current = gameRef.current;
    if (!current || current.result || current.position.turn !== current.userColor || botThinkingRef.current) return;
    const fromSquare = parseSquare(from);
    const toSquare = parseSquare(to);
    const piece = fromSquare === undefined ? undefined : current.position.board.get(fromSquare);
    if (piece?.role === 'king' && fromSquare !== undefined && toSquare !== undefined && Math.abs((toSquare % 8) - (fromSquare % 8)) === 2) {
      const side = toSquare < fromSquare ? 'a' : 'h';
      const rookSquare = current.position.castles.rook[current.position.turn][side];
      if (rookSquare !== undefined) to = makeSquare(rookSquare);
    }
    if (piece?.role === 'pawn' && (to.endsWith('8') || to.endsWith('1'))) {
      setPromotionRequest({ from, to });
      setBoardRevision((revision) => revision + 1);
      return;
    }
    recordMove(`${from}${to}`);
  }

  function choosePromotion(role: 'queen' | 'rook' | 'bishop' | 'knight') {
    if (!promotionRequest) return;
    const code = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n' }[role];
    recordMove(`${promotionRequest.from}${promotionRequest.to}${code}`);
    setPromotionRequest(null);
  }

  function takeback() {
    const current = gameRef.current;
    if (!current || current.timeControl || current.moves.length === 0 || (current.position.turn !== current.userColor && !current.result && !error)) return;
    let remaining = current.moves.length;
    while (remaining > 0) {
      const removed = current.moves[remaining - 1];
      remaining -= 1;
      if (removed.color === current.userColor) break;
    }
    if (remaining > 0 && current.moves[remaining]?.color !== current.userColor) remaining -= 1;
    const restoreFen = current.moves[remaining]?.fen || current.initialFen;
    const restored = normalizeFen(restoreFen).position;
    current.position = restored;
    current.moves = current.moves.slice(0, remaining);
    current.result = undefined;
    current.resultMessage = undefined;
    clockLastUpdated.current = performance.now();
    setError('');
    setSavedMessage('');
    publishGame(current);
  }

  function resign() {
    const current = gameRef.current;
    if (!current || current.result) return;
    const result = current.userColor === 'white' ? '0-1' : '1-0';
    finishGame(current, result, 'Resignation');
  }

  function claimDraw() {
    const current = gameRef.current;
    if (!current || current.result || current.position.turn !== current.userColor) return;
    if (repetitionCount(current) >= 3) finishGame(current, '1/2-1/2', 'Threefold repetition claimed');
    else if (current.position.halfmoves >= 100) finishGame(current, '1/2-1/2', '50-move rule claimed');
  }

  async function saveGame() {
    if (!game?.result) return;
    setSaving(true);
    setError('');
    setSavedMessage('');
    try {
      const opponentName = game.opponent === 'maia' ? 'Maia3' : 'Stockfish';
      const level = game.opponent === 'maia' ? `${game.elo} Elo` : `Level ${game.stockfishLevel}`;
      const pgn = makeSparringPgn(game.initialFen, game.moves.map((move) => move.san), game.result, game.userColor, opponentName, level);
      const imported = splitPgnGames(pgn)[0];
      if (!imported) throw new Error('Could not build the finished game PGN.');
      const updatedStudy = await saveSparringGameToStudy(imported, saveStudyId ? Number(saveStudyId) : null, newStudyTitle);
      setStudies((previous) => [updatedStudy, ...previous.filter((study) => study.id !== updatedStudy.id)]);
      setSavedMessage(`Saved to “${updatedStudy.title}”.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this PGN to Study.');
    } finally {
      setSaving(false);
    }
  }

  async function importPositions(content: string, fileName = '') {
    setError('');
    setSavedMessage('');
    try {
      const imported = parseSparringPositions(content, fileName);
      const chapters = imported.map((position) => makeStudyChapter(position.pgn, position.title));
      const title = fileName.replace(/\.(pgn|txt)$/i, '') || 'Sparring positions';
      const now = Date.now();
      const study: StudyRecord = { title, tags: ['sparring'], createdAt: now, updatedAt: now, chapters };
      await db.transaction('rw', db.sparringPositions, db.studies, async () => {
        await db.sparringPositions.bulkAdd(imported);
        await db.studies.add(study);
      });
      setCustomPosition(imported[0]);
      setSelectedPositionId(null);
      setCustomFen(imported[0].fen);
      await refreshLibrary();
      setSavedMessage(`Imported ${imported.length} ${imported.length === 1 ? 'position' : 'positions'} into Sparring and Study.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import these positions.');
    }
  }

  async function importFile(file?: File) {
    if (!file) return;
    try {
      await importPositions(await file.text(), file.name);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read the PGN file.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function useCustomFen() {
    setError('');
    setSavedMessage('');
    try {
      const [position] = parseSparringPositions(customFen, 'Custom position');
      setCustomPosition(position);
      setSelectedPositionId(null);
      setSavedMessage('Custom position ready.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not use this FEN.');
    }
  }

  async function deletePosition(position: SparringPosition) {
    if (position.id === undefined || !window.confirm(`Remove “${position.title}” from the sparring library?`)) return;
    try {
      await db.sparringPositions.delete(position.id);
      setPositions((previous) => previous.filter((item) => item.id !== position.id));
      if (selectedPositionId === position.id) setSelectedPositionId(null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not remove this position.');
    }
  }

  function backToSetup() {
    gameRef.current = null;
    botRequestId.current += 1;
    botThinkingRef.current = false;
    setBotThinking(false);
    stockfishRef.current?.close();
    stockfishRef.current = null;
    setPromotionRequest(null);
    setGame(null);
    setPage('setup');
    setSavedMessage('');
    setError('');
  }

  if (page === 'game' && game) {
    const opponentName = game.opponent === 'maia' ? `Maia3 · ${game.elo} Elo` : `Stockfish · Level ${game.stockfishLevel}`;
    const pgn = game.result
      ? makeSparringPgn(game.initialFen, game.moves.map((move) => move.san), game.result, game.userColor, game.opponent === 'maia' ? 'Maia3' : 'Stockfish', game.opponent === 'maia' ? `${game.elo} Elo` : `Level ${game.stockfishLevel}`)
      : '';
    return (
      <main className="screen sparring-game-screen">
        <button type="button" className="back-link" onClick={backToSetup}>‹ Game setup</button>
        <header className="sparring-game-heading">
          <div><p className="eyebrow">SPARRING</p><h1>{opponentName}</h1></div>
          <span>{game.userColor === 'white' ? 'You play White' : 'You play Black'}</span>
        </header>
        {game.clocks && <div className="sparring-clocks" aria-label="Game clocks">
          <span className={game.position.turn === 'black' && !game.result ? 'active' : ''}><b>Black</b><strong>{formatClock(game.clocks.black)}</strong></span>
          <span className={game.position.turn === 'white' && !game.result ? 'active' : ''}><b>White</b><strong>{formatClock(game.clocks.white)}</strong></span>
        </div>}
        <p className="sparring-turn" role="status">{game.resultMessage || (botThinking ? `${opponentName} is thinking…` : game.position.turn === game.userColor ? 'Your move' : 'Opponent to move')}</p>
        <ChessBoard
          fen={currentFen(game.position)}
          turnColor={game.position.turn}
          orientation={game.flipped ? otherColor(game.userColor) : game.userColor}
          lastMove={lastMove}
          destinations={destinations}
          movable={!game.result && !botThinking && game.position.turn === game.userColor}
          positionKey={boardRevision}
          onMove={handleBoardMove}
        />
        <div className="sparring-game-controls">
          <button type="button" className="analysis-toolbar-button" onClick={() => {
            const current = gameRef.current;
            if (current) { current.flipped = !current.flipped; publishGame(current); }
          }}>Flip board</button>
          {!game.timeControl && game.moves.some((move) => move.color === game.userColor) && (game.position.turn === game.userColor || !!game.result || !!error) && <button type="button" className="analysis-toolbar-button" onClick={takeback}>Takeback</button>}
          {!game.result && <button type="button" className="analysis-toolbar-button sparring-resign" onClick={resign}>Resign</button>}
          {!game.result && game.position.turn === game.userColor && (repetitionCount(game) >= 3 || game.position.halfmoves >= 100) && <button type="button" className="analysis-toolbar-button" onClick={claimDraw}>Claim draw</button>}
          <button type="button" className="analysis-toolbar-button" onClick={() => {
            const position = selectedPosition || positions[0];
            if (position) void startGame(position);
          }} disabled={!selectedPosition && positions.length === 0}>Restart</button>
        </div>
        {error && <p className="error-message" role="alert">{error}{!game.result && game.position.turn !== game.userColor && !botThinking && <button type="button" className="sparring-retry" onClick={() => void playOpponentMove()}>Retry move</button>}</p>}
        <section className="sparring-move-history" aria-label="Moves">
          <h2>Moves</h2>
          {game.moves.length ? game.moves.map((move, index) => {
            const setup = parseFen(move.fen).unwrap();
            return <span key={`${move.uci}-${index}`}><small>{setup.turn === 'white' ? `${setup.fullmoves}.` : `${setup.fullmoves}...`}</small>{move.san}</span>;
          }) : <p className="muted-copy">No moves yet.</p>}
        </section>
        {game.result && <section className="sparring-save-panel">
          <h2>Save finished game</h2>
          <p>Save the PGN, starting FEN, moves, result, opponent, and level to Saved Studies.</p>
          <label className="sparring-field"><span>Add to study</span><select value={saveStudyId} onChange={(event) => setSaveStudyId(event.target.value)}><option value="">Create a new study</option>{studies.map((study) => <option key={study.id} value={study.id}>{study.title}</option>)}</select></label>
          {!saveStudyId && <label className="sparring-field"><span>New study title</span><input value={newStudyTitle} onChange={(event) => setNewStudyTitle(event.target.value)} /></label>}
          <button type="button" className="primary-button" onClick={() => void saveGame()} disabled={saving}>{saving ? 'Saving…' : 'Save PGN to Study'}</button>
          {savedMessage && <p className="success-message" role="status">{savedMessage}</p>}
          <details className="sparring-pgn-preview"><summary>View game PGN</summary><pre>{pgn}</pre></details>
        </section>}
        {promotionRequest && <div className="promotion-backdrop" role="dialog" aria-modal="true" aria-label="Choose promotion">
          <div className="promotion-picker"><h2>Promote pawn</h2><div>{(['queen', 'rook', 'bishop', 'knight'] as const).map((role) => <button type="button" key={role} onClick={() => choosePromotion(role)}>{role}</button>)}</div><button type="button" className="quiet-button" onClick={() => setPromotionRequest(null)}>Cancel</button></div>
        </div>}
      </main>
    );
  }

  if (page === 'setup') {
    return (
      <main className="screen sparring-library-screen">
        <header className="screen-heading">
          <div>
            <p className="eyebrow">SPARRING</p>
            <h1>Set up a game</h1>
            <p className="heading-note">Choose your opponent and game settings, then select a position.</p>
          </div>
        </header>
        <section className="sparring-setup-panel">
          <div className="sparring-section-heading">
            <h2>Game settings</h2>
          </div>
          <label className="sparring-field">
            <span>Opponent</span>
            <select value={opponent} onChange={(event) => setOpponent(event.target.value as Opponent)}>
              <option value="maia">Maia3 (human-like)</option>
              <option value="stockfish">Stockfish</option>
            </select>
          </label>
          {opponent === 'maia'
            ? <label className="sparring-field">
              <span>Maia level (approx. Lichess rating): {maiaElo}</span>
              <input type="range" min={MIN_MAIA_ELO} max={MAX_MAIA_ELO} step={MAIA_ELO_STEP} value={clampMaiaElo(maiaElo)} onChange={(event) => setMaiaElo(clampMaiaElo(Number(event.target.value)))} />
            </label>
            : <label className="sparring-field">
              <span>Stockfish skill level: {stockfishLevel}</span>
              <input type="range" min="0" max="20" step="1" value={stockfishLevel} onChange={(event) => setStockfishLevel(Number(event.target.value))} />
            </label>}
          <label className="sparring-field">
            <span>Your colour</span>
            <select value={userColor} onChange={(event) => setUserColor(event.target.value as Color)}>
              <option value="white">White</option>
              <option value="black">Black</option>
            </select>
          </label>
          <label className="sparring-field">
            <span>Time control</span>
            <select value={timed ? 'timed' : 'unlimited'} onChange={(event) => setTimed(event.target.value === 'timed')}>
              <option value="unlimited">Unlimited</option>
              <option value="timed">Timed</option>
            </select>
          </label>
          {timed && <div className="sparring-time-options">
            <label className="sparring-field">
              <span>Minutes</span>
              <select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
                {[1, 3, 5, 10, 15, 30].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label className="sparring-field">
              <span>Increment</span>
              <select value={increment} onChange={(event) => setIncrement(Number(event.target.value))}>
                {[0, 1, 2, 5].map((value) => <option key={value} value={value}>{value} sec</option>)}
              </select>
            </label>
          </div>}
          <button type="button" className="primary-button sparring-start" onClick={() => setPage('position')}>Choose a position</button>
        </section>
      </main>
    );
  }

  return (
    <main className="screen sparring-library-screen">
      <header className="screen-heading">
        <div>
          <p className="eyebrow">SPARRING</p>
          <h1>Choose a position</h1>
          <p className="heading-note">Select a custom FEN, upload a PGN, or pick a position from Study.</p>
        </div>
      </header>
      <button type="button" className="back-link" onClick={() => setPage('setup')}>‹ Back to game setup</button>
      <section className="sparring-import-panel">
        <div className="sparring-section-heading"><h2>Custom position</h2></div>
        <label className="sparring-field">
          <span>FEN</span>
          <input
            value={customFen}
            onChange={(event) => {
              setCustomFen(event.target.value);
              setCustomPosition(null);
              setSelectedPositionId(null);
            }}
            placeholder="Paste a FEN position"
          />
        </label>
        <button type="button" className="secondary-button sparring-upload" onClick={useCustomFen} disabled={!customFen.trim()}>Use custom position</button>
        <input ref={fileRef} type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain" hidden onChange={(event) => void importFile(event.target.files?.[0])} />
        <button type="button" className="secondary-button sparring-upload" onClick={() => fileRef.current?.click()}>Upload position (PGN)</button>
        <button type="button" className="secondary-button sparring-upload" onClick={onChooseFromStudies}>Choose from Studies</button>
        {loadingLibrary && <p className="muted-copy">Loading sparring library…</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
        {savedMessage && <p className="success-message" role="status">{savedMessage}</p>}
        {positions.length > 0 && <>
          <div className="sparring-section-heading"><h2>Saved positions</h2><span>{positions.length}</span></div>
          <ul className="sparring-position-list">
            {positions.map((position) => <li key={position.id}>
              <button
                type="button"
                className={!customPosition && selectedPositionId === position.id ? 'sparring-position-select active' : 'sparring-position-select'}
                onClick={() => {
                  setCustomPosition(null);
                  setSelectedPositionId(position.id ?? null);
                  setCustomFen(position.fen);
                }}
              >
                <strong>{position.title}</strong>
                <small>{position.fen}</small>
              </button>
              <button
                type="button"
                className="sparring-position-delete"
                aria-label={`Remove ${position.title}`}
                onClick={() => void deletePosition(position)}
              >×</button>
            </li>)}
          </ul>
        </>}
      </section>
      {selectedPosition && <section className="sparring-setup-panel">
        <div className="sparring-section-heading"><h2>Ready to play</h2></div>
        <p className="muted-copy">{selectedPosition.title}</p>
        <button type="button" className="primary-button sparring-start" onClick={() => void startGame(selectedPosition)} disabled={loadingModel}>
          {loadingModel ? 'Loading Maia model…' : 'Start sparring'}
        </button>
        {loadingModel && <div className="sparring-download-progress" role="status">
          <span>Preparing the offline Maia model… {modelProgress.total > 0 ? `${Math.min(100, Math.round(modelProgress.loaded / modelProgress.total * 100))}%` : ''}</span>
          <progress max={modelProgress.total || 1} value={modelProgress.loaded} />
          <small>The 5M model and browser runtime are stored locally for offline play.</small>
        </div>}
      </section>}
    </main>
  );
}
