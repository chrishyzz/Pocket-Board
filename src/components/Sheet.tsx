import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface SheetProps {
  title: string;
  closeLabel?: string;
  onClose: () => void;
  children: ReactNode;
}

/** A panel that slides over the bottom of the screen, for options that don't need to be in view all the time. */
export default function Sheet({ title, closeLabel = 'Done', onClose, children }: SheetProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const pressed = useRef(false);

  useEffect(() => {
    const opener = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!panelRef.current?.contains(opener)) panelRef.current?.focus();
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close.current(); };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', handleKey);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Screens slide in with a transform, which would trap a fixed panel inside them.
  return createPortal(
    <div
      className="sheet-backdrop"
      onPointerDownCapture={() => { pressed.current = true; }}
      onClickCapture={(event) => {
        // Lifting the finger that held a button to open this sheet clicks whatever is now under it.
        if (!pressed.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panelRef}>
        <header className="sheet-heading">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="text-button" onClick={onClose}>{closeLabel}</button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

export interface SheetAction {
  label: string;
  detail?: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** A list of things to do. Choosing one closes the sheet first, so it can open another. */
export function ActionSheet({ title, actions, note, onClose }: { title: string; actions: SheetAction[]; note?: string; onClose: () => void }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <ul className="row-list">
        {actions.map((action) => <li key={action.label}>
          <button type="button" className={`row-button${action.danger ? ' danger' : ''}`} disabled={action.disabled} onClick={() => { onClose(); action.onSelect(); }}>
            <span className="row-copy"><strong>{action.label}</strong>{action.detail && <small>{action.detail}</small>}</span>
          </button>
        </li>)}
      </ul>
      {note && <p className="note">{note}</p>}
    </Sheet>
  );
}

/** The ⋮ button and the list it opens. */
export function MoreMenu({ title, actions, note }: { title: string; actions: SheetAction[]; note?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="more-button" aria-label={`More: ${title}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>⋮</button>
    {open && <ActionSheet title={title} actions={actions} note={note} onClose={() => setOpen(false)} />}
  </>;
}

interface NameSheetProps {
  title: string;
  value: string;
  onSave: (value: string) => void;
  onClose: () => void;
}

export function NameSheet({ title, value, onSave, onClose }: NameSheetProps) {
  const [draft, setDraft] = useState(value);
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!draft.trim()) return;
        onClose();
        if (draft.trim() !== value) onSave(draft.trim());
      }}>
        <input className="text-input" aria-label="Name" value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus />
        <button type="submit" className="primary-button wide" disabled={!draft.trim()}>Save</button>
      </form>
    </Sheet>
  );
}

interface PasteSheetProps {
  title: string;
  submitLabel: string;
  placeholder?: string;
  /** Resolves to an error to show, or nothing when it worked and the sheet can close. */
  onSubmit: (text: string) => Promise<string | void>;
  onClose: () => void;
}

export function PasteSheet({ title, submitLabel, placeholder = '1. e4 c5 2. Nf3 Nc6 …', onSubmit, onClose }: PasteSheetProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        void onSubmit(text).then((problem) => {
          setBusy(false);
          if (problem) setError(problem);
          else onClose();
        });
      }}>
        <textarea className="text-input" aria-label={title} rows={6} value={text} placeholder={placeholder} onChange={(event) => setText(event.target.value)} spellCheck={false} autoFocus />
        {error && <p className="error-message" role="alert">{error}</p>}
        <button type="submit" className="primary-button wide" disabled={busy || !text.trim()}>{submitLabel}</button>
      </form>
    </Sheet>
  );
}
