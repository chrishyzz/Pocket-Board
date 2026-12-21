import { useId, useMemo } from 'react';
import type { PuzzleRecord } from '../db';
import { formatPuzzleCategory, sortPuzzleThemes } from '../lib/puzzleCategories';

interface PuzzleCategoryFiltersProps {
  puzzles: PuzzleRecord[];
  theme: string;
  openingTag: string;
  onThemeChange: (theme: string) => void;
  onOpeningTagChange: (openingTag: string) => void;
}

export default function PuzzleCategoryFilters({
  puzzles,
  theme,
  openingTag,
  onThemeChange,
  onOpeningTagChange,
}: PuzzleCategoryFiltersProps) {
  const openingTagsId = useId();
  const { themes, openingTags } = useMemo(() => ({
    themes: sortPuzzleThemes([...new Set(puzzles.flatMap((puzzle) => puzzle.themes))]),
    openingTags: [...new Set(puzzles.flatMap((puzzle) => puzzle.openingTags))].sort(),
  }), [puzzles]);

  return (
    <>
      <label className="field">
        <span>Theme</span>
        <select className="text-input" value={theme} onChange={(event) => onThemeChange(event.target.value)}>
          <option value="any">Any theme</option>
          {themes.map((value) => <option value={value} key={value}>{formatPuzzleCategory(value)}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Opening</span>
        <input
          className="text-input"
          type="search"
          list={openingTagsId}
          value={openingTag}
          onChange={(event) => onOpeningTagChange(event.target.value)}
          placeholder="Any opening"
          autoComplete="off"
        />
        <datalist id={openingTagsId}>
          {openingTags.map((value) => <option value={value} label={formatPuzzleCategory(value)} key={value} />)}
        </datalist>
      </label>
    </>
  );
}
