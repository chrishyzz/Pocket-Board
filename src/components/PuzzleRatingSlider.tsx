import { MAX_PUZZLE_RATING, MIN_PUZZLE_RATING, PUZZLE_RATING_SPREAD, PUZZLE_RATING_STEP } from '../lib/puzzleCategories';
import Slider from './Slider';

interface PuzzleRatingSliderProps {
  value: number;
  disabled?: boolean;
  onChange: (rating: number) => void;
}

export default function PuzzleRatingSlider({ value, disabled, onChange }: PuzzleRatingSliderProps) {
  return <Slider
    label="Rating"
    value={value}
    min={MIN_PUZZLE_RATING}
    max={MAX_PUZZLE_RATING}
    step={PUZZLE_RATING_STEP}
    note={`Puzzles from ${value - PUZZLE_RATING_SPREAD} to ${value + PUZZLE_RATING_SPREAD}`}
    disabled={disabled}
    onChange={onChange}
  />;
}
