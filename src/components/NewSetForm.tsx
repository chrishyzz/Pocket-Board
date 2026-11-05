import { useMemo, useState } from 'react';
import type { PuzzleRecord } from '../db';

export interface NewSetRequest {
  name: string;
  count: number;
  theme: string;
  minRating: number;
  maxRating: number;
}

interface NewSetFormProps {
  puzzles: PuzzleRecord[];
  onCancel: () => void;
  onCreate: (request: NewSetRequest, matchingPuzzles: PuzzleRecord[]) => Promise<void>;
}

export default function NewSetForm({ puzzles, onCancel, onCreate }: NewSetFormProps) {
  const themes = useMemo(() => [...new Set(puzzles.flatMap((puzzle) => puzzle.themes))].sort(), [puzzles]);
  const [name, setName] = useState('Woodpecker set');
  const [count, setCount] = useState(50);
  const [theme, setTheme] = useState('any');
  const [minRating, setMinRating] = useState(0);
  const [maxRating, setMaxRating] = useState(3000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const matches = useMemo(() => puzzles.filter((puzzle) =>
    (theme === 'any' || puzzle.themes.includes(theme)) && puzzle.rating >= minRating && puzzle.rating <= maxRating,
  ), [puzzles, theme, minRating, maxRating]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || count < 1 || !matches.length) return;
    setSaving(true);
    setError('');
    try {
      await onCreate({ name: name.trim(), count, theme, minRating, maxRating }, matches);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create this set.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="new-set-form" onSubmit={(event) => void submit(event)}>
      <div className="puzzle-filter-heading"><div><p className="eyebrow">WOODPECKER</p><h2>New set</h2></div><button type="button" className="back-link" onClick={onCancel}>‹ Back</button></div>
      <label className="filter-field"><span>Set name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required /></label>
      <label className="filter-field"><span>Puzzles in set</span><input type="number" min="1" max="20000" value={count} onChange={(event) => setCount(Number(event.target.value))} required /></label>
      <label className="filter-field"><span>Theme</span><select value={theme} onChange={(event) => setTheme(event.target.value)}><option value="any">Any theme</option>{themes.map((value) => <option value={value} key={value}>{value.replace(/([A-Z])/g, ' $1')}</option>)}</select></label>
      <div className="rating-range"><span>Rating range</span><div><input aria-label="Minimum rating" type="number" min="0" max="3000" step="100" value={minRating} onChange={(event) => setMinRating(Number(event.target.value))} /><span>to</span><input aria-label="Maximum rating" type="number" min="0" max="3000" step="100" value={maxRating} onChange={(event) => setMaxRating(Number(event.target.value))} /></div></div>
      <p className="matching-count">{matches.length.toLocaleString()} puzzles match</p>
      {matches.length < count && <p className="puzzle-notice" role="status">Only {matches.length} match your filters. This set will contain fewer than {count} puzzles.</p>}
      {error && <p className="error-message" role="alert">{error}</p>}
      <button className="primary-button random-puzzle-button" type="submit" disabled={saving || !matches.length}>{saving ? 'Creating…' : `Create ${Math.min(count, matches.length)} puzzle set`}</button>
    </form>
  );
}