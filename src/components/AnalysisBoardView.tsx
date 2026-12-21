import { kingCastlesTo, makeSquare, parseSquare, parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import { INITIAL_FEN } from 'chessops/fen';
import type { Color } from 'chessops/types';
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
import AnalysisMoveList, { moveLabel } from './AnalysisMoveList';
import ChessBoard from './ChessBoard';
import HoldButton from './HoldButton';
import MoveAnnotationPanel from './MoveAnnotationPanel';
import Sheet, { ActionSheet, MoreMenu, type SheetAction } from './Sheet';

interface AnalysisBoardViewProps {
  game: StoredGame;
  title: string;
  backLabel: string;
  onBack: () => void;
  onSpar: (fen: string, color: Color) => void;
  onSetupPosition?: (fen: string) => void;
  onGameChange?: (game: StoredGame) => void;
  /** Saves a chapter back to its study. Without it, the game can be added to a study instead. */
  onPersist?: (game: StoredGame) => Promise<void>;
  menuActions?: SheetAction[];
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
  title,
  backLabel,
  onBack,
  onSpar,
  onSetupPosition,
  onGameChange,
  onPersist,
  menuActions = [],
}: AnalysisBoardViewProps) {
  const parsed = useMemo(() => treeFor(game.pgn), [game.pgn]);
  const [tree, setTree] = useState<MoveTree | null>(parsed.tree);
  const [current, setCurrent] = useState<MoveTreeNode | null>(parsed.tree?.root || null);
  const [flipped, setFlipped] = useState(game.headers.Orientation === 'black');
  const [saveState, setSaveState] = useState<'saved' | 'error'>('saved');
  const [moveError, setMoveError] = useState('');
  const [engineEnabled, setEngineEnabled] = useState(false);
  const [engineDepth, setEngineDepth] = useState(10);
  const [engineLinesCount, setEngineLinesCount] = useState(3);
  const [engineResults, setEngineResults] = useState<EngineResult[]>([]);
  const [engineError, setEngineError] = useState('');
  const [promotionRequest, setPromotionRequest] = useState<{ from: string; to: string } | null>(null);
  const [boardRevision, setBoardRevision] = useState(0);
  const [openSheet, setOpenSheet] = useState<'note' | 'details' | 'engine' | 'study' | null>(null);
  const [heldMove, setHeldMove] = useState<{ node: MoveTreeNode; parent: MoveTreeNode; index: number } | null>(null);
  const [availableStudies, setAvailableStudies] = useState<StudyRecord[]>([]);
  const [selectedStudyId, setSelectedStudyId] = useState('');
  const [newStudyTitle, setNewStudyTitle] = useState('');
  const [studyActionError, setStudyActionError] = useState('');
  const [studyActionMessage, setStudyActionMessage] = useState('');
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  if (!tree || !current) {
    return (
      <main className="screen stack">
        <button type="button" className="back-link" onClick={onBack}>‹ {backLabel}</button>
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
      setOpenSheet('study');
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
      setOpenSheet(null);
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

  const note = splitComment(activeNode.comment).text;
  const orientation: Color = flipped ? 'black' : 'white';
  const players = !onPersist && (game.white !== 'White' || game.black !== 'Black') ? `${game.white} vs ${game.black}, ${game.result}` : '';

  return (
    <main className="screen stack">
      <div className="screen-top">
        <button type="button" className="back-link" onClick={onBack}>‹ {backLabel}</button>
        <MoreMenu title="This board" note="Hold ‹ or › for the first or last move. Hold a move for its options." actions={[
          { label: 'Flip the board', onSelect: () => setFlipped((value) => !value) },
          ...menuActions,
          ...(onPersist ? [] : [{ label: 'Add to a study', onSelect: () => void openStudyPicker() }]),
          { label: 'Export as PGN', onSelect: exportPgn },
          ...(onSetupPosition ? [{ label: 'Set up a position', onSelect: () => onSetupPosition(activeNode.fen) }] : []),
          { label: 'Game details', detail: 'Players, date, result, opening', onSelect: () => setOpenSheet('details') },
          { label: 'Engine settings', detail: `Depth ${engineDepth}, ${engineLinesCount} ${engineLinesCount === 1 ? 'line' : 'lines'}`, onSelect: () => setOpenSheet('engine') },
          { label: 'Clear all moves', danger: true, onSelect: resetToStart },
        ]} />
      </div>
      <header>
        <h1>{title}</h1>
        {players && <p className="note">{players}</p>}
      </header>
      {saveState === 'error' && <p className="error-message" role="alert">Could not save changes</p>}
      <div className="analysis-board-area">
        <div className={`analysis-engine-board${engineEnabled ? ' engine-active' : ''}`}>
          {engineEnabled && <aside className="eval-bar" aria-label={`Evaluation ${formatEngineScore(bestResult)}`}><div className="eval-track"><span style={{ height: `${100 - whiteScorePercent(bestResult)}%` }} /></div><strong>{formatEngineScore(bestResult)}</strong></aside>}
          <ChessBoard
            fen={activeNode.fen}
            turnColor={position.turn}
            orientation={orientation}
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
        <div className="board-nav">
          <HoldButton aria-label="Previous move" onClick={goPrevious} onHold={() => setCurrent(activeTree.root)} disabled={activeNode === activeTree.root}>‹</HoldButton>
          <strong>{moveLabel(activeNode)}</strong>
          <HoldButton aria-label="Next move" onClick={goNext} onHold={goLast} disabled={!activeNode.children.length}>›</HoldButton>
          <span>Engine</span>
          <button type="button" className={`switch${engineEnabled ? ' on' : ''}`} role="switch" aria-checked={engineEnabled} aria-label="Engine" onClick={() => setEngineEnabled((enabled) => !enabled)}><span /></button>
        </div>
      </div>
      {moveError && <p className="error-message" role="alert">{moveError}</p>}
      {engineError && <p className="error-message" role="alert">{engineError}</p>}
      {studyActionMessage && <p className="success-message" role="status">{studyActionMessage}</p>}
      {studyActionError && openSheet !== 'study' && <p className="error-message" role="alert">{studyActionError}</p>}
      {engineEnabled && <section className="engine-lines" aria-label="Engine lines">
        {engineResults.map((result) => <button type="button" className="engine-line" key={result.line} aria-label={`Add line ${result.line} to the moves`} onClick={() => addEngineLine(result.pv)}><strong>{formatEngineScore(result)}</strong><span>{principalVariationSan(position, result.pv)}</span></button>)}
        <p className="note">{engineResults.length ? 'Tap a line to add it.' : 'Thinking…'}</p>
      </section>}
      {note && <blockquote className="daily-quote">{note}</blockquote>}
      <div className="button-pair">
        <button type="button" className="secondary-button" onClick={() => setOpenSheet('note')}>{note ? 'Edit note' : 'Add a note'}</button>
        <button type="button" className="primary-button" onClick={() => onSpar(activeNode.fen, orientation)}>Spar from here</button>
      </div>
      <AnalysisMoveList root={activeTree.root} current={activeNode} onSelect={setCurrent} onHold={(node, parent, index) => setHeldMove({ node, parent, index })} />

      {heldMove && <ActionSheet title={moveLabel(heldMove.node)} onClose={() => setHeldMove(null)} actions={[
        { label: 'Edit note', onSelect: () => { setCurrent(heldMove.node); setOpenSheet('note'); } },
        ...(heldMove.index > 0 ? [
          { label: 'Make main line', onSelect: () => handlePromote(heldMove.parent, heldMove.index) },
          { label: 'Delete variation', danger: true, onSelect: () => handleDelete(heldMove.parent, heldMove.index) },
        ] : []),
      ]} />}
      {openSheet === 'note' && <Sheet title={activeNode.move ? `Note on ${moveLabel(activeNode)}` : 'Note on the start'} onClose={() => setOpenSheet(null)}>
        <MoveAnnotationPanel node={activeNode} onComment={handleComment} onSymbol={handleSymbol} />
      </Sheet>}
      {openSheet === 'engine' && <Sheet title="Engine" onClose={() => setOpenSheet(null)}>
        <div className="stack">
          <label className="field inline"><span>Depth</span><select className="text-input" value={engineDepth} onChange={(event) => setEngineDepth(Number(event.target.value))}>{[8, 10, 12, 15, 18, 20].map((depth) => <option value={depth} key={depth}>{depth}</option>)}</select></label>
          <label className="field inline"><span>Lines</span><select className="text-input" value={engineLinesCount} onChange={(event) => setEngineLinesCount(Number(event.target.value))}>{[1, 2, 3].map((count) => <option value={count} key={count}>{count}</option>)}</select></label>
        </div>
      </Sheet>}
      {openSheet === 'details' && <Sheet title="Game details" onClose={() => setOpenSheet(null)}>
        <div className="stack">
          {displayedHeaders.map((name) => <label className="field inline" key={name}>
            <span>{headerLabels[name] || name}</span>
            {name === 'Result' ? <select className="text-input" value={activeTree.headers.Result || '*'} onChange={(event) => updateHeader(name, event.target.value)}>
              {activeTree.headers.Result && !['1-0', '0-1', '1/2-1/2', '*'].includes(activeTree.headers.Result) && <option value={activeTree.headers.Result}>{activeTree.headers.Result}</option>}
              {['1-0', '0-1', '1/2-1/2', '*'].map((result) => <option value={result} key={result}>{result}</option>)}
            </select> : <input
              className="text-input"
              defaultValue={activeTree.headers[name] || ''}
              onBlur={(event) => {
                if (event.currentTarget.value !== (activeTree.headers[name] || '')) updateHeader(name, event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />}
          </label>)}
        </div>
      </Sheet>}
      {openSheet === 'study' && <Sheet title="Add to a study" onClose={() => setOpenSheet(null)}>
        <div className="stack">
          <label className="field"><span>Study</span><select className="text-input" value={selectedStudyId} onChange={(event) => setSelectedStudyId(event.target.value)}><option value="">A new study</option>{availableStudies.map((study) => <option key={study.id} value={study.id}>{study.title}</option>)}</select></label>
          {!selectedStudyId && <label className="field"><span>Name</span><input className="text-input" value={newStudyTitle} onChange={(event) => setNewStudyTitle(event.target.value)} /></label>}
          {studyActionError && <p className="error-message" role="alert">{studyActionError}</p>}
          <button type="button" className="primary-button wide" onClick={() => void addCurrentGameToStudy()}>Add game</button>
        </div>
      </Sheet>}
    </main>
  );
}
