import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, type PuzzleAttempt, type PuzzleRecord, type PuzzleReviewCard, type PuzzleStudySettings } from '../db';
import {
  autoGradePuzzle,
  calculatePuzzleReviewStats,
  getDueReviewCards,
  getPuzzleStudySettings,
  overrideLatestReview,
  recordPuzzleReview,
  reserveNewPuzzle,
  setDailyNewLimit,
  setPuzzleRatingMaximum,
  type PuzzleReviewGrade,
} from '../lib/puzzleReviews';
import { DEFAULT_PUZZLE_RATING_MAXIMUM, getPuzzleRatingMaximum, puzzleMatchesCategories } from '../lib/puzzleCategories';
import PuzzleCategoryFilters from './PuzzleCategoryFilters';
import PuzzleSolver from './PuzzleSolver';

interface PuzzleSolveViewProps {
  puzzles: PuzzleRecord[];
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

function saveAttempt(attempt: Omit<PuzzleAttempt, 'id'>) {
  return db.attempts.add(attempt);
}

export default function PuzzleSolveView({ puzzles, onViewInAnalysis }: PuzzleSolveViewProps) {
  const [theme, setTheme] = useState('any');
  const [openingTag, setOpeningTag] = useState('');
  const [minRating, setMinRating] = useState(0);
  const ratingMaximum = useMemo(() => getPuzzleRatingMaximum(puzzles), [puzzles]);
  const [maxRating, setMaxRating] = useState(DEFAULT_PUZZLE_RATING_MAXIMUM);
  const [puzzle, setPuzzle] = useState<PuzzleRecord | null>(null);
  const [notice, setNotice] = useState('');
  const [reviewCards, setReviewCards] = useState<PuzzleReviewCard[]>([]);
  const [studySettings, setStudySettings] = useState<PuzzleStudySettings | null>(null);
  const [reviewQueue, setReviewQueue] = useState<string[]>([]);
  const [servingDue, setServingDue] = useState(false);
  const [activeIsDue, setActiveIsDue] = useState(false);
  const [reviewGrade, setReviewGrade] = useState<PuzzleReviewGrade | undefined>();
  const [reviewReady, setReviewReady] = useState(false);
  const [loadingStudy, setLoadingStudy] = useState(true);
  const [solverKey, setSolverKey] = useState(0);
  const mistakes = useRef(0);
  const completed = useRef(false);
  const startedAt = useRef(0);
  const reviewId = useRef<string | null>(null);
  const puzzlesById = useMemo(() => new Map(puzzles.map((item) => [item.id, item])), [puzzles]);
  const availableReviewCards = useMemo(() => reviewCards.filter((card) => puzzlesById.has(card.puzzleId)), [reviewCards, puzzlesById]);
  const cardsById = useMemo(() => new Map(availableReviewCards.map((card) => [card.puzzleId, card])), [availableReviewCards]);
  const matches = useMemo(() => puzzles.filter((item) =>
    puzzleMatchesCategories(item, { theme, openingTag, minRating, maxRating }),
  ), [puzzles, theme, openingTag, minRating, maxRating]);
  const matchingPuzzleIds = useMemo(() => new Set(matches.map((item) => item.id)), [matches]);
  const stats = useMemo(() => calculatePuzzleReviewStats(availableReviewCards), [availableReviewCards]);
  const matchingDueCount = useMemo(() => {
    const now = Date.now();
    return availableReviewCards.filter((card) =>
      matchingPuzzleIds.has(card.puzzleId) && card.dueAt.getTime() <= now,
    ).length;
  }, [availableReviewCards, matchingPuzzleIds]);
  const dailyLimit = studySettings?.dailyNewLimit ?? 10;
  const dailyNewCount = studySettings?.newCount ?? 0;

  const refreshStudyData = useCallback(async () => {
    const [cards, settings] = await Promise.all([db.reviewCards.toArray(), getPuzzleStudySettings()]);
    setReviewCards(cards);
    setStudySettings(settings);
    setMaxRating(settings.puzzleRatingMaximum ?? DEFAULT_PUZZLE_RATING_MAXIMUM);
  }, []);

  async function getAvailableDuePuzzles() {
    const due = await getDueReviewCards();
    return due.flatMap((card) => {
      const item = puzzlesById.get(card.puzzleId);
      return item && matchingPuzzleIds.has(item.id) ? [item] : [];
    });
  }

  useEffect(() => {
    void refreshStudyData().finally(() => setLoadingStudy(false));
  }, [refreshStudyData]);

  function activatePuzzle(nextPuzzle: PuzzleRecord, isDue: boolean) {
    setPuzzle(nextPuzzle);
    setActiveIsDue(isDue);
    setReviewGrade(undefined);
    setReviewReady(false);
    reviewId.current = null;
    completed.current = false;
    mistakes.current = 0;
    startedAt.current = Date.now();
    setSolverKey((key) => key + 1);
    setNotice('');
  }

  async function recordOutcome(solved: boolean, result: { timeMs: number; mistakes: number }) {
    if (!puzzle || completed.current) return;
    completed.current = true;
    const grade = autoGradePuzzle(solved, result.timeMs, result.mistakes);
    const record = await recordPuzzleReview({
      puzzleId: puzzle.id,
      grade,
      timeMs: result.timeMs,
      mistakes: result.mistakes,
      wasNew: !cardsById.has(puzzle.id),
    });
    const latestReview = record.history[record.history.length - 1];
    reviewId.current = latestReview?.id || null;
    if (solved) setReviewGrade(grade);
    await saveAttempt({
      puzzleId: puzzle.id,
      result: solved ? 'solved' : 'abandoned',
      timeMs: result.timeMs,
      mistakes: result.mistakes,
      date: new Date().toISOString(),
      mode: 'solve',
    });
    await refreshStudyData();
    setReviewReady(true);
  }

  async function abandonActivePuzzle() {
    if (!puzzle || completed.current) return;
    await recordOutcome(false, { timeMs: Date.now() - startedAt.current, mistakes: mistakes.current });
  }

  async function startDueReviews() {
    await abandonActivePuzzle();
    const duePuzzles = await getAvailableDuePuzzles();
    if (!duePuzzles.length) {
      setNotice('No due puzzles match the current filters.');
      setPuzzle(null);
      setServingDue(false);
      setReviewQueue([]);
      return;
    }
    setServingDue(true);
    setReviewQueue(duePuzzles.slice(1).map((item) => item.id));
    activatePuzzle(duePuzzles[0], true);
  }

  async function startNewPuzzle() {
    const storedCards = await db.reviewCards.toArray();
    const seenIds = new Set(storedCards.map((card) => card.puzzleId));
    const unseen = matches.filter((item) => !seenIds.has(item.id));
    if (!unseen.length) {
      setPuzzle(null);
      setNotice('No new puzzles match these filters. Review due puzzles or change the filters.');
      return;
    }
    if (!await reserveNewPuzzle()) {
      setPuzzle(null);
      setNotice('You have reached today’s new-puzzle limit. You can still review due puzzles.');
      await refreshStudyData();
      return;
    }
    const next = unseen[Math.floor(Math.random() * unseen.length)];
    setServingDue(false);
    setReviewQueue([]);
    activatePuzzle(next, false);
    await refreshStudyData();
  }

  async function chooseRandom() {
    await abandonActivePuzzle();
    const duePuzzles = await getAvailableDuePuzzles();
    if (duePuzzles.length) {
      setServingDue(true);
      setReviewQueue(duePuzzles.slice(1).map((item) => item.id));
      activatePuzzle(duePuzzles[0], true);
      return;
    }
    await startNewPuzzle();
  }

  async function continueSession() {
    if (!completed.current) await abandonActivePuzzle();
    if (servingDue) {
      if (reviewQueue.length) {
        const [nextId, ...remaining] = reviewQueue;
        const next = puzzles.find((item) => item.id === nextId);
        setReviewQueue(remaining);
        if (next) {
          activatePuzzle(next, true);
          return;
        }
      }
      const nextDue = await getAvailableDuePuzzles();
      if (nextDue.length) {
        setReviewQueue(nextDue.slice(1).map((item) => item.id));
        activatePuzzle(nextDue[0], true);
        return;
      }
      setServingDue(false);
    }
    await startNewPuzzle();
  }

  async function handleGradeChange(grade: PuzzleReviewGrade) {
    if (!puzzle || !reviewId.current) return;
    setReviewReady(false);
    setReviewGrade(grade);
    try {
      await overrideLatestReview(puzzle.id, reviewId.current, grade);
      await refreshStudyData();
    } catch {
      setNotice('Could not update this review grade.');
    } finally {
      setReviewReady(true);
    }
  }

  async function handleLimitChange(limit: number) {
    const settings = await setDailyNewLimit(limit);
    setStudySettings(settings);
  }

  async function handleRatingMaximumChange(maximum: number) {
    setMaxRating(maximum);
    try {
      const settings = await setPuzzleRatingMaximum(maximum);
      setStudySettings(settings);
    } catch {
      setNotice('Could not save the puzzle rating preference.');
    }
  }

  return (
    <div className="puzzle-tab-panel">
      <section className="puzzle-filter-panel">
        <div className="puzzle-filter-heading">
          <div><h2>Solve</h2></div>
          <span className="catalog-count">{puzzles.length.toLocaleString()} positions</span>
        </div>
        <div className="filter-grid">
          <PuzzleCategoryFilters puzzles={puzzles} theme={theme} openingTag={openingTag} onThemeChange={setTheme} onOpeningTagChange={setOpeningTag} />
          <div className="rating-range">
            <span>Rating</span>
            <div>
              <input aria-label="Minimum rating" type="number" min="0" max={ratingMaximum} step="100" value={minRating} onChange={(event) => setMinRating(Number(event.target.value))} />
              <span>to</span>
              <input aria-label="Maximum rating" type="number" min="0" max={ratingMaximum} step="100" value={maxRating} disabled={loadingStudy} onChange={(event) => void handleRatingMaximumChange(Number(event.target.value))} />
            </div>
          </div>
          <label className="filter-field daily-limit-field"><span>New puzzles per day</span><input type="number" min="0" max="100" value={dailyLimit} onChange={(event) => void handleLimitChange(Number(event.target.value))} /></label>
        </div>
        <div className="solve-actions">
          <button className="secondary-button review-due-button" onClick={() => void startDueReviews()} disabled={loadingStudy || matchingDueCount === 0}>Review due <span>{matchingDueCount}</span></button>
          <button className="primary-button random-puzzle-button" onClick={() => void chooseRandom()} disabled={loadingStudy}><span aria-hidden="true">↻</span> Solve</button>
        </div>
        <div className="review-stats" aria-label="Puzzle review statistics">
          <div><strong>{stats.reviewsToday}</strong><span>Reviews today</span></div>
          <div><strong>{stats.dueCount}</strong><span>Due today</span></div>
          <div><strong>{stats.streakDays}</strong><span>Day streak</span></div>
          <div><strong>{stats.retentionPercent}%</strong><span>Retention</span></div>
        </div>
        <p className="new-limit-count">New today: {dailyNewCount} / {dailyLimit}</p>
        {notice && <p className="puzzle-notice" role="status">{notice}</p>}
      </section>
      {puzzle ? (
        <PuzzleSolver
          key={`${puzzle.id}-${solverKey}`}
          puzzle={puzzle}
          progress={activeIsDue ? 'DUE REVIEW' : undefined}
          nextLabel={servingDue && reviewQueue.length ? 'Next review' : 'Next puzzle'}
          canContinue={reviewReady}
          reviewGrade={reviewGrade}
          onGradeChange={(grade) => void handleGradeChange(grade)}
          onSolved={(result) => void recordOutcome(true, result)}
          onFailed={(result) => void recordOutcome(false, result)}
          onMistake={() => { mistakes.current += 1; }}
          onNext={() => void continueSession()}
          onViewInAnalysis={(fen) => onViewInAnalysis({ ...puzzle, fen })}
        />
      ) : null}
    </div>
  );
}