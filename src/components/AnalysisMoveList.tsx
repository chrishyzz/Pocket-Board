import { parseFen } from 'chessops/fen';
import { splitComment } from '../lib/comments';
import type { MoveTreeNode } from '../lib/moveTree';

interface AnalysisMoveListProps {
  root: MoveTreeNode;
  current: MoveTreeNode;
  onSelect: (node: MoveTreeNode) => void;
  onPromote: (parent: MoveTreeNode, childIndex: number) => void;
  onDelete: (parent: MoveTreeNode, childIndex: number) => void;
}

function moveNumber(node: MoveTreeNode) {
  const setup = parseFen(node.fen).unwrap();
  const whiteMove = setup.turn === 'black';
  const number = whiteMove ? setup.fullmoves : setup.fullmoves - 1;
  return `${Math.max(1, number)}${whiteMove ? '.' : '...'}`;
}

export default function AnalysisMoveList({ root, current, onSelect, onPromote, onDelete }: AnalysisMoveListProps) {
  function renderMove(node: MoveTreeNode, parent: MoveTreeNode, index: number, depth: number) {
    const comment = splitComment(node.comment).text;
    return (
      <div className={`analysis-move-row${current === node ? ' current' : ''}`} key={`${node.move?.uci}-${index}-${depth}`} style={{ paddingInlineStart: `${depth * 14}px` }}>
        <button className="analysis-move-select" onClick={() => onSelect(node)}>
          <span className="analysis-move-number">{moveNumber(node)}</span>
          <strong>{node.move?.san}{node.symbols?.join('')}</strong>
          {comment && <small>{comment}</small>}
        </button>
        <details className="analysis-move-menu">
          <summary aria-label={`Options for ${node.move?.san}`}>···</summary>
          <div className="analysis-move-menu-items">
            <button type="button" disabled={index === 0} onClick={(event) => { event.stopPropagation(); onPromote(parent, index); }}>Make main line</button>
            <button type="button" className="destructive-action" disabled={index === 0} onClick={(event) => { event.stopPropagation(); onDelete(parent, index); }}>Delete variation</button>
          </div>
        </details>
      </div>
    );
  }

  function renderBranches(parent: MoveTreeNode, depth: number): React.ReactNode {
    if (!parent.children.length) return null;
    const [main, ...variations] = parent.children;
    return (
      <>
        {main && renderMove(main, parent, 0, depth)}
        {variations.map((variation, index) => (
          <div className="analysis-variation" key={`variation-${variation.move?.uci}-${index}`}>
            {renderMove(variation, parent, index + 1, depth + 1)}
            {renderBranches(variation, depth + 1)}
          </div>
        ))}
        {main && renderBranches(main, depth)}
      </>
    );
  }

  return (
    <section className="analysis-move-list-section">
      <div className="analysis-section-heading"><h2>PGN</h2><span>Move notation · click to jump</span></div>
      <div className="analysis-move-list">{renderBranches(root, 0) || <p className="muted-copy">No moves in this game.</p>}</div>
    </section>
  );
}