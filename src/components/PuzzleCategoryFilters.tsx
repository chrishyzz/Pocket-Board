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
      <label className="filter-field">
        <span>Theme</span>
        <select value={theme} onChange={(event) => onThemeChange(event.target.value)}>
          <option value="any">Any theme</option>
          {themes.map((value) => <option value={value} key={value}>{formatPuzzleCategory(value)}</option>)}
        </select>
      </label>
      <label className="filter-field">
        <span>Opening tag</span>
        <input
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
