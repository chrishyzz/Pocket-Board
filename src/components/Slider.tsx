import type { CSSProperties } from 'react';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  note?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

export default function Slider({ label, value, min, max, step, note, disabled, onChange }: SliderProps) {
  const filled = { '--filled': `${(value - min) / (max - min) * 100}%` } as CSSProperties;
  return (
    <label className="slider">
      <span><strong>{label}</strong><b>{value}</b></span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} style={filled} onChange={(event) => onChange(Number(event.target.value))} />
      {note && <small>{note}</small>}
    </label>
  );
}
