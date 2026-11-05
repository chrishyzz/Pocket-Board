import { useEffect, useMemo, useState } from 'react';
import type { PuzzleRecord } from '../db';
import { getPuzzleStudySettings, setPuzzleRatingMaximum } from '../lib/puzzleReviews';
import { DEFAULT_PUZZLE_RATING_MAXIMUM, getPuzzleRatingMaximum, puzzleMatchesCategories } from '../lib/puzzleCategories';
import PuzzleCategoryFilters from './PuzzleCategoryFilters';

export interface NewSetRequest {
  name: string;
  count: number;
  theme: string;
  openingTag: string;
  minRating: number;
  maxRating: number;
}

interface NewSetFormProps {
  puzzles: PuzzleRecord[];
  onCancel: () => void;
  onCreate: (request: NewSetRequest, matchingPuzzles: PuzzleRecord[]) => Promise<void>;
}

export default function NewSetForm({ puzzles, onCancel, onCreate }: NewSetFormProps) {
  const [name, setName] = useState('Woodpecker set');
  const [count, setCount] = useState(50);
  const [theme, setTheme] = useState('any');
  const [openingTag, setOpeningTag] = useState('');
  const [minRating, setMinRating] = useState(0);
  const ratingMaximum = useMemo(() => getPuzzleRatingMaximum(puzzles), [puzzles]);
  const [maxRating, setMaxRating] = useState(DEFAULT_PUZZLE_RATING_MAXIMUM);
  const [loadingRatingPreference, setLoadingRatingPreference] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const matches = useMemo(() => puzzles.filter((puzzle) =>
    puzzleMatchesCategories(puzzle, { theme, openingTag, minRating, maxRating }),
  ), [puzzles, theme, openingTag, minRating, maxRating]);

  useEffect(() => {
    void getPuzzleStudySettings()
      .then((settings) => setMaxRating(settings.puzzleRatingMaximum ?? DEFAULT_PUZZLE_RATING_MAXIMUM))
      .catch(() => setError('Could not load the saved puzzle rating preference.'))
      .finally(() => setLoadingRatingPreference(false));
  }, []);

  async function handleRatingMaximumChange(maximum: number) {
    setMaxRating(maximum);
    try {
      await setPuzzleRatingMaximum(maximum);
    } catch {
      setError('Could not save the puzzle rating preference.');
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loadingRatingPreference || !name.trim() || count < 1 || !matches.length) return;
    setSaving(true);
    setError('');
    try {
      await onCreate({ name: name.trim(), count, theme, openingTag, minRating, maxRating }, matches);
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
      <div className="filter-grid">
        <PuzzleCategoryFilters puzzles={puzzles} theme={theme} openingTag={openingTag} onThemeChange={setTheme} onOpeningTagChange={setOpeningTag} />
        <div className="rating-range"><span>Rating range</span><div><input aria-label="Minimum rating" type="number" min="0" max={ratingMaximum} step="100" value={minRating} onChange={(event) => setMinRating(Number(event.target.value))} /><span>to</span><input aria-label="Maximum rating" type="number" min="0" max={ratingMaximum} step="100" value={maxRating} disabled={loadingRatingPreference} onChange={(event) => void handleRatingMaximumChange(Number(event.target.value))} /></div></div>
      </div>
      <p className="matching-count">{matches.length.toLocaleString()} puzzles match</p>
      {matches.length < count && <p className="puzzle-notice" role="status">Only {matches.length} match your filters. This set will contain fewer than {count} puzzles.</p>}
      {error && <p className="error-message" role="alert">{error}</p>}
      <button className="primary-button random-puzzle-button" type="submit" disabled={saving || loadingRatingPreference || !matches.length}>{saving ? 'Creating…' : `Create ${Math.min(count, matches.length)} puzzle set`}</button>
    </form>
  );
}