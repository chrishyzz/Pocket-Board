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
    <div className="stack">
      <textarea className="text-input note-input" aria-label="Note" value={draft} onChange={(event) => { setDraft(event.target.value); onComment(event.target.value); }} rows={4} placeholder="What to remember here" />
      <div className="choice-row six" role="group" aria-label="Symbol">
        {symbols.map((symbol) => (
          <button type="button" className={selectedSymbol === symbol ? 'active' : ''} key={symbol} aria-pressed={selectedSymbol === symbol} onClick={() => onSymbol(selectedSymbol === symbol ? undefined : symbol)}>{symbol}</button>
        ))}
      </div>
      <p className="note">Tap a symbol again to clear it. Notes save as you type.</p>
    </div>
  );
}
