import { useEffect, useRef, type ButtonHTMLAttributes } from 'react';

const HOLD_MS = 500;
const MOVE_TOLERANCE = 10;

interface HoldButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Runs when the button is held, or right-clicked with a mouse. */
  onHold: () => void;
}

/** A button that does one thing when tapped and another when held. */
export default function HoldButton({ onHold, onClick, className = '', ...props }: HoldButtonProps) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const cancel = () => window.clearTimeout(timer.current);
  const hold = () => {
    cancel();
    if (held.current) return;
    held.current = true;
    onHold();
  };
  useEffect(() => cancel, []);

  return (
    <button
      type="button"
      {...props}
      className={`hold-button ${className}`}
      onPointerDown={(event) => {
        held.current = false;
        start.current = { x: event.clientX, y: event.clientY };
        cancel();
        if (event.button === 0) timer.current = window.setTimeout(hold, HOLD_MS);
      }}
      onPointerMove={(event) => {
        if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > MOVE_TOLERANCE) cancel();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(event) => { event.preventDefault(); hold(); }}
      onClick={(event) => {
        cancel();
        // Letting go after a hold also counts as a click, which would open the item as well.
        const wasHeld = held.current && event.detail > 0;
        held.current = false;
        if (!wasHeld) onClick?.(event);
      }}
    />
  );
}
