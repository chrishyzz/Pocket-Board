import { kingCastlesTo, makeSquare, parseSquare, parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import { INITIAL_FEN } from 'chessops/fen';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db, type StoredGame, type StudyChapter, type StudyRecord } from '../db';
import { replaceCommentText, splitComment } from '../lib/comments';
import {
  setMultiPv,
  startAnalysis,
  stopAnalysis,
  subscribeToErrors,
  subscribeToResults,
  type EngineResult,
} from '../lib/engine';
import {
  addMove,
  deleteVariation,
  exportMoveTree,
  parseMoveTree,
  positionForNode,
  promoteVariation,
  setNodeComment,
  setNodeSymbol,
  type MoveTree,
  type MoveTreeNode,
} from '../lib/moveTree';
import AnalysisMoveList from './AnalysisMoveList';
import ChessBoard from './ChessBoard';
import MoveAnnotationPanel from './MoveAnnotationPanel';

interface AnalysisBoardViewProps {
  game: StoredGame;
  onBack: () => void;
  onOpenGames?: () => void;
  onSetupPosition?: (fen: string) => void;
  onChoosePositionForSparring?: (fen: string) => void;
  onGameChange?: (game: StoredGame) => void;
  onPersist?: (game: StoredGame) => Promise<void>;
  navigationLabel?: string;
  headingLabel?: string;
  studyWorkspace?: StudyWorkspace;
  gameSessionKey?: string;
  initialEngineEnabled?: boolean;
}

interface StudyWorkspace {
  id: number;
  title: string;
  chapterId: string;
  chapterTitle: string;
  chapters: { id: string; title: string; white: string; black: string; result: string; date: string; pgn: string }[];
  onStudyTitleChange: (title: string) => Promise<void>;
  onChapterTitleChange: (title: string) => Promise<void>;
  onSelectChapter: (chapterId: string) => void;
  onDeleteStudy: () => void;
  onExportStudy: () => void;
  onAddNewChapter: () => Promise<void>;
  onAddChapters: (pgn: string) => Promise<void>;
}

function findParent(parent: MoveTreeNode, target: MoveTreeNode): MoveTreeNode | undefined {
  for (const child of parent.children) {
    if (child === target) return parent;
    const ancestor = findParent(child, target);
    if (ancestor) return ancestor;
  }
  return undefined;
}

function containsNode(root: MoveTreeNode, target: MoveTreeNode): boolean {
  return root === target || root.children.some((child) => containsNode(child, target));
}

function hasTreeContent(node: MoveTreeNode): boolean {
  return !!node.move || !!node.comment || !!node.symbols?.length || node.children.some(hasTreeContent);
}

function treeFor(pgn: string) {
  try {
    return { tree: parseMoveTree(pgn), error: '' };
  } catch (reason) {
    return { tree: null, error: reason instanceof Error ? reason.message : 'Could not parse this game.' };
  }
}

function formatEngineScore(result?: EngineResult) {
  if (!result) return '—';
  if (result.score.kind === 'mate') return `${result.score.value < 0 ? '-' : ''}M${Math.abs(result.score.value)}`;
  const pawns = result.score.value / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

function whiteScorePercent(result?: EngineResult) {
  if (!result) return 50;
  if (result.score.kind === 'mate') return result.score.value > 0 ? 100 : result.score.value < 0 ? 0 : 50;
  return Math.max(3, Math.min(97, 100 / (1 + Math.exp(-result.score.value * Math.LN10 / 400))));
}

function annotationTone(symbol: string) {
  if (symbol === '!' || symbol === '!!') return 'positive';
  if (symbol === '?' || symbol === '??') return 'negative';
  return 'caution';
}

function principalVariationSan(position: ReturnType<typeof positionForNode>, pv: string[]) {
  const line = position.clone();
  return pv.slice(0, 12).flatMap((uci) => {
    const move = parseUci(uci);
    if (!move || !line.isLegal(move)) return [];
    const san = makeSan(line, move);
    line.play(move);
    return [san];
  }).join(' ');
}

function downloadPgn(pgn: string, filename: string) {
  const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AnalysisBoardView({
  game,
  onBack,
  onOpenGames = onBack,
  onSetupPosition,
  onChoosePositionForSparring,
  onGameChange,
  onPersist,
  navigationLabel = 'Games',
  headingLabel = 'ANALYSIS',
  studyWorkspace,
  gameSessionKey,
  initialEngineEnabled = false,
}: AnalysisBoardViewProps) {
  const parsed = useMemo(() => treeFor(game.pgn), [game.pgn]);
  const [tree, setTree] = useState<MoveTree | null>(parsed.tree);
  const [current, setCurrent] = useState<MoveTreeNode | null>(parsed.tree?.root || null);
  const [flipped, setFlipped] = useState(game.headers.Orientation === 'black');
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [moveError, setMoveError] = useState('');
  const [engineEnabled, setEngineEnabled] = useState(initialEngineEnabled);
  const [engineDepth, setEngineDepth] = useState(10);
  const [engineLinesCount, setEngineLinesCount] = useState(3);
  const [engineResults, setEngineResults] = useState<EngineResult[]>([]);
  const [engineError, setEngineError] = useState('');
  const [promotionRequest, setPromotionRequest] = useState<{ from: string; to: string } | null>(null);
  const [boardRevision, setBoardRevision] = useState(0);
  const [studyPickerOpen, setStudyPickerOpen] = useState(false);
  const [availableStudies, setAvailableStudies] = useState<StudyRecord[]>([]);
  const [selectedStudyId, setSelectedStudyId] = useState('');
  const [newStudyTitle, setNewStudyTitle] = useState('');
  const [studyActionError, setStudyActionError] = useState('');
  const [studyActionMessage, setStudyActionMessage] = useState('');
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const chapterPgnRef = useRef<HTMLTextAreaElement>(null);
  const gameSessionRef = useRef(gameSessionKey);
  const [chapterImportError, setChapterImportError] = useState('');
  const [chapterImporting, setChapterImporting] = useState(false);

  useEffect(() => {
    if (!gameSessionKey || gameSessionRef.current === gameSessionKey) return;
    gameSessionRef.current = gameSessionKey;
    setTree(parsed.tree);
    setCurrent(parsed.tree?.root || null);
    setFlipped(game.headers.Orientation === 'black');
    setBoardRevision((revision) => revision + 1);
    setSaveState('saved');
    setMoveError('');
  }, [gameSessionKey]);

  if (!tree || !current) {
    return (
      <main className="screen analysis-board-screen">
        <button className="back-link" onClick={onBack}>‹ {navigationLabel}</button>
        <h1>Unable to open game</h1>
        <p className="error-message">{parsed.error}</p>
      </main>
    );
  }

  const activeTree = tree as MoveTree;
  const activeNode = current as MoveTreeNode;
  const position = useMemo(() => positionForNode(activeTree, activeNode), [activeTree, activeNode]);
  const destinations = useMemo(() => new Map([...position.allDests()].map(([from, to]) => {
    const piece = position.board.get(from);
    const castlingRooks = position.castles.rook[position.turn];
    const displayDestinations = Array.from(to, (square) => {
      if (piece?.role !== 'king') return square;
      if (square === castlingRooks.a) return kingCastlesTo(position.turn, 'a');
      if (square === castlingRooks.h) return kingCastlesTo(position.turn, 'h');
      return square;
    });
    return [from, displayDestinations];
  })), [position]);
  const lastMove = useMemo<[Key, Key] | undefined>(() => {
    const last = activeNode.move ? parseUci(activeNode.move.uci) : undefined;
    return last && 'from' in last ? [makeSquare(last.from), makeSquare(last.to)] : undefined;
  }, [activeNode.move?.uci]);
  const commentShapes = useMemo(() => splitComment(activeNode.comment).shapes, [activeNode.comment]);
  const bestResult = engineResults.find((result) => result.line === 1);
  const moveAnnotation = activeNode.move && activeNode.symbols?.length
    ? (() => {
      const move = parseUci(activeNode.move!.uci);
      const symbol = activeNode.symbols![0];
      return move && 'from' in move ? { square: makeSquare(move.to), symbol, tone: annotationTone(symbol) } : undefined;
    })()
    : undefined;
  const engineArrows = useMemo(() => engineResults.slice(0, 3).flatMap((result) => {
    const move = result.pv[0] ? parseUci(result.pv[0]) : undefined;
    if (!move || !('from' in move)) return [];
    return [{
      orig: makeSquare(move.from),
      dest: makeSquare(move.to),
      brush: result.line === 1 ? 'green' : result.line === 2 ? 'paleGreen' : 'darkGreen',
      ...(result.line === 1 ? { modifiers: { lineWidth: 15 } } : {}),
    }];
  }), [engineResults]);

  useEffect(() => {
    if (!engineEnabled) {
      setEngineResults([]);
      setEngineError('');
      void stopAnalysis();
      return;
    }

    let active = true;
    setEngineResults([]);
    setEngineError('');
    const unsubscribe = subscribeToResults((result) => {
      if (!active) return;
      setEngineResults((previous) => [...previous.filter((item) => item.line !== result.line), result].sort((a, b) => a.line - b.line));
    });
    const unsubscribeError = subscribeToErrors((error) => {
      if (active) setEngineError(error.message);
    });
    void setMultiPv(engineLinesCount)
      .then(() => active ? startAnalysis(activeNode.fen, engineDepth) : undefined)
      .catch((reason: unknown) => {
        if (active) setEngineError(reason instanceof Error ? reason.message : 'Stockfish could not start.');
      });
    return () => {
      active = false;
      unsubscribe();
      unsubscribeError();
      void stopAnalysis();
    };
  }, [engineEnabled, activeNode.fen, engineDepth, engineLinesCount]);

  function saveTree(nextTree: MoveTree = activeTree) {
    setTree({ ...nextTree });
    const pgn = exportMoveTree(nextTree);
    const headers = nextTree.headers;
    const updatedGame: StoredGame = {
      ...game,
      pgn,
      headers,
      white: headers.White ?? game.white,
      black: headers.Black ?? game.black,
      result: headers.Result || '*',
      event: headers.Event ?? game.event,
      date: headers.Date ?? game.date,
    };
    onGameChange?.(updatedGame);
    if (!onPersist && game.id === undefined) return;
    setSaveState('saving');
    saveQueue.current = saveQueue.current
      .catch(() => undefined)
      .then(async () => {
        if (onPersist) {
          await onPersist(updatedGame);
        } else if (game.id !== undefined) {
          const updated = await db.games.update(game.id, {
            pgn,
            headers,
            white: updatedGame.white,
            black: updatedGame.black,
            result: updatedGame.result,
            event: updatedGame.event,
            date: updatedGame.date,
          });
          if (!updated) throw new Error('This game no longer exists in the library.');
        }
        setSaveState('saved');
      })
      .catch(() => setSaveState('error'));
  }

  function commitMove(from: string, to: string, promotion = '') {
    const uci = `${from}${to}${promotion}`;
    const existing = activeNode.children.find((child) => child.move?.uci === uci);
    if (existing) {
      setCurrent(existing);
      setMoveError('');
      return;
    }

    try {
      const variation = addMove(activeTree, activeNode, uci);
      setCurrent(variation);
      setMoveError('');
      saveTree();
    } catch (reason) {
      setMoveError(reason instanceof Error ? reason.message : 'Could not add that move.');
    }
  }

  function handleBoardMove(from: string, to: string) {
    const fromSquare = parseSquare(from);
    const toSquare = parseSquare(to);
    const piece = fromSquare === undefined ? undefined : position.board.get(fromSquare);
    if (piece?.role === 'king' && fromSquare !== undefined && toSquare !== undefined && Math.abs((toSquare % 8) - (fromSquare % 8)) === 2) {
      const side = toSquare < fromSquare ? 'a' : 'h';
      const rookSquare = position.castles.rook[position.turn][side];
      if (rookSquare !== undefined) to = makeSquare(rookSquare);
    }
    if (piece?.role === 'pawn' && (to.endsWith('8') || to.endsWith('1'))) {
      setPromotionRequest({ from, to });
      setBoardRevision((revision) => revision + 1);
      return;
    }
    commitMove(from, to);
  }

  function choosePromotion(role: 'queen' | 'rook' | 'bishop' | 'knight') {
    if (!promotionRequest) return;
    const code = { queen: 'q', rook: 'r', bishop: 'b', knight: 'n' }[role];
    commitMove(promotionRequest.from, promotionRequest.to, code);
    setPromotionRequest(null);
  }

  function resetToStart() {
    if (hasTreeContent(activeTree.root) && !window.confirm('Reset to the standard starting position and clear this move tree and its annotations?')) return;
    const headers: Record<string, string> = { ...activeTree.headers, Result: '*' };
    delete headers.FEN;
    delete headers.SetUp;
    const resetTree: MoveTree = { headers, root: { fen: INITIAL_FEN, children: [] } };
    setCurrent(resetTree.root);
    setFlipped(false);
    setPromotionRequest(null);
    setBoardRevision((revision) => revision + 1);
    setMoveError('');
    saveTree(resetTree);
  }

  function addEngineLine(pv: string[]) {
    if (!pv.length) return;
    try {
      let branch = activeNode;
      let firstMove: MoveTreeNode | undefined;
      for (const uci of pv.slice(0, 12)) {
        branch = addMove(activeTree, branch, uci);
        firstMove ||= branch;
      }
      if (firstMove) {
        setCurrent(firstMove);
        setMoveError('');
        saveTree();
      }
    } catch (reason) {
      setMoveError(reason instanceof Error ? reason.message : 'Could not add that engine line.');
    }
  }

  function handleComment(comment: string) {
    setNodeComment(activeNode, replaceCommentText(activeNode.comment, comment));
    saveTree();
  }

  function handleSymbol(symbol?: string) {
    setNodeSymbol(activeNode, symbol);
    saveTree();
  }

  function handlePromote(parent: MoveTreeNode, childIndex: number) {
    if (promoteVariation(parent, childIndex)) saveTree();
  }

  function handleDelete(parent: MoveTreeNode, childIndex: number) {
    const removed = parent.children[childIndex];
    if (!removed || !deleteVariation(parent, childIndex)) return;
    if (containsNode(removed, activeNode)) setCurrent(parent);
    saveTree();
  }

  function goPrevious() {
    setCurrent(findParent(activeTree.root, activeNode) || activeTree.root);
  }

  function goNext() {
    if (activeNode.children[0]) setCurrent(activeNode.children[0]);
  }

  function goLast() {
    let node = activeTree.root;
    while (node.children[0]) node = node.children[0];
    setCurrent(node);
  }

  function exportPgn() {
    downloadPgn(
      exportMoveTree(activeTree),
      `pocket-board-${(game.event || 'game').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pgn`,
    );
  }

  async function openStudyPicker() {
    setStudyActionError('');
    setStudyActionMessage('');
    try {
      const savedStudies = await db.studies.orderBy('updatedAt').reverse().toArray();
      setAvailableStudies(savedStudies);
      setSelectedStudyId(savedStudies[0]?.id?.toString() || '');
      setNewStudyTitle(game.event && game.event !== 'Analysis' ? game.event : `${game.white} vs ${game.black}`);
      setStudyPickerOpen(true);
    } catch (reason) {
      setStudyActionError(reason instanceof Error ? reason.message : 'Could not open the study library.');
    }
  }

  async function addCurrentGameToStudy() {
    setStudyActionError('');
    const headers = activeTree.headers;
    const chapter: StudyChapter = {
      id: crypto.randomUUID(),
      pgn: exportMoveTree(activeTree),
      title: game.event || 'Chapter',
      headers,
      white: headers.White ?? game.white,
      black: headers.Black ?? game.black,
      result: headers.Result || '*',
      event: headers.Event ?? game.event,
      date: headers.Date ?? game.date,
      importedAt: Date.now(),
    };
    try {
      if (selectedStudyId) {
        const study = availableStudies.find((item) => item.id?.toString() === selectedStudyId);
        if (!study?.id) throw new Error('Choose a study from the list.');
        const chapters = [...study.chapters, chapter];
        const updatedAt = Date.now();
        const updated = await db.studies.update(study.id, { chapters, updatedAt });
        if (!updated) throw new Error('This study no longer exists in the library.');
        setStudyActionMessage(`Added this game to “${study.title}”.`);
      } else {
        const title = newStudyTitle.trim();
        if (!title) throw new Error('Enter a title for the new study.');
        const now = Date.now();
        await db.studies.add({ title, tags: [], createdAt: now, updatedAt: now, chapters: [chapter] });
        setStudyActionMessage(`Created “${title}” and added this game.`);
      }
      setStudyPickerOpen(false);
    } catch (reason) {
      setStudyActionError(reason instanceof Error ? reason.message : 'Could not add this game to a study.');
    }
  }

  function updateHeader(name: string, value: string) {
    saveTree({ ...activeTree, headers: { ...activeTree.headers, [name]: value } });
  }

  const headerLabels: Record<string, string> = {
    Event: 'Event',
    Site: 'Site',
    Date: 'Date',
    Round: 'Round',
    White: 'White',
    Black: 'Black',
    Result: 'Result',
    WhiteElo: 'White Elo',
    BlackElo: 'Black Elo',
    ECO: 'ECO',
    Opening: 'Opening',
  };
  const displayedHeaders = [...new Set([...Object.keys(headerLabels), ...Object.keys(activeTree.headers)])];

  async function importChapterText() {
    if (!studyWorkspace || !chapterPgnRef.current) return;
    setChapterImporting(true);
    setChapterImportError('');
    try {
      await studyWorkspace.onAddChapters(chapterPgnRef.current.value);
      chapterPgnRef.current.value = '';
    } catch (reason) {
      setChapterImportError(reason instanceof Error ? reason.message : 'Could not add PGN chapters.');
    } finally {
      setChapterImporting(false);
    }
  }

  async function addNewChapter() {
    if (!studyWorkspace) return;
    setChapterImporting(true);
    setChapterImportError('');
    try {
      await studyWorkspace.onAddNewChapter();
    } catch (reason) {
      setChapterImportError(reason instanceof Error ? reason.message : 'Could not create a new chapter.');
    } finally {
      setChapterImporting(false);
    }
  }

  return (
    <main className="screen analysis-board-screen">
      {studyWorkspace && <section className="study-workspace-header" aria-label="Study details">
        <div className="study-workspace-field study-title-field">
          <label htmlFor={`study-title-${studyWorkspace.id}`}>Study</label>
          <input
            id={`study-title-${studyWorkspace.id}`}
            key={`study-title-${studyWorkspace.id}`}
            defaultValue={studyWorkspace.title}
            aria-label="Study title"
            onBlur={(event) => {
              const title = event.currentTarget.value.trim();
              if (title && title !== studyWorkspace.title) void studyWorkspace.onStudyTitleChange(title);
              else if (!title) event.currentTarget.value = studyWorkspace.title;
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </div>
        <div className="study-workspace-field chapter-title-field">
          <label htmlFor={`chapter-title-${studyWorkspace.chapterId}`}>Current chapter</label>
          <input
            id={`chapter-title-${studyWorkspace.chapterId}`}
            key={`chapter-title-${studyWorkspace.chapterId}`}
            defaultValue={studyWorkspace.chapterTitle}
            aria-label="Current chapter title"
            onBlur={(event) => {
              const title = event.currentTarget.value.trim();
              if (title && title !== studyWorkspace.chapterTitle) void studyWorkspace.onChapterTitleChange(title);
              else if (!title) event.currentTarget.value = studyWorkspace.chapterTitle;
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </div>
      </section>}
      <div className="analysis-board-toolbar">
        <button className="back-link" onClick={onOpenGames}>‹ {navigationLabel}</button>
        <div className="analysis-toolbar-actions">
          {studyWorkspace && <>
            <button className="analysis-toolbar-button" onClick={studyWorkspace.onExportStudy}>Export study</button>
            <button className="analysis-toolbar-button study-delete-button" onClick={studyWorkspace.onDeleteStudy}>Delete study</button>
          </>}
          <button className="analysis-toolbar-button" onClick={() => onSetupPosition?.(activeNode.fen)}>Set up position</button>
          {onChoosePositionForSparring && <button className="analysis-toolbar-button" onClick={() => onChoosePositionForSparring(activeNode.fen)}>Choose this position for Sparring</button>}
          <button className="analysis-toolbar-button reset-analysis" onClick={resetToStart}>Reset</button>
          {!studyWorkspace && <button className="analysis-toolbar-button add-to-study-button" onClick={() => void openStudyPicker()}>Add to study</button>}
          <button className="secondary-button analysis-export" onClick={exportPgn}>Export PGN <span>↓</span></button>
        </div>
      </div>
      {!studyWorkspace && <header className="analysis-game-heading">
        <p className="eyebrow">{headingLabel}</p>
        <h1>{game.event}</h1>
        <p>{game.white} <span>vs</span> {game.black} <b>{game.result}</b></p>
      </header>}
      <div className="analysis-save-status" role="status">{saveState === 'saving' ? 'Saving changes…' : saveState === 'error' ? 'Could not save changes' : 'Saved locally'}</div>
      <div className="analysis-layout">
        <section className="analysis-board-column" aria-label="Analysis board">
          <section className="engine-controls">
            <div className="engine-toggle-copy"><strong>Engine</strong><small>{engineEnabled ? 'On' : 'Off'} · Stockfish on this device</small></div>
            <button className={`switch${engineEnabled ? ' on' : ''}`} role="switch" aria-checked={engineEnabled} aria-label="Toggle Stockfish analysis" onClick={() => setEngineEnabled((enabled) => !enabled)}><span /></button>
            <label className="engine-setting"><span>Depth</span><select value={engineDepth} onChange={(event) => setEngineDepth(Number(event.target.value))} disabled={!engineEnabled}>{[8, 10, 12, 15, 18, 20].map((depth) => <option value={depth} key={depth}>{depth}</option>)}</select></label>
            <label className="engine-setting"><span>Lines</span><select value={engineLinesCount} onChange={(event) => setEngineLinesCount(Number(event.target.value))} disabled={!engineEnabled}>{[1, 2, 3].map((count) => <option value={count} key={count}>{count}</option>)}</select></label>
          </section>
          {engineError && <p className="error-message engine-error" role="alert">{engineError}</p>}
          <div className={`analysis-engine-board${engineEnabled ? ' engine-active' : ''}`}>
            {engineEnabled && <aside className="eval-bar" aria-label={`Evaluation ${formatEngineScore(bestResult)}`}><div className="eval-track"><span style={{ height: `${100 - whiteScorePercent(bestResult)}%` }} /></div><strong>{formatEngineScore(bestResult)}</strong></aside>}
            <ChessBoard
              fen={activeNode.fen}
              turnColor={position.turn}
              orientation={flipped ? 'black' : 'white'}
              lastMove={lastMove}
              destinations={destinations}
              bestMoves={engineEnabled ? engineArrows : commentShapes}
              positionKey={boardRevision}
              annotation={moveAnnotation}
              autoCastle
              movable
              onMove={handleBoardMove}
            />
            {promotionRequest && <div className="promotion-backdrop board-promotion-backdrop"><section className="promotion-picker" role="dialog" aria-modal="true" aria-label="Choose promotion piece"><h2>Promote pawn</h2><div>{(['queen', 'rook', 'bishop', 'knight'] as const).map((role) => <button key={role} onClick={() => choosePromotion(role)}>{role}</button>)}</div><button className="quiet-button" onClick={() => { setPromotionRequest(null); setBoardRevision((revision) => revision + 1); }}>Cancel</button></section></div>}
          </div>
          {moveError && <p className="error-message analysis-move-error" role="alert">{moveError}</p>}
          <div className="analysis-board-controls">
            <button aria-label="First move" title="First move" onClick={() => setCurrent(activeTree.root)}>⇤</button>
            <button aria-label="Previous move" title="Previous move" onClick={goPrevious} disabled={activeNode === activeTree.root}>‹</button>
            <span>{activeNode.move?.san || 'Start'} <small>· {activeNode.fen.split(' ')[5]}</small></span>
            <button aria-label="Next move" title="Next move" onClick={goNext} disabled={!activeNode.children.length}>›</button>
            <button aria-label="Last move" title="Last move" onClick={goLast}>⇥</button>
            <button className="flip-analysis-board" onClick={() => setFlipped((value) => !value)}>Flip</button>
          </div>
          <MoveAnnotationPanel node={activeNode} onComment={handleComment} onSymbol={handleSymbol} />
        </section>
        <aside className="analysis-sidebar" aria-label="Game notation and engine analysis">
          {studyWorkspace && <section className="study-chapters-panel">
            <div className="analysis-section-heading"><h2>Chapters</h2><span>{studyWorkspace.chapters.length}</span></div>
            <ol className="study-workspace-chapters">
              {studyWorkspace.chapters.map((chapter, index) => (
                <li key={chapter.id} className={chapter.id === studyWorkspace.chapterId ? 'active' : ''}>
                  <button onClick={() => studyWorkspace.onSelectChapter(chapter.id)} aria-current={chapter.id === studyWorkspace.chapterId ? 'page' : undefined}>
                    <span className="study-chapter-number">{index + 1}</span>
                    <span className="study-chapter-copy"><strong>{chapter.title}</strong><small>{chapter.white} vs {chapter.black} · {chapter.result}</small></span>
                    <span className="open-chevron" aria-hidden="true">›</span>
                  </button>
                  <button className="study-chapter-export" onClick={() => downloadPgn(chapter.pgn, `study-chapter-${index + 1}.pgn`)} aria-label={`Export ${chapter.title} as PGN`}>↓</button>
                </li>
              ))}
            </ol>
            <div className="study-chapter-import">
              <button className="secondary-button" onClick={() => void addNewChapter()} disabled={chapterImporting}>Add new chapter</button>
              <details className="paste-panel">
                <summary>Import PGN chapters</summary>
                <textarea ref={chapterPgnRef} rows={4} aria-label="Paste PGN games to add as chapters" placeholder={'[Event "Casual game"]\n[White "Player one"]\n[Black "Player two"]\n\n1. e4 e5 ...'} />
                <button className="secondary-button" onClick={() => void importChapterText()} disabled={chapterImporting}>Add chapters</button>
              </details>
              {chapterImportError && <p className="error-message" role="alert">{chapterImportError}</p>}
            </div>
          </section>}
          <AnalysisMoveList root={activeTree.root} current={activeNode} onSelect={setCurrent} onPromote={handlePromote} onDelete={handleDelete} />
          {engineEnabled && <section className="engine-lines">
            <div className="analysis-section-heading"><h2>Engine lines</h2><span>{bestResult ? `Depth ${bestResult.depth}` : 'Thinking…'}</span></div>
            <div className="engine-arrow-legend"><span><i className="priority-one" /> Best</span><span><i className="priority-two" /> 2nd</span><span><i className="priority-three" /> 3rd</span></div>
            {engineResults.map((result) => <button className="engine-line" key={result.line} onClick={() => addEngineLine(result.pv)}><small className={`engine-priority engine-priority-${result.line}`}>{result.line}</small><strong>{formatEngineScore(result)}</strong><span>{principalVariationSan(position, result.pv)}</span><small>{result.depth}</small></button>)}
            {engineResults.length === 0 && <p className="muted-copy">Stockfish is evaluating this position.</p>}
          </section>}
          <section className="analysis-headers">
            <div className="analysis-section-heading"><h2>Game headers</h2><span>{Object.keys(activeTree.headers).length}</span></div>
            <dl>{displayedHeaders.map((name) => {
              const label = headerLabels[name] || name;
              const inputId = `pgn-header-${name}`;
              return <div key={name}>
                <dt><label htmlFor={inputId}>{label}</label></dt>
                <dd>{name === 'Result' ? <select
                  id={inputId}
                  value={activeTree.headers.Result || '*'}
                  aria-label={`${label} PGN header`}
                  onChange={(event) => updateHeader(name, event.target.value)}
                >
                  {activeTree.headers.Result && !['1-0', '0-1', '1/2-1/2', '*'].includes(activeTree.headers.Result) && <option value={activeTree.headers.Result}>{activeTree.headers.Result}</option>}
                  {['1-0', '0-1', '1/2-1/2', '*'].map((result) => <option value={result} key={result}>{result}</option>)}
                </select> : <input
                  id={inputId}
                  defaultValue={activeTree.headers[name] || ''}
                  aria-label={`${label} PGN header`}
                  onBlur={(event) => {
                    if (event.currentTarget.value !== (activeTree.headers[name] || '')) updateHeader(name, event.currentTarget.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />}</dd>
              </div>;
            })}</dl>
          </section>
        </aside>
      </div>
      {studyActionMessage && <p className="success-message analysis-study-message" role="status">{studyActionMessage}</p>}
      {studyActionError && <p className="error-message analysis-study-message" role="alert">{studyActionError}</p>}
      {studyPickerOpen && <div className="promotion-backdrop"><section className="promotion-picker study-picker" role="dialog" aria-modal="true" aria-labelledby="study-picker-title">
        <h2 id="study-picker-title">Add game to a study</h2>
        <label className="study-picker-field"><span>Existing study</span><select value={selectedStudyId} onChange={(event) => setSelectedStudyId(event.target.value)}><option value="">Create a new study</option>{availableStudies.map((study) => <option key={study.id} value={study.id}>{study.title} · {study.chapters.length} {study.chapters.length === 1 ? 'game' : 'games'}</option>)}</select></label>
        {!selectedStudyId && <label className="study-picker-field"><span>New study title</span><input value={newStudyTitle} onChange={(event) => setNewStudyTitle(event.target.value)} /></label>}
        {studyActionError && <p className="error-message" role="alert">{studyActionError}</p>}
        <div className="study-picker-actions"><button className="secondary-button" onClick={() => setStudyPickerOpen(false)}>Cancel</button><button className="primary-button" onClick={() => void addCurrentGameToStudy()}>Add game</button></div>
      </section></div>}
    </main>
  );
}