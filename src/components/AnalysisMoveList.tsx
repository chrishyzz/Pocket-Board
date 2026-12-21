import type { ReactNode } from 'react';
import { splitComment } from '../lib/comments';
import { plyOf } from '../lib/daily';
import type { MoveTreeNode } from '../lib/moveTree';
import HoldButton from './HoldButton';

interface AnalysisMoveListProps {
  root: MoveTreeNode;
  current: MoveTreeNode;
  onSelect: (node: MoveTreeNode) => void;
  onHold: (node: MoveTreeNode, parent: MoveTreeNode, childIndex: number) => void;
}

function moveNumber(node: MoveTreeNode) {
  const ply = plyOf(node.fen) - 1;
  return `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : ''}`;
}

/** "7 Nf3" for White and "7… g6" for Black. */
export function moveLabel(node: MoveTreeNode) {
  return node.move ? `${moveNumber(node)} ${node.move.san}` : 'Start';
}

/** The moves as running text, with each variation indented under the move it replaces. */
export default function AnalysisMoveList({ root, current, onSelect, onHold }: AnalysisMoveListProps) {
  function renderMove(node: MoveTreeNode, parent: MoveTreeNode, index: number, numbered: boolean) {
    return (
      <HoldButton
        key={`${node.move?.uci}-${node.fen}`}
        className={current === node ? 'current' : ''}
        aria-current={current === node ? 'step' : undefined}
        aria-label={moveLabel(node)}
        onClick={() => onSelect(node)}
        onHold={() => onHold(node, parent, index)}
      >
        {(numbered || node.fen.includes(' b ')) && <small>{moveNumber(node)}</small>}
        {node.move?.san}{node.symbols?.join('')}
        {splitComment(node.comment).text && <i className="note-dot" aria-label="Has a note" />}
      </HoldButton>
    );
  }

  /** Follows one line to its end, breaking the text wherever variations branch off. */
  function renderLine(start: MoveTreeNode, startParent: MoveTreeNode, startIndex: number): ReactNode[] {
    const blocks: ReactNode[] = [];
    let text = [renderMove(start, startParent, startIndex, true)];
    const flush = () => {
      if (text.length) blocks.push(<p className="move-line" key={`line-${blocks.length}`}>{text}</p>);
      text = [];
    };
    // The first move's own alternatives belong to the line that called this one, except at the very start.
    let variations = startIndex === 0 ? startParent.children.slice(1) : [];
    let parent = startParent;
    let node: MoveTreeNode | undefined = start;
    while (node) {
      if (variations.length) {
        flush();
        blocks.push(<div className="move-variations" key={`variations-${blocks.length}`}>
          {variations.map((variation, index) => <div key={index}>{renderLine(variation, parent, index + 1)}</div>)}
        </div>);
      }
      parent = node;
      node = parent.children[0];
      if (!node) break;
      text.push(renderMove(node, parent, 0, !text.length));
      variations = parent.children.slice(1);
    }
    flush();
    return blocks;
  }

  if (!root.children.length) return <p className="note">Play a move on the board to begin.</p>;
  return <section className="analysis-moves" aria-label="Moves">{renderLine(root.children[0], root, 0)}</section>;
}
