import { useEffect, useState } from 'react';
import { splitComment } from '../lib/comments';
import type { MoveTreeNode } from '../lib/moveTree';

const symbols = ['!', '?', '!!', '??', '!?', '?!'];

interface MoveAnnotationPanelProps {
  node: MoveTreeNode;
  onComment: (comment: string) => void;
  onSymbol: (symbol?: string) => void;
}

export default function MoveAnnotationPanel({ node, onComment, onSymbol }: MoveAnnotationPanelProps) {
  const selectedSymbol = node.symbols?.[0];
  // Saving trims the comment, so the text being typed is kept here to allow spaces and new lines.
  const [draft, setDraft] = useState(() => splitComment(node.comment).text);
  useEffect(() => setDraft(splitComment(node.comment).text), [node]);
  return (
    <section className="move-annotation-panel">
      <label className="comment-field">
        <span>Comment on {node.move?.san || 'starting position'}</span>
        <textarea value={draft} onChange={(event) => { setDraft(event.target.value); onComment(event.target.value); }} rows={3} placeholder="Add a study note…" />
      </label>
      <div className="symbol-picker">
        <span>Symbol</span>
        <div>
          {symbols.map((symbol) => (
            <button type="button" className={selectedSymbol === symbol ? 'selected' : ''} key={symbol} aria-pressed={selectedSymbol === symbol} onClick={() => onSymbol(selectedSymbol === symbol ? undefined : symbol)}>{symbol}</button>
          ))}
          <button type="button" className="clear-symbol" aria-pressed={!selectedSymbol} onClick={() => onSymbol(undefined)}>Clear</button>
        </div>
      </div>
    </section>
  );
}