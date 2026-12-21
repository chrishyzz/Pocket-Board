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
  setPuzzleRating,
  type PuzzleReviewGrade,
} from '../lib/puzzleReviews';
import { DEFAULT_PUZZLE_RATING, formatPuzzleCategory, puzzleMatchesCategories, puzzleMatchesKind } from '../lib/puzzleCategories';
import PuzzleCategoryFilters from './PuzzleCategoryFilters';
import PuzzleRatingSlider from './PuzzleRatingSlider';
import PuzzleSolver from './PuzzleSolver';
import type { PuzzleMode } from './PuzzlesView';
import Sheet from './Sheet';

interface PuzzleSolveViewProps {
  puzzles: PuzzleRecord[];
  mode: PuzzleMode;
  active: boolean;
  onModeChange: (mode: PuzzleMode) => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

function saveAttempt(attempt: Omit<PuzzleAttempt, 'id'>) {
  return db.attempts.add(attempt);
}

export default function PuzzleSolveView({ puzzles, mode, active, onModeChange, onViewInAnalysis }: PuzzleSolveViewProps) {
  const [theme, setTheme] = useState('any');
  const [openingTag, setOpeningTag] = useState('');
  const [rating, setRating] = useState(DEFAULT_PUZZLE_RATING);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [puzzle, setPuzzle] = useState<PuzzleRecord | null>(null);
  const [notice, setNotice] = useState('');
  const [reviewCards, setReviewCards] = useState<PuzzleReviewCard[]>([]);
  const [studySettings, setStudySettings] = useState<PuzzleStudySettings | null>(null);
  const [reviewQueue, setReviewQueue] = useState<string[]>([]);
  const [servingDue, setServingDue] = useState(false);
  const [finished, setFinished] = useState(false);
  const [starting, setStarting] = useState(false);
  const [activeIsDue, setActiveIsDue] = useState(false);
  const [reviewGrade, setReviewGrade] = useState<PuzzleReviewGrade | undefined>();
  const [reviewReady, setReviewReady] = useState(false);
  const [loadingStudy, setLoadingStudy] = useState(true);
  const [solverKey, setSolverKey] = useState(0);
  const mistakes = useRef(0);
  const completed = useRef(false);
  const startedAt = useRef(0);
  const reviewId = useRef<string | null>(null);
  /** The choices the open puzzle was picked with. */
  const pickedWith = useRef('');
  const puzzlesById = useMemo(() => new Map(puzzles.map((item) => [item.id, item])), [puzzles]);
  const availableReviewCards = useMemo(() => reviewCards.filter((card) => puzzlesById.has(card.puzzleId)), [reviewCards, puzzlesById]);
  const cardsById = useMemo(() => new Map(availableReviewCards.map((card) => [card.puzzleId, card])), [availableReviewCards]);
  const choices = `${theme}|${openingTag}|${rating}`;
  const matches = useMemo(() => puzzles.filter((item) =>
    puzzleMatchesCategories(item, { theme, openingTag, rating }),
  ), [puzzles, theme, openingTag, rating]);
  const stats = useMemo(() => calculatePuzzleReviewStats(availableReviewCards), [availableReviewCards]);
  const dueCount = useMemo(() => {
    const now = Date.now();
    return availableReviewCards.filter((card) =>
      card.dueAt.getTime() <= now && puzzleMatchesKind(puzzlesById.get(card.puzzleId)!, { theme, openingTag }),
    ).length;
  }, [availableReviewCards, puzzlesById, theme, openingTag]);
  const dailyLimit = studySettings?.dailyNewLimit ?? 10;
  const dailyNewCount = studySettings?.newCount ?? 0;

  const refreshStudyData = useCallback(async () => {
    const [cards, settings] = await Promise.all([db.reviewCards.toArray(), getPuzzleStudySettings()]);
    setReviewCards(cards);
    setStudySettings(settings);
  }, []);

  async function getAvailableDuePuzzles() {
    const due = await getDueReviewCards();
    return due.flatMap((card) => {
      const item = puzzlesById.get(card.puzzleId);
      return item && puzzleMatchesKind(item, { theme, openingTag }) ? [item] : [];
    });
  }

  useEffect(() => {
    void getPuzzleStudySettings()
      .then((settings) => setRating(settings.puzzleRating ?? DEFAULT_PUZZLE_RATING))
      .finally(() => setLoadingStudy(false));
  }, []);

  // Picks up a new day, and reviews done from Today.
  useEffect(() => {
    if (active && mode === 'home') void refreshStudyData();
  }, [active, mode, refreshStudyData]);

  function activatePuzzle(nextPuzzle: PuzzleRecord, isDue: boolean) {
    setPuzzle(nextPuzzle);
    setActiveIsDue(isDue);
    setReviewGrade(undefined);
    setReviewReady(false);
    reviewId.current = null;
    completed.current = false;
    setFinished(false);
    pickedWith.current = choices;
    mistakes.current = 0;
    startedAt.current = Date.now();
    setSolverKey((key) => key + 1);
    setNotice('');
    onModeChange('solve');
  }

  function stopWith(message: string) {
    setPuzzle(null);
    setNotice(message);
    onModeChange('home');
  }

  async function recordOutcome(solved: boolean, result: { timeMs: number; mistakes: number }) {
    if (!puzzle || completed.current) return;
    completed.current = true;
    setFinished(true);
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
    // Leaving a puzzle untouched isn't getting it wrong.
    if (!puzzle || completed.current || !mistakes.current) return;
    await recordOutcome(false, { timeMs: Date.now() - startedAt.current, mistakes: mistakes.current });
  }

  async function startNewPuzzle() {
    const storedCards = await db.reviewCards.toArray();
    const seenIds = new Set(storedCards.map((card) => card.puzzleId));
    const unseen = matches.filter((item) => !seenIds.has(item.id));
    if (!unseen.length) {
      stopWith('No new puzzles match. Change the theme, opening or rating to find more.');
      return;
    }
    if (!await reserveNewPuzzle()) {
      stopWith('That’s all the new puzzles for today.');
      await refreshStudyData();
      return;
    }
    const next = unseen[Math.floor(Math.random() * unseen.length)];
    setServingDue(false);
    setReviewQueue([]);
    activatePuzzle(next, false);
    await refreshStudyData();
  }

  async function solve() {
    if (puzzle && !completed.current && pickedWith.current === choices) {
      onModeChange('solve');
      return;
    }
    if (starting) return;
    setStarting(true);
    try {
      await startNext();
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : 'Could not start a puzzle.');
    } finally {
      setStarting(false);
    }
  }

  async function startNext() {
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

  async function handleRatingChange(next: number) {
    setRating(next);
    try {
      await setPuzzleRating(next);
    } catch {
      setNotice('Could not save the puzzle rating.');
    }
  }

  if (mode === 'solve' && puzzle) {
    return <PuzzleSolver
      key={`${puzzle.id}-${solverKey}`}
      puzzle={puzzle}
      backLabel="Puzzles"
      onBack={() => onModeChange('home')}
      progress={activeIsDue ? 'Review' : undefined}
      note={notice}
      nextLabel="Next puzzle"
      canContinue={reviewReady}
      reviewGrade={reviewGrade}
      onGradeChange={(grade) => void handleGradeChange(grade)}
      onSolved={(result) => void recordOutcome(true, result)}
      onFailed={(result) => void recordOutcome(false, result)}
      onMistake={() => { mistakes.current += 1; }}
      onNext={() => void continueSession()}
      onViewInAnalysis={(fen) => onViewInAnalysis({ ...puzzle, fen })}
    />;
  }
  if (mode !== 'home') return null;

  const newLeft = Math.max(0, dailyLimit - dailyNewCount);
  const lead = dueCount ? `${dueCount} to review${newLeft ? ', then new ones' : ''}` : newLeft ? `${newLeft} new ${newLeft === 1 ? 'one' : 'ones'} today` : 'Done for today';
  const kind = [theme === 'any' ? 'Any theme' : formatPuzzleCategory(theme), openingTag && formatPuzzleCategory(openingTag), `rated about ${rating}`].filter(Boolean).join(', ');
  const carryOn = !!puzzle && !finished && pickedWith.current === choices;

  return (
    <>
      <p className="lead">{loadingStudy || !studySettings ? 'Opening your puzzles…' : lead}</p>
      <button type="button" className="primary-button wide" onClick={() => void solve()} disabled={loadingStudy || !studySettings}>{carryOn ? 'Carry on' : 'Solve'}</button>
      {notice && <p className="note" role="status">{notice}</p>}
      <div className="setting-row">
        <strong>{kind}</strong>
        <button type="button" className="text-button" aria-label="Change which puzzles" onClick={() => setOptionsOpen(true)} disabled={loadingStudy}>Change</button>
      </div>
      {optionsOpen && <Sheet title="Which puzzles?" onClose={() => setOptionsOpen(false)}>
        <div className="stack">
          <PuzzleCategoryFilters puzzles={puzzles} theme={theme} openingTag={openingTag} onThemeChange={setTheme} onOpeningTagChange={setOpeningTag} />
          <PuzzleRatingSlider value={rating} onChange={(next) => void handleRatingChange(next)} />
          <p className="note">{matches.length.toLocaleString()} match. Reviews come back whatever their rating.</p>
          <label className="field inline"><span>New each day</span><input className="text-input" type="number" inputMode="numeric" min="0" max="100" value={dailyLimit} onChange={(event) => void handleLimitChange(Number(event.target.value))} /></label>
          {availableReviewCards.length > 0 && <p className="note">{stats.reviewsToday} reviewed today, {dailyNewCount} new. {stats.streakDays} {stats.streakDays === 1 ? 'day' : 'days'} in a row. {stats.retentionPercent}% remembered.</p>}
        </div>
      </Sheet>}
    </>
  );
}
