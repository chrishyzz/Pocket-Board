import { Maia3 } from 'maia3-js/web';
import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeSquare, kingCastlesTo, parseSquare, parseUci } from 'chessops/util';
import type { Color } from 'chessops/types';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db, type SparringPosition, type SparSettings, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { legalDestinations, normalizeUci } from '../lib/boardMoves';
import { makeSparringPgn, normalizeFen, parseSparringPositions, resultAfterMove, saveSparringGameToStudy } from '../lib/sparring';
import { SparringStockfish } from '../lib/sparringStockfish';
import { plyOf } from '../lib/daily';
import { nextSparPosition, recordSparFinished, saveSparSettings } from '../lib/dailySpar';
import { loadRoutine } from '../lib/dailyRoutine';
import ChessBoard from './ChessBoard';
import HoldButton from './HoldButton';
import MiniBoard from './MiniBoard';
import Sheet, { ActionSheet, MoreMenu, PasteSheet } from './Sheet';
import Slider from './Slider';

type Opponent = 'maia' | 'stockfish';
type TimeControl = { minutes: number; increment: number } | null;
type GameMove = { fen: string; fenAfter: string; uci: string; san: string; color: Color };

const MIN_MAIA_ELO = 600;
const MAX_MAIA_ELO = 2600;
const MAIA_ELO_STEP = 100;
const DEFAULT_MAIA_ELO = 1500;
const DEFAULT_SAVE_TITLE = 'Sparring games';
const STARTING_POSITION: SparringPosition = { fen: INITIAL_FEN, title: 'Starting position', pgn: '', importedAt: 0 };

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

export interface SparStart {
  fen: string;
  title: string;
  color?: Color;
  /** Today's position, always against Maia, set up like the last one. */
  daily?: SparSettings;
}

interface SparringViewProps {
  studyPosition: SparStart | null;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  /** Where the person came from, when a button elsewhere opened this screen. */
  back?: { label: string; onBack: () => void };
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

export default function SparringView({ studyPosition, homeSignal, back, onChooseFromStudies }: SparringViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const gameRef = useRef<SparringGame | null>(null);
  const maiaRef = useRef<Maia3 | null>(null);
  const stockfishRef = useRef<SparringStockfish | null>(null);
  const clockLastUpdated = useRef(0);
  const botThinkingRef = useRef(false);
  const botRequestId = useRef(0);
  const [positions, setPositions] = useState<SparringPosition[]>([]);
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [sparStudyId, setSparStudyId] = useState<number>();
  /** Reached from today's position with Next position, so the way back to Today stays. */
  const [steppedFen, setSteppedFen] = useState('');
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
  const [page, setPage] = useState<'home' | 'position' | 'game'>('home');
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [loadingModel, setLoadingModel] = useState(false);
  const [modelProgress, setModelProgress] = useState<{ loaded: number; total: number }>({ loaded: 0, total: 0 });
  const [botThinking, setBotThinking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');
  const [saveStudyId, setSaveStudyId] = useState('');
  const [newStudyTitle, setNewStudyTitle] = useState(DEFAULT_SAVE_TITLE);
  const [openSheet, setOpenSheet] = useState<'opponent' | 'fen' | 'save' | 'pgn' | 'again' | null>(null);
  const [heldPosition, setHeldPosition] = useState<SparringPosition | null>(null);
  const [error, setError] = useState('');

  async function refreshLibrary() {
    const [savedPositions, savedStudies, routine] = await Promise.all([
      db.sparringPositions.orderBy('importedAt').reverse().toArray(),
      db.studies.orderBy('updatedAt').reverse().toArray(),
      loadRoutine(),
    ]);
    setSparStudyId(routine.sparStudyId);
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
    const { fen, title, color, daily } = studyPosition;
    setCustomPosition({ fen, title, pgn: '', importedAt: Date.now() });
    if (color) setUserColor(color);
    if (daily) {
      setOpponent('maia');
      setMaiaElo(clampMaiaElo(daily.elo));
      setTimed(daily.minutes > 0);
      if (daily.minutes) setMinutes(daily.minutes);
      setIncrement(daily.increment);
    }
    setSelectedPositionId(null);
    setPage('home');
    setError('');
    setSavedMessage('');
  }, [studyPosition]);

  useEffect(() => {
    if (!homeSignal) return;
    const current = gameRef.current;
    // Going home ends the game, so a game in progress only ends from its own back button.
    if (current && !current.result && current.moves.length) return;
    if (current) backToSetup();
    else setPage('home');
  }, [homeSignal]);

  useEffect(() => { window.scrollTo(0, 0); }, [page]);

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

  const isDaily = !!studyPosition?.daily && !!customPosition && [studyPosition.fen, steppedFen].includes(customPosition.fen);
  const selectedPosition = customPosition || positions.find((item) => item.id === selectedPositionId) || STARTING_POSITION;
  const destinations = useMemo(() => game ? legalDestinations(game.position) : undefined, [game?.position]);
  const lastMove = useMemo<[Key, Key] | undefined>(() => {
    const uci = game?.moves.at(-1)?.uci;
    const move = uci ? parseUci(uci) : undefined;
    return move && 'from' in move ? [makeSquare(move.from), makeSquare(move.to)] : undefined;
  }, [game?.moves]);

  const nextPosition = useMemo(
    () => game?.result ? nextSparPosition(studies, game.initialFen, sparStudyId) : undefined,
    [game?.result, game?.initialFen, studies, sparStudyId],
  );

  function publishGame(next: SparringGame) {
    gameRef.current = next;
    setGame({ ...next });
  }

  function finishGame(current: SparringGame, result: string, reason: string) {
    if (current.result) return;
    botRequestId.current += 1;
    current.result = result;
    current.resultMessage = reason;
    publishGame(current);
    void recordSparFinished(current.initialFen).catch((failure: unknown) => console.error('Today’s sparring could not be marked as done.', failure));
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

  async function startGame(position: SparringPosition, color = userColor) {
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
        userColor: color,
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
      window.scrollTo(0, 0);
      if (isDaily && opponent === 'maia') void saveSparSettings({ elo: nextGame.elo, minutes: timed ? minutes : 0, increment }).catch((failure: unknown) => console.error('The sparring settings could not be saved.', failure));
      setSaveStudyId(studies.find((study) => study.title === DEFAULT_SAVE_TITLE)?.id?.toString() || '');
      setNewStudyTitle(DEFAULT_SAVE_TITLE);
      if (chessPosition.turn !== color) void playOpponentMove();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not start this sparring game.');
    }
  }

  /** Puts the choices back to how this game was set up. */
  function matchThisGame() {
    if (!game) return;
    setOpponent(game.opponent);
    setMaiaElo(game.elo);
    setStockfishLevel(game.stockfishLevel);
    setUserColor(game.userColor);
    setTimed(!!game.timeControl);
    if (game.timeControl) {
      setMinutes(game.timeControl.minutes);
      setIncrement(game.timeControl.increment);
    }
  }

  function askToPlayAgain() {
    matchThisGame();
    setOpenSheet('again');
  }

  function playNext() {
    if (!nextPosition) return;
    const { fen, title, color } = nextPosition;
    const position: SparringPosition = { fen, title, pgn: '', importedAt: Date.now() };
    setCustomPosition(position);
    setSelectedPositionId(null);
    setUserColor(color);
    if (isDaily) setSteppedFen(fen);
    void startGame(position, color);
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
      await refreshLibrary();
      if (imported.length === 1) setPage('home');
      setSavedMessage(`Added ${imported.length} ${imported.length === 1 ? 'position' : 'positions'} here and to your Library.`);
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

  async function useCustomFen(text: string) {
    try {
      const [position] = parseSparringPositions(text, 'Custom position');
      choosePosition(position);
    } catch (reason) {
      return reason instanceof Error ? reason.message : 'Could not use this FEN.';
    }
  }

  function choosePosition(position: SparringPosition) {
    setCustomPosition(position.id === undefined ? position : null);
    setSelectedPositionId(position.id ?? null);
    setError('');
    setSavedMessage('');
    setPage('home');
  }

  async function deletePosition(position: SparringPosition) {
    if (position.id === undefined || !window.confirm(`Remove “${position.title}” from the sparring library?`)) return;
    try {
      await db.sparringPositions.delete(position.id);
      setPositions((previous) => previous.filter((item) => item.id !== position.id));
      if (selectedPositionId === position.id) setSelectedPositionId(null);
      setSavedMessage('');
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
    setPage('home');
    setSavedMessage('');
    setError('');
  }

  const gameSettings = (
    <div className="stack">
      <div className="choice-row" role="group" aria-label="Opponent">
        {([['maia', 'Maia', 'Plays like a person'], ['stockfish', 'Stockfish', 'Computer engine']] as const).map(([value, label, detail]) => <button type="button" key={value} className={opponent === value ? 'active' : ''} aria-pressed={opponent === value} onClick={() => setOpponent(value)}>{label}<small>{detail}</small></button>)}
      </div>
      {opponent === 'maia'
        ? <Slider label="Strength" note="About the same as a Lichess rating" min={MIN_MAIA_ELO} max={MAX_MAIA_ELO} step={MAIA_ELO_STEP} value={clampMaiaElo(maiaElo)} onChange={(value) => setMaiaElo(clampMaiaElo(value))} />
        : <Slider label="Strength" min={0} max={20} step={1} value={stockfishLevel} onChange={setStockfishLevel} />}
      <div className="field" role="group" aria-label="You play"><span>You play</span><div className="choice-row">
        {(['white', 'black'] as const).map((value) => <button type="button" key={value} className={userColor === value ? 'active' : ''} aria-pressed={userColor === value} onClick={() => setUserColor(value)}>{value === 'white' ? 'White' : 'Black'}</button>)}
      </div></div>
      <label className="field inline"><span>Clock</span><select className="text-input" value={timed ? minutes : ''} onChange={(event) => { setTimed(!!event.target.value); if (event.target.value) setMinutes(Number(event.target.value)); }}>
        <option value="">None</option>
        {[1, 3, 5, 10, 15, 30].map((value) => <option key={value} value={value}>{value} {value === 1 ? 'minute' : 'minutes'}</option>)}
      </select></label>
      {timed && <label className="field inline"><span>Added each move</span><select className="text-input" value={increment} onChange={(event) => setIncrement(Number(event.target.value))}>
        {[0, 1, 2, 5].map((value) => <option key={value} value={value}>{value} {value === 1 ? 'second' : 'seconds'}</option>)}
      </select></label>}
    </div>
  );

  if (page === 'game' && game) {
    const engineName = game.opponent === 'maia' ? 'Maia' : 'Stockfish';
    const backToToday = isDaily && game.result ? back?.onBack : undefined;
    const canTakeBack = !game.timeControl && game.moves.some((move) => move.color === game.userColor) && (game.position.turn === game.userColor || !!game.result || !!error);
    const canClaimDraw = !game.result && game.position.turn === game.userColor && (repetitionCount(game) >= 3 || game.position.halfmoves >= 100);
    const pgn = game.result
      ? makeSparringPgn(game.initialFen, game.moves.map((move) => move.san), game.result, game.userColor, game.opponent === 'maia' ? 'Maia3' : 'Stockfish', game.opponent === 'maia' ? `${game.elo} Elo` : `Level ${game.stockfishLevel}`)
      : '';
    const flip = () => {
      const current = gameRef.current;
      if (current) { current.flipped = !current.flipped; publishGame(current); }
    };
    const saveTarget = studies.find((study) => study.id?.toString() === saveStudyId)?.title || newStudyTitle;
    return (
      <main className="screen stack">
        <div className="screen-top">
          <button type="button" className="back-link" onClick={backToSetup}>‹ Spar</button>
          <MoreMenu title="This game" actions={[
            { label: 'Flip the board', onSelect: flip },
            ...(game.result ? [{ label: 'Show the PGN', onSelect: () => setOpenSheet('pgn') }] : [
              { label: 'Start again', onSelect: askToPlayAgain },
              { label: 'Resign', danger: true, onSelect: resign },
            ]),
          ]} />
        </div>
        <header className="title-row">
          <h1 role="status">{game.result ? resultText(game.result, game.userColor) : botThinking ? `${engineName} is thinking` : game.position.turn === game.userColor ? 'Your move' : `${engineName} to move`}</h1>
          <span>{game.resultMessage || (game.opponent === 'maia' ? `Maia ${game.elo}` : `Stockfish level ${game.stockfishLevel}`)}</span>
        </header>
        {game.clocks && <div className="sparring-clocks" aria-label="Game clocks">
          <span className={game.position.turn === 'black' && !game.result ? 'active' : ''}><b>Black</b><strong>{formatClock(game.clocks.black)}</strong></span>
          <span className={game.position.turn === 'white' && !game.result ? 'active' : ''}><b>White</b><strong>{formatClock(game.clocks.white)}</strong></span>
        </div>}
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
        {error && <p className="error-message" role="alert">{error}{!game.result && game.position.turn !== game.userColor && !botThinking && <button type="button" className="text-button" onClick={() => void playOpponentMove()}>Try again</button>}</p>}
        {game.moves.length > 0 && <p className="move-line played-moves" aria-label="Moves">
          {game.moves.map((move, index) => {
            const ply = plyOf(move.fen);
            return <span key={index} className={index === game.moves.length - 1 ? 'current' : ''}>{(ply % 2 === 0 || index === 0) && <small>{Math.floor(ply / 2) + 1}{ply % 2 ? '…' : ''}</small>}{move.san}</span>;
          })}
        </p>}
        {backToToday && <button type="button" className="primary-button wide" onClick={backToToday}>Back to Today</button>}
        {nextPosition && <button type="button" className={`${backToToday ? 'secondary' : 'primary'}-button wide`} onClick={playNext}>Next position</button>}
        {(canTakeBack || canClaimDraw || game.result) && <div className={[canTakeBack, canClaimDraw, game.result].filter(Boolean).length > 1 ? 'button-pair' : 'stack'}>
          {canTakeBack && <button type="button" className="secondary-button" onClick={takeback}>Take back</button>}
          {canClaimDraw && <button type="button" className="secondary-button" onClick={claimDraw}>Claim a draw</button>}
          {game.result && <button type="button" className="secondary-button" onClick={askToPlayAgain}>Play again</button>}
        </div>}
        {game.result && (savedMessage ? <p className="success-message" role="status">{savedMessage}</p> : <>
          <button type="button" className={`${backToToday || nextPosition ? 'secondary' : 'primary'}-button wide`} onClick={() => void saveGame()} disabled={saving}>{saving ? 'Saving…' : 'Save game'}</button>
          <div className="section-row"><span className="note">Saves to “{saveTarget}”</span><button type="button" className="text-button" aria-label="Change where it saves" onClick={() => setOpenSheet('save')}>Change</button></div>
        </>)}
        {openSheet === 'save' && <Sheet title="Save to" onClose={() => setOpenSheet(null)}>
          <div className="stack">
            <label className="field"><span>Study</span><select className="text-input" value={saveStudyId} onChange={(event) => setSaveStudyId(event.target.value)}><option value="">A new study</option>{studies.map((study) => <option key={study.id} value={study.id}>{study.title}</option>)}</select></label>
            {!saveStudyId && <label className="field"><span>Name</span><input className="text-input" value={newStudyTitle} onChange={(event) => setNewStudyTitle(event.target.value)} /></label>}
          </div>
        </Sheet>}
        {openSheet === 'again' && <Sheet title="Play again" closeLabel="Cancel" onClose={() => { matchThisGame(); setOpenSheet(null); }}>
          <div className="stack">
            {gameSettings}
            <button type="button" className="primary-button wide" onClick={() => void startGame(selectedPosition).then(() => setOpenSheet(null))} disabled={loadingModel}>{loadingModel ? 'Getting Maia ready…' : 'Start'}</button>
          </div>
        </Sheet>}
        {openSheet === 'pgn' && <Sheet title="PGN" onClose={() => setOpenSheet(null)}><pre className="pgn-text">{pgn}</pre></Sheet>}
        {promotionRequest && <div className="promotion-backdrop" role="dialog" aria-modal="true" aria-label="Choose promotion">
          <div className="promotion-picker"><h2>Promote pawn</h2><div>{(['queen', 'rook', 'bishop', 'knight'] as const).map((role) => <button type="button" key={role} onClick={() => choosePromotion(role)}>{role}</button>)}</div><button type="button" className="quiet-button" onClick={() => setPromotionRequest(null)}>Cancel</button></div>
        </div>}
      </main>
    );
  }

  if (page === 'position') {
    return (
      <main className="screen stack">
        <button type="button" className="back-link" onClick={() => setPage('home')}>‹ Spar</button>
        <h1>Start from</h1>
        <input ref={fileRef} type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain" hidden onChange={(event) => void importFile(event.target.files?.[0])} />
        <ul className="row-list">
          <li><button type="button" className="row-button" onClick={onChooseFromStudies}><span className="row-copy"><strong>A study</strong><small>Pick the moment on its board</small></span><span className="row-chevron" aria-hidden="true">›</span></button></li>
          <li><button type="button" className="row-button" onClick={() => fileRef.current?.click()}><span className="row-copy"><strong>A PGN file</strong></span><span className="row-chevron" aria-hidden="true">›</span></button></li>
          <li><button type="button" className="row-button" onClick={() => setOpenSheet('fen')}><span className="row-copy"><strong>A FEN</strong><small>Paste one</small></span><span className="row-chevron" aria-hidden="true">›</span></button></li>
          <li><button type="button" className="row-button" onClick={() => choosePosition(STARTING_POSITION)}><span className="row-copy"><strong>Starting position</strong></span><span className="row-chevron" aria-hidden="true">›</span></button></li>
        </ul>
        {error && <p className="error-message" role="alert">{error}</p>}
        {savedMessage && <p className="success-message" role="status">{savedMessage}</p>}
        {loadingLibrary && <p className="note">Opening your positions…</p>}
        {positions.length > 0 && <section className="list-section">
          <h2>Saved positions</h2>
          <ul className="row-list">
            {positions.map((position) => <li key={position.id}>
              <HoldButton className="row-button" onClick={() => choosePosition(position)} onHold={() => setHeldPosition(position)}>
                <MiniBoard fen={position.fen} orientation={userColor} />
                <span className="row-copy"><strong>{position.title}</strong></span>
                <span className="row-chevron" aria-hidden="true">›</span>
              </HoldButton>
            </li>)}
          </ul>
          <p className="note">Hold one to remove it.</p>
        </section>}
        {openSheet === 'fen' && <PasteSheet title="Paste a FEN" submitLabel="Use this position" placeholder={INITIAL_FEN} onSubmit={useCustomFen} onClose={() => setOpenSheet(null)} />}
        {heldPosition && <ActionSheet title={heldPosition.title} actions={[{ label: 'Remove', danger: true, onSelect: () => void deletePosition(heldPosition) }]} onClose={() => setHeldPosition(null)} />}
      </main>
    );
  }

  const strength = opponent === 'maia' ? `Maia ${maiaElo}` : `Stockfish level ${stockfishLevel}`;
  return (
    <main className="screen stack">
      {back && <button type="button" className="back-link" onClick={back.onBack}>‹ {back.label}</button>}
      <h1>Spar</h1>
      <span className="large-board"><MiniBoard fen={selectedPosition.fen} orientation={userColor} /></span>
      <div>
        <div className="setting-row">
          <strong>{selectedPosition.title}</strong>
          <button type="button" className="text-button" aria-label="Change the position" onClick={() => setPage('position')}>Change</button>
        </div>
        <div className="setting-row">
          <strong>{strength}, you’re {userColor === 'white' ? 'White' : 'Black'}{timed ? `, ${minutes}+${increment}` : ''}</strong>
          <button type="button" className="text-button" aria-label="Change the opponent" onClick={() => setOpenSheet('opponent')}>Change</button>
        </div>
      </div>
      <button type="button" className="primary-button wide" onClick={() => void startGame(selectedPosition)} disabled={loadingModel || loadingLibrary}>{loadingModel ? 'Getting Maia ready…' : 'Start'}</button>
      {loadingModel && <progress className="load-progress" aria-label="Loading Maia" max={modelProgress.total || 1} value={modelProgress.loaded} />}
      {error && <p className="error-message" role="alert">{error}</p>}
      {savedMessage && <p className="success-message" role="status">{savedMessage}</p>}
      {openSheet === 'opponent' && <Sheet title="Opponent" onClose={() => setOpenSheet(null)}>
        {gameSettings}
      </Sheet>}
    </main>
  );
}
