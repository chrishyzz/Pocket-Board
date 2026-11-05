import { makeSquare, parseSquare, parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import { INITIAL_FEN } from 'chessops/fen';
import type { Key } from 'chessground/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db, type StoredGame } from '../db';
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
  onGameChange?: (game: StoredGame) => void;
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

export default function AnalysisBoardView({ game, onBack, onOpenGames = onBack, onSetupPosition, onGameChange }: AnalysisBoardViewProps) {
  const parsed = useMemo(() => treeFor(game.pgn), [game.pgn]);
  const [tree, setTree] = useState<MoveTree | null>(parsed.tree);
  const [current, setCurrent] = useState<MoveTreeNode | null>(parsed.tree?.root || null);
  const [flipped, setFlipped] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [moveError, setMoveError] = useState('');
  const [engineEnabled, setEngineEnabled] = useState(true);
  const [engineDepth, setEngineDepth] = useState(10);
  const [engineLinesCount, setEngineLinesCount] = useState(1);
  const [engineResults, setEngineResults] = useState<EngineResult[]>([]);
  const [engineError, setEngineError] = useState('');
  const [promotionRequest, setPromotionRequest] = useState<{ from: string; to: string } | null>(null);
  const [boardRevision, setBoardRevision] = useState(0);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());

  if (!tree || !current) {
    return (
      <main className="screen analysis-board-screen">
        <button className="back-link" onClick={onBack}>‹ Games</button>
        <h1>Unable to open game</h1>
        <p className="error-message">{parsed.error}</p>
      </main>
    );
  }

  const activeTree = tree as MoveTree;
  const activeNode = current as MoveTreeNode;
  const position = useMemo(() => positionForNode(activeTree, activeNode), [activeTree, activeNode]);
  const destinations = useMemo(() => new Map([...position.allDests()].map(([from, to]) => [from, [...to]])), [position]);
  const lastMove = useMemo<[Key, Key] | undefined>(() => {
    const last = activeNode.move ? parseUci(activeNode.move.uci) : undefined;
    return last && 'from' in last ? [makeSquare(last.from), makeSquare(last.to)] : undefined;
  }, [activeNode.move?.uci]);
  const bestResult = engineResults.find((result) => result.line === 1);
  const bestMoveArrow = useMemo<[Key, Key] | undefined>(() => {
    const bestMove = bestResult?.pv[0] ? parseUci(bestResult.pv[0]) : undefined;
    return bestMove && 'from' in bestMove ? [makeSquare(bestMove.from), makeSquare(bestMove.to)] : undefined;
  }, [bestResult?.pv[0]]);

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
      white: headers.White || game.white,
      black: headers.Black || game.black,
      result: headers.Result || '*',
      event: headers.Event || game.event,
      date: headers.Date || game.date,
    };
    onGameChange?.(updatedGame);
    if (game.id === undefined) return;
    setSaveState('saving');
    saveQueue.current = saveQueue.current
      .catch(() => undefined)
      .then(async () => {
        const updated = await db.games.update(game.id!, {
          pgn,
          headers,
          white: updatedGame.white,
          black: updatedGame.black,
          result: updatedGame.result,
          event: updatedGame.event,
          date: updatedGame.date,
        });
        if (!updated) throw new Error('This game no longer exists in the library.');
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
    const piece = fromSquare === undefined ? undefined : position.board.get(fromSquare);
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
    setNodeComment(activeNode, comment);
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
    const url = URL.createObjectURL(new Blob([exportMoveTree(activeTree)], { type: 'application/x-chess-pgn' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `pocket-board-${(game.event || 'game').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pgn`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <main className="screen analysis-board-screen">
      <div className="analysis-board-toolbar">
        <button className="back-link" onClick={onOpenGames}>‹ Games</button>
        <div className="analysis-toolbar-actions">
          <button className="analysis-toolbar-button" onClick={() => onSetupPosition?.(activeNode.fen)}>Set up position</button>
          <button className="analysis-toolbar-button reset-analysis" onClick={resetToStart}>Reset</button>
          <button className="secondary-button analysis-export" onClick={exportPgn}>Export PGN <span>↓</span></button>
        </div>
      </div>
      <header className="analysis-game-heading">
        <p className="eyebrow">ANALYSIS</p>
        <h1>{game.event}</h1>
        <p>{game.white} <span>vs</span> {game.black} <b>{game.result}</b></p>
      </header>
      <div className="analysis-save-status" role="status">{saveState === 'saving' ? 'Saving changes…' : saveState === 'error' ? 'Could not save changes' : 'Saved locally'}</div>
      <div className="analysis-layout">
        <section className="analysis-board-column" aria-label="Analysis board">
          <div className={`analysis-engine-board${engineEnabled ? ' engine-active' : ''}`}>
            {engineEnabled && <aside className="eval-bar" aria-label={`Evaluation ${formatEngineScore(bestResult)}`}><div className="eval-track"><span style={{ height: `${100 - whiteScorePercent(bestResult)}%` }} /></div><strong>{formatEngineScore(bestResult)}</strong></aside>}
            <ChessBoard
              fen={activeNode.fen}
              turnColor={position.turn}
              orientation={flipped ? 'black' : 'white'}
              lastMove={lastMove}
              destinations={destinations}
              bestMove={engineEnabled ? bestMoveArrow : undefined}
              positionKey={boardRevision}
              autoCastle
              movable
              onMove={handleBoardMove}
            />
          </div>
          {promotionRequest && <div className="promotion-backdrop"><section className="promotion-picker" role="dialog" aria-modal="true" aria-label="Choose promotion piece"><h2>Promote pawn</h2><div>{(['queen', 'rook', 'bishop', 'knight'] as const).map((role) => <button key={role} onClick={() => choosePromotion(role)}>{role}</button>)}</div><button className="quiet-button" onClick={() => { setPromotionRequest(null); setBoardRevision((revision) => revision + 1); }}>Cancel</button></section></div>}
          {moveError && <p className="error-message analysis-move-error" role="alert">{moveError}</p>}
          <div className="analysis-board-controls">
            <button aria-label="First move" title="First move" onClick={() => setCurrent(activeTree.root)}>⇤</button>
            <button aria-label="Previous move" title="Previous move" onClick={goPrevious} disabled={activeNode === activeTree.root}>‹</button>
            <span>{activeNode.move?.san || 'Start'} <small>· {activeNode.fen.split(' ')[5]}</small></span>
            <button aria-label="Next move" title="Next move" onClick={goNext} disabled={!activeNode.children.length}>›</button>
            <button aria-label="Last move" title="Last move" onClick={goLast}>⇥</button>
            <button className="flip-analysis-board" onClick={() => setFlipped((value) => !value)}>Flip</button>
          </div>
        </section>
        <aside className="analysis-sidebar" aria-label="Game notation and engine analysis">
          <AnalysisMoveList root={activeTree.root} current={activeNode} onSelect={setCurrent} onPromote={handlePromote} onDelete={handleDelete} />
          <section className="engine-controls">
            <div className="engine-toggle-copy"><strong>Engine</strong><small>{engineEnabled ? 'On' : 'Off'} · Stockfish on this device</small></div>
            <button className={`switch${engineEnabled ? ' on' : ''}`} role="switch" aria-checked={engineEnabled} aria-label="Toggle Stockfish analysis" onClick={() => setEngineEnabled((enabled) => !enabled)}><span /></button>
            <label className="engine-setting"><span>Depth</span><select value={engineDepth} onChange={(event) => setEngineDepth(Number(event.target.value))} disabled={!engineEnabled}>{[8, 10, 12, 15, 18, 20].map((depth) => <option value={depth} key={depth}>{depth}</option>)}</select></label>
            <label className="engine-setting"><span>Lines</span><select value={engineLinesCount} onChange={(event) => setEngineLinesCount(Number(event.target.value))} disabled={!engineEnabled}>{[1, 2, 3].map((count) => <option value={count} key={count}>{count}</option>)}</select></label>
          </section>
          {engineError && <p className="error-message engine-error" role="alert">{engineError}</p>}
          {engineEnabled && <section className="engine-lines">
            <div className="analysis-section-heading"><h2>Engine lines</h2><span>{bestResult ? `Depth ${bestResult.depth}` : 'Thinking…'}</span></div>
            {engineResults.map((result) => <button className="engine-line" key={result.line} onClick={() => addEngineLine(result.pv)}><strong>{formatEngineScore(result)}</strong><span>{principalVariationSan(position, result.pv)}</span><small>{result.depth}</small></button>)}
            {engineResults.length === 0 && <p className="muted-copy">Stockfish is evaluating this position.</p>}
          </section>}
          <MoveAnnotationPanel node={activeNode} onComment={handleComment} onSymbol={handleSymbol} />
          <section className="analysis-headers">
            <div className="analysis-section-heading"><h2>Game headers</h2><span>{Object.keys(activeTree.headers).length}</span></div>
            <dl>{Object.entries(activeTree.headers).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          </section>
        </aside>
      </div>
    </main>
  );
}