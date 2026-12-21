import { useEffect, useMemo, useState } from 'react';
import type { PuzzleRecord } from '../db';
import { getPuzzleStudySettings } from '../lib/puzzleReviews';
import { DEFAULT_PUZZLE_RATING, puzzleMatchesCategories } from '../lib/puzzleCategories';
import PuzzleCategoryFilters from './PuzzleCategoryFilters';
import PuzzleRatingSlider from './PuzzleRatingSlider';

export interface NewSetRequest {
  name: string;
  count: number;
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
  // Starts from the rating used for Solve, but changing it here only affects this set.
  const [rating, setRating] = useState(DEFAULT_PUZZLE_RATING);
  const [loadingRating, setLoadingRating] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const matches = useMemo(() => puzzles.filter((puzzle) =>
    puzzleMatchesCategories(puzzle, { theme, openingTag, rating }),
  ), [puzzles, theme, openingTag, rating]);

  useEffect(() => {
    void getPuzzleStudySettings()
      .then((settings) => setRating(settings.puzzleRating ?? DEFAULT_PUZZLE_RATING))
      .catch(() => setError('Could not load your usual rating.'))
      .finally(() => setLoadingRating(false));
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loadingRating || !name.trim() || count < 1 || !matches.length) return;
    setSaving(true);
    setError('');
    try {
      await onCreate({ name: name.trim(), count }, matches);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create this set.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="screen stack">
      <button type="button" className="back-link" onClick={onCancel}>‹ Puzzles</button>
      <h1>New Woodpecker set</h1>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <label className="field"><span>Name</span><input className="text-input" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required /></label>
        <label className="field"><span>How many puzzles</span><input className="text-input" type="number" inputMode="numeric" min="1" max="20000" value={count || ''} onChange={(event) => setCount(Number(event.target.value))} required /></label>
        <PuzzleCategoryFilters puzzles={puzzles} theme={theme} openingTag={openingTag} onThemeChange={setTheme} onOpeningTagChange={setOpeningTag} />
        <PuzzleRatingSlider value={rating} disabled={loadingRating} onChange={setRating} />
        <p className="note">{matches.length < count ? `Only ${matches.length.toLocaleString()} match, so the set will be smaller.` : `${matches.length.toLocaleString()} to pick from`}</p>
        {error && <p className="error-message" role="alert">{error}</p>}
        <button className="primary-button wide" type="submit" disabled={saving || loadingRating || !matches.length}>{saving ? 'Creating…' : 'Create set'}</button>
      </form>
    </main>
  );
}
