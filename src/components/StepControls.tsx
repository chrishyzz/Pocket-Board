interface StepControlsProps {
  label: string;
  canGoBack: boolean;
  canGoForward: boolean;
  onStep: (change: 1 | -1) => void;
  onFlip?: () => void;
}

/** Back and forward through the moves on the board. */
export default function StepControls({ label, canGoBack, canGoForward, onStep, onFlip }: StepControlsProps) {
  return (
    <div className="daily-line-controls">
      <button type="button" aria-label="Previous move" onClick={() => onStep(-1)} disabled={!canGoBack}>‹</button>
      <span role="status">{label}</span>
      <button type="button" aria-label="Next move" onClick={() => onStep(1)} disabled={!canGoForward}>›</button>
      {onFlip && <button type="button" className="daily-flip" onClick={onFlip}>Flip</button>}
    </div>
  );
}
