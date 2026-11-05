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
  type PuzzleReviewGrade,
} from '../lib/puzzleReviews';
import PuzzleSolver from './PuzzleSolver';

interface PuzzleSolveViewProps {
  puzzles: PuzzleRecord[];
}

function saveAttempt(attempt: Omit<PuzzleAttempt, 'id'>) {
  return db.attempts.add(attempt);
}

export default function PuzzleSolveView({ puzzles }: PuzzleSolveViewProps) {
  const [theme, setTheme] = useState('any');
  const [minRating, setMinRating] = useState(0);
  const [maxRating, setMaxRating] = useState(3000);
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
  const cardsById = useMemo(() => new Map(reviewCards.map((card) => [card.puzzleId, card])), [reviewCards]);
  const themes = useMemo(() => [...new Set(puzzles.flatMap((item) => item.themes))].sort(), [puzzles]);
  const matches = useMemo(() => puzzles.filter((item) =>
    (theme === 'any' || item.themes.includes(theme)) && item.rating >= minRating && item.rating <= maxRating,
  ), [puzzles, theme, minRating, maxRating]);
  const stats = useMemo(() => calculatePuzzleReviewStats(reviewCards), [reviewCards]);
  const dailyLimit = studySettings?.dailyNewLimit ?? 10;
  const dailyNewCount = studySettings?.newCount ?? 0;

  const refreshStudyData = useCallback(async () => {
    const [cards, settings] = await Promise.all([db.reviewCards.toArray(), getPuzzleStudySettings()]);
    setReviewCards(cards);
    setStudySettings(settings);
  }, []);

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
    const due = await getDueReviewCards();
    const duePuzzles = due.flatMap((card) => {
      const item = puzzles.find((candidate) => candidate.id === card.puzzleId);
      return item ? [item] : [];
    });
    if (!duePuzzles.length) {
      setNotice('No puzzles are due right now.');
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
    const due = await getDueReviewCards();
    if (due.length) {
      const duePuzzles = due.flatMap((card) => {
        const item = puzzles.find((candidate) => candidate.id === card.puzzleId);
        return item ? [item] : [];
      });
      if (duePuzzles.length) {
        setServingDue(true);
        setReviewQueue(duePuzzles.slice(1).map((item) => item.id));
        activatePuzzle(duePuzzles[0], true);
        return;
      }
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
      const newlyDue = await getDueReviewCards();
      const nextDue = newlyDue.flatMap((card) => {
        const item = puzzles.find((candidate) => candidate.id === card.puzzleId);
        return item ? [item] : [];
      });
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

  return (
    <div className="puzzle-tab-panel">
      <section className="puzzle-filter-panel">
        <div className="puzzle-filter-heading">
          <div><h2>Solve</h2></div>
          <span className="catalog-count">{puzzles.length.toLocaleString()} positions</span>
        </div>
        <div className="filter-grid">
          <label className="filter-field">
            <span>Theme</span>
            <select value={theme} onChange={(event) => setTheme(event.target.value)}>
              <option value="any">Any theme</option>
              {themes.map((value) => <option value={value} key={value}>{value.replace(/([A-Z])/g, ' $1')}</option>)}
            </select>
          </label>
          <div className="rating-range">
            <span>Rating</span>
            <div>
              <input aria-label="Minimum rating" type="number" min="0" max="3000" step="100" value={minRating} onChange={(event) => setMinRating(Number(event.target.value))} />
              <span>to</span>
              <input aria-label="Maximum rating" type="number" min="0" max="3000" step="100" value={maxRating} onChange={(event) => setMaxRating(Number(event.target.value))} />
            </div>
          </div>
          <label className="filter-field daily-limit-field"><span>New puzzles per day</span><input type="number" min="0" max="100" value={dailyLimit} onChange={(event) => void handleLimitChange(Number(event.target.value))} /></label>
        </div>
        <div className="solve-actions">
          <button className="secondary-button review-due-button" onClick={() => void startDueReviews()} disabled={loadingStudy || stats.dueCount === 0}>Review due <span>{stats.dueCount}</span></button>
          <button className="primary-button random-puzzle-button" onClick={() => void chooseRandom()} disabled={loadingStudy}><span aria-hidden="true">↻</span> Random puzzle</button>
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
        />
      ) : null}
    </div>
  );
}