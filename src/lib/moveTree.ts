// Manual check: parse a PGN with a brace comment, NAG, and parenthesized line;
// export it, parse the result again, then add/promote/delete a child variation.
import { makeFen } from 'chessops/fen';
import { ChildNode, defaultGame, makePgn, parsePgn, startingPosition, type Game, type Node as PgnNode, type PgnNodeData } from 'chessops/pgn';
import { makeSan, parseSan } from 'chessops/san';
import type { Position } from 'chessops/chess';
import type { Move } from 'chessops/types';
import { makeUci, parseUci } from 'chessops/util';

export interface MoveTreeMove {
  san: string;
  uci: string;
}

export interface MoveTreeNode {
  move?: MoveTreeMove;
  fen: string;
  comment?: string;
  symbols?: string[];
  children: MoveTreeNode[];
}

export interface MoveTree {
  headers: Record<string, string>;
  root: MoveTreeNode;
}

const nagSymbols = new Map<number, string>([
  [1, '!'],
  [2, '?'],
  [3, '!!'],
  [4, '??'],
  [5, '!?'],
  [6, '?!'],
]);
const symbolNags = new Map([...nagSymbols].map(([nag, symbol]) => [symbol, nag]));

function parseSymbols(nags?: number[]) {
  const symbols = nags?.map((nag) => nagSymbols.get(nag) || `$${nag}`);
  return symbols?.length ? symbols : undefined;
}

function encodeSymbols(symbols?: string[]) {
  const nags = symbols?.flatMap((symbol) => {
    const known = symbolNags.get(symbol);
    if (known !== undefined) return [known];
    const numeric = symbol.match(/^\$(\d+)$/);
    return numeric ? [Number(numeric[1])] : [];
  });
  return nags?.length ? nags : undefined;
}

function commentsOf(data: PgnNodeData) {
  const comments = [...(data.startingComments || []), ...(data.comments || [])];
  return comments.length ? comments.join('\n') : undefined;
}

function convertChildren(source: PgnNode<PgnNodeData>, position: Position): MoveTreeNode[] {
  return source.children.map((sourceChild) => {
    const branchPosition = position.clone();
    const move = parseSan(branchPosition, sourceChild.data.san);
    if (!move) throw new Error(`Illegal SAN move in PGN: ${sourceChild.data.san}`);
    const node: MoveTreeNode = {
      move: { san: makeSan(branchPosition, move), uci: makeUci(move) },
      fen: '',
      children: [],
    };
    branchPosition.play(move);
    node.fen = makeFen(branchPosition.toSetup());
    node.comment = commentsOf(sourceChild.data);
    node.symbols = parseSymbols(sourceChild.data.nags);
    node.children = convertChildren(sourceChild, branchPosition);
    return node;
  });
}

export function parseMoveTree(pgn: string): MoveTree {
  const games = parsePgn(pgn);
  if (!games.length) throw new Error('No PGN game was found.');
  if (games.length > 1) throw new Error(`Expected one PGN game, found ${games.length}.`);

  const game = games[0];
  const position = startingPosition(game.headers).unwrap();
  const root: MoveTreeNode = {
    fen: makeFen(position.toSetup()),
    comment: game.comments?.join('\n') || undefined,
    children: convertChildren(game.moves, position),
  };
  return {
    headers: Object.fromEntries(game.headers),
    root,
  };
}

export function positionForNode(tree: MoveTree, node: MoveTreeNode) {
  const headers = new Map([...Object.entries(tree.headers), ['FEN', node.fen]]);
  return startingPosition(headers).unwrap();
}

export function addMove(tree: MoveTree, node: MoveTreeNode, uci: string): MoveTreeNode {
  const position = positionForNode(tree, node);
  const move: Move | undefined = parseUci(uci);
  if (!move || !position.isLegal(move)) throw new Error(`Illegal UCI move: ${uci}`);
  const normalizedUci = makeUci(move);
  const existing = node.children.find((child) => child.move?.uci === normalizedUci);
  if (existing) return existing;

  const san = makeSan(position, move);
  position.play(move);
  const variation: MoveTreeNode = {
    move: { san, uci: normalizedUci },
    fen: makeFen(position.toSetup()),
    children: [],
  };
  node.children.push(variation);
  return variation;
}

export function setNodeComment(node: MoveTreeNode, comment?: string) {
  const normalized = comment?.trim();
  if (normalized) node.comment = normalized;
  else delete node.comment;
}

export function setNodeSymbol(node: MoveTreeNode, symbol?: string) {
  const normalized = symbol?.trim();
  if (normalized) node.symbols = [normalized];
  else delete node.symbols;
}

export function promoteVariation(parent: MoveTreeNode, childIndex: number) {
  if (childIndex <= 0 || childIndex >= parent.children.length) return false;
  const [variation] = parent.children.splice(childIndex, 1);
  parent.children.unshift(variation);
  return true;
}

export function deleteVariation(parent: MoveTreeNode, childIndex: number) {
  if (childIndex <= 0 || childIndex >= parent.children.length) return false;
  parent.children.splice(childIndex, 1);
  return true;
}

function appendPgnChildren(parent: PgnNode<PgnNodeData>, children: MoveTreeNode[]) {
  parent.children = children.map((child) => {
    if (!child.move) throw new Error('Only the move-tree root can omit a move.');
    const data: PgnNodeData = { san: child.move.san };
    if (child.comment) data.comments = [child.comment];
    const nags = encodeSymbols(child.symbols);
    if (nags) data.nags = nags;
    const pgnChild = new ChildNode(data);
    appendPgnChildren(pgnChild, child.children);
    return pgnChild;
  });
}

export function exportMoveTree(tree: MoveTree) {
  const headers = new Map(Object.entries(tree.headers));
  if (!headers.has('Result')) headers.set('Result', '*');
  const game: Game<PgnNodeData> = defaultGame(() => headers);
  if (tree.root.comment) game.comments = [tree.root.comment];
  appendPgnChildren(game.moves, tree.root.children);
  return makePgn(game);
}