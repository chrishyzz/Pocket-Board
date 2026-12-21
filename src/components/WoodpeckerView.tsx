import { useEffect, useRef, useState } from 'react';
import { db, type PuzzleAttempt, type PuzzleRecord, type WoodpeckerSet } from '../db';
import HoldButton from './HoldButton';
import NewSetForm, { type NewSetRequest } from './NewSetForm';
import PuzzleSolver from './PuzzleSolver';
import type { PuzzleMode } from './PuzzlesView';
import { ActionSheet, NameSheet, type SheetAction } from './Sheet';

interface WoodpeckerViewProps {
  puzzles: PuzzleRecord[];
  mode: PuzzleMode;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  onModeChange: (mode: PuzzleMode) => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

type WoodpeckerPage = 'home' | 'new' | 'run';

function bestCycleTime(set: WoodpeckerSet) {
  const best = set.cycles.reduce<number | undefined>((current, cycle) =>
    current === undefined || cycle.durationMs < current ? cycle.durationMs : current,
  undefined);
  if (best === undefined) return '—';
  const seconds = Math.round(best / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatElapsedTime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function shuffled<T>(items: T[]) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

export default function WoodpeckerView({ puzzles, mode, homeSignal, onModeChange, onViewInAnalysis }: WoodpeckerViewProps) {
  const [page, setPageState] = useState<WoodpeckerPage>('home');
  const [sets, setSets] = useState<WoodpeckerSet[]>([]);
  const [activeSet, setActiveSet] = useState<WoodpeckerSet | null>(null);
  const [activePuzzle, setActivePuzzle] = useState<PuzzleRecord | null>(null);
  const [puzzleComplete, setPuzzleComplete] = useState(false);
  const [notice, setNotice] = useState('');
  const [solverKey, setSolverKey] = useState(0);
  const [clockNow, setClockNow] = useState(Date.now());
  const [heldSet, setHeldSet] = useState<WoodpeckerSet | null>(null);
  const [renamingSet, setRenamingSet] = useState<WoodpeckerSet | null>(null);
  const activeSetRef = useRef<WoodpeckerSet | null>(null);

  function setPage(next: WoodpeckerPage) {
    setPageState(next);
    onModeChange(next === 'home' ? 'home' : 'woodpecker');
  }

  function updateActiveSet(next: WoodpeckerSet | null) {
    activeSetRef.current = next;
    setActiveSet(next);
  }

  async function pauseCycleTimer() {
    const current = activeSetRef.current;
    if (!current?.id || !current.cycleStartedAt) return;
    const updated: WoodpeckerSet = {
      ...current,
      cycleElapsedMs: (current.cycleElapsedMs || 0) + Math.max(0, Date.now() - current.cycleStartedAt),
      cycleStartedAt: undefined,
    };
    updateActiveSet(updated);
    try {
      await db.woodpeckerSets.put(updated);
    } catch (reason) {
      setNotice(reason instanceof Error ? `Could not save the paused cycle time: ${reason.message}` : 'Could not save the paused cycle time.');
    }
    setClockNow(Date.now());
  }

  async function resumeCycleTimer() {
    const current = activeSetRef.current;
    if (!current?.id || current.cycleStartedAt || document.visibilityState === 'hidden') return;
    const updated = { ...current, cycleStartedAt: Date.now() };
    updateActiveSet(updated);
    try {
      await db.woodpeckerSets.put(updated);
    } catch (reason) {
      setNotice(reason instanceof Error ? `Could not save the resumed cycle timer: ${reason.message}` : 'Could not save the resumed cycle timer.');
    }
    setClockNow(Date.now());
  }

  async function refreshSets() {
    setSets(await db.woodpeckerSets.orderBy('createdAt').reverse().toArray());
  }

  useEffect(() => {
    void refreshSets();
  }, []);

  useEffect(() => {
    if (homeSignal && page !== 'home') void returnToSets();
  }, [homeSignal]);

  useEffect(() => {
    if (page !== 'run') return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') void pauseCycleTimer();
      else void resumeCycleTimer();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      void pauseCycleTimer();
    };
  }, [page]);

  async function openSet(source: WoodpeckerSet) {
    const set = { ...source, cycleStartedAt: Date.now(), cycleElapsedMs: source.cycleElapsedMs || 0 };
    const puzzleId = set.puzzleIds[set.currentIndex];
    const puzzle = puzzles.find((item) => item.id === puzzleId);
    if (!puzzle) {
      setNotice('A puzzle in this set is missing from the local catalog.');
      return;
    }
    await db.woodpeckerSets.put(set);
    updateActiveSet(set);
    setActivePuzzle(puzzle);
    setSolverKey((value) => value + 1);
    setPuzzleComplete(false);
    setNotice('');
    setPage('run');
  }

  async function createSet(request: NewSetRequest, matching: PuzzleRecord[]) {
    const picked = shuffled(matching).slice(0, Math.min(request.count, matching.length));
    if (!picked.length) throw new Error('No puzzles match your filters.');
    const record: Omit<WoodpeckerSet, 'id'> = {
      name: request.name,
      puzzleIds: picked.map((puzzle) => puzzle.id),
      currentIndex: 0,
      cycle: 1,
      cycleElapsedMs: 0,
      cycleMistakes: {},
      cycles: [],
      createdAt: Date.now(),
    };
    const id = await db.woodpeckerSets.add(record);
    const saved = await db.woodpeckerSets.get(id);
    if (!saved) throw new Error('The set was not saved.');
    await refreshSets();
    await openSet(saved);
  }

  async function deleteSet(set: WoodpeckerSet) {
    if (set.id === undefined || !window.confirm(`Delete “${set.name}”?`)) return;
    // The timer saves the open set when it stops, which would bring a deleted one back.
    if (activeSetRef.current?.id === set.id) {
      updateActiveSet(null);
      setActivePuzzle(null);
      setPage('home');
    }
    await db.woodpeckerSets.delete(set.id);
    await refreshSets();
  }

  async function saveSetName(set: WoodpeckerSet, name: string) {
    if (set.id === undefined) return;
    await db.woodpeckerSets.update(set.id, { name });
    if (activeSetRef.current?.id === set.id) updateActiveSet({ ...activeSetRef.current!, name });
    await refreshSets();
  }

  function setActions(set: WoodpeckerSet): SheetAction[] {
    return [
      { label: 'Rename', onSelect: () => setRenamingSet(set) },
      { label: 'Delete', danger: true, onSelect: () => void deleteSet(set) },
    ];
  }

  async function recordMistake() {
    if (!activeSet || !activePuzzle || activeSet.id === undefined) return;
    const nextMistakes = {
      ...activeSet.cycleMistakes,
      [activePuzzle.id]: (activeSet.cycleMistakes[activePuzzle.id] || 0) + 1,
    };
    const updated = { ...activeSet, cycleMistakes: nextMistakes };
    await db.woodpeckerSets.put(updated);
    updateActiveSet(updated);
  }

  async function recordSolved(result: { timeMs: number; mistakes: number }) {
    if (!activeSet || !activePuzzle || activeSet.id === undefined) return;
    const attempt: Omit<PuzzleAttempt, 'id'> = {
      puzzleId: activePuzzle.id,
      result: 'solved',
      timeMs: result.timeMs,
      mistakes: result.mistakes,
      date: new Date().toISOString(),
      mode: 'woodpecker',
      setId: activeSet.id,
      cycle: activeSet.cycle,
    };
    await db.attempts.add(attempt);

    const nextIndex = activeSet.currentIndex + 1;
    let updated: WoodpeckerSet;
    if (nextIndex >= activeSet.puzzleIds.length) {
      const durationMs = (activeSet.cycleElapsedMs || 0) + Math.max(0, Date.now() - (activeSet.cycleStartedAt || Date.now()));
      updated = {
        ...activeSet,
        currentIndex: 0,
        cycle: activeSet.cycle + 1,
        cycleStartedAt: undefined,
        cycleElapsedMs: 0,
        cycleMistakes: {},
        cycles: [...activeSet.cycles, {
          number: activeSet.cycle,
          durationMs,
          mistakesByPuzzle: { ...activeSet.cycleMistakes, [activePuzzle.id]: result.mistakes },
          completedAt: new Date().toISOString(),
        }],
      };
      setNotice(`Round ${activeSet.cycle} finished in ${bestCycleTime({ ...activeSet, cycles: [...activeSet.cycles, { number: activeSet.cycle, durationMs, mistakesByPuzzle: activeSet.cycleMistakes, completedAt: new Date().toISOString() }] })}.`);
    } else {
      updated = { ...activeSet, currentIndex: nextIndex };
      setNotice('');
    }
    await db.woodpeckerSets.put(updated);
    updateActiveSet(updated);
    setPuzzleComplete(true);
    await refreshSets();
  }

  async function continueSet() {
    if (!activeSet) return;
    let next = activeSet;
    if (!next.cycleStartedAt) {
      next = { ...next, cycleStartedAt: Date.now(), cycleElapsedMs: next.cycleElapsedMs || 0 };
      await db.woodpeckerSets.put(next);
      updateActiveSet(next);
    }
    const puzzleId = next.puzzleIds[next.currentIndex];
    const puzzle = puzzles.find((item) => item.id === puzzleId);
    if (!puzzle) {
      setNotice('A puzzle in this set is missing from the local catalog.');
      return;
    }
    setActivePuzzle(puzzle);
    setSolverKey((value) => value + 1);
    setPuzzleComplete(false);
    setNotice('');
  }

  async function returnToSets() {
    await pauseCycleTimer();
    updateActiveSet(null);
    setActivePuzzle(null);
    setPuzzleComplete(false);
    void refreshSets();
    setPage('home');
  }

  const renameSheet = renamingSet && <NameSheet title="Rename set" value={renamingSet.name} onSave={(name) => void saveSetName(renamingSet, name)} onClose={() => setRenamingSet(null)} />;

  if (mode === 'woodpecker' && page === 'new') {
    return <NewSetForm puzzles={puzzles} onCancel={() => setPage('home')} onCreate={createSet} />;
  }

  if (mode === 'woodpecker' && page === 'run' && activeSet && activePuzzle) {
    const total = activeSet.puzzleIds.length;
    const roundFinished = puzzleComplete && activeSet.currentIndex === 0;
    const elapsed = formatElapsedTime((activeSet.cycleElapsedMs || 0) + (activeSet.cycleStartedAt ? Math.max(0, clockNow - activeSet.cycleStartedAt) : 0));
    return (
      <>
        <PuzzleSolver
          key={solverKey}
          puzzle={activePuzzle}
          backLabel="Puzzles"
          onBack={() => void returnToSets()}
          progress={`${roundFinished ? total : activeSet.currentIndex + (puzzleComplete ? 0 : 1)} of ${total}`}
          note={notice}
          menuActions={setActions(activeSet).map((action) => ({ ...action, label: `${action.label} this set` }))}
          menuNote={`${activeSet.name}, round ${activeSet.cycle}. ${elapsed} so far${activeSet.cycles.length ? `, best ${bestCycleTime(activeSet)}` : ''}.`}
          nextLabel={roundFinished ? 'Start next round' : 'Next puzzle'}
          canContinue={puzzleComplete}
          onSolved={(result) => void recordSolved(result)}
          onMistake={() => void recordMistake()}
          onNext={() => void continueSet()}
          onViewInAnalysis={(fen) => onViewInAnalysis({ ...activePuzzle, fen })}
        />
        {renameSheet}
      </>
    );
  }
  if (mode !== 'home') return null;

  function progressText(set: WoodpeckerSet) {
    const finished = set.cycles.length;
    if (!set.currentIndex && finished) return `Finished ${finished === 1 ? 'once' : `${finished} times`}, best ${bestCycleTime(set)}`;
    if (!set.currentIndex) return `${set.puzzleIds.length} puzzles, not started`;
    return `${set.currentIndex} of ${set.puzzleIds.length}, round ${set.cycle}${finished ? `, best ${bestCycleTime(set)}` : ''}`;
  }

  return (
    <section className="list-section" aria-label="Woodpecker sets">
      <div className="section-row">
        <h2>Woodpecker sets</h2>
        <button type="button" className="text-button" onClick={() => setPage('new')}>New set</button>
      </div>
      {notice && <p className="note" role="status">{notice}</p>}
      {sets.length ? <>
        <ul className="row-list">
          {sets.map((set) => <li key={set.id}>
            <HoldButton className="row-button" onClick={() => void openSet(set)} onHold={() => setHeldSet(set)}>
              <span className="row-copy">
                <strong>{set.name}</strong>
                <small>{progressText(set)}</small>
                {set.currentIndex > 0 && <span className="progress-bar" aria-hidden="true"><i style={{ width: `${set.currentIndex / set.puzzleIds.length * 100}%` }} /></span>}
              </span>
              <span className="row-chevron" aria-hidden="true">›</span>
            </HoldButton>
          </li>)}
        </ul>
        <p className="note">Hold a set to rename or delete it.</p>
      </> : <p className="note">The same puzzles, over and over, faster each time.</p>}
      {heldSet && <ActionSheet title={heldSet.name} actions={setActions(heldSet)} onClose={() => setHeldSet(null)} />}
      {renameSheet}
    </section>
  );
}
