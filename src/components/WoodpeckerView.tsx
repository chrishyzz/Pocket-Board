import { useEffect, useState } from 'react';
import { db, type PuzzleAttempt, type PuzzleRecord, type WoodpeckerSet } from '../db';
import NewSetForm, { type NewSetRequest } from './NewSetForm';
import PuzzleSolver from './PuzzleSolver';

interface WoodpeckerViewProps {
  puzzles: PuzzleRecord[];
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

export default function WoodpeckerView({ puzzles }: WoodpeckerViewProps) {
  const [page, setPage] = useState<WoodpeckerPage>('home');
  const [sets, setSets] = useState<WoodpeckerSet[]>([]);
  const [activeSet, setActiveSet] = useState<WoodpeckerSet | null>(null);
  const [activePuzzle, setActivePuzzle] = useState<PuzzleRecord | null>(null);
  const [puzzleComplete, setPuzzleComplete] = useState(false);
  const [notice, setNotice] = useState('');
  const [solverKey, setSolverKey] = useState(0);
  const [clockNow, setClockNow] = useState(Date.now());

  async function refreshSets() {
    setSets(await db.woodpeckerSets.orderBy('createdAt').reverse().toArray());
  }

  useEffect(() => {
    void refreshSets();
  }, []);

  useEffect(() => {
    if (page !== 'run') return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [page]);

  async function openSet(source: WoodpeckerSet) {
    let set = source;
    if (!set.cycleStartedAt) {
      set = { ...set, cycleStartedAt: Date.now() };
      await db.woodpeckerSets.put(set);
    }
    const puzzleId = set.puzzleIds[set.currentIndex];
    const puzzle = puzzles.find((item) => item.id === puzzleId);
    if (!puzzle) {
      setNotice('A puzzle in this set is missing from the local catalog.');
      return;
    }
    setActiveSet(set);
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
    await db.woodpeckerSets.delete(set.id);
    await refreshSets();
  }

  async function recordMistake() {
    if (!activeSet || !activePuzzle || activeSet.id === undefined) return;
    const nextMistakes = {
      ...activeSet.cycleMistakes,
      [activePuzzle.id]: (activeSet.cycleMistakes[activePuzzle.id] || 0) + 1,
    };
    const updated = { ...activeSet, cycleMistakes: nextMistakes };
    await db.woodpeckerSets.put(updated);
    setActiveSet(updated);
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
      const durationMs = Date.now() - (activeSet.cycleStartedAt || Date.now());
      updated = {
        ...activeSet,
        currentIndex: 0,
        cycle: activeSet.cycle + 1,
        cycleStartedAt: undefined,
        cycleMistakes: {},
        cycles: [...activeSet.cycles, {
          number: activeSet.cycle,
          durationMs,
          mistakesByPuzzle: { ...activeSet.cycleMistakes, [activePuzzle.id]: result.mistakes },
          completedAt: new Date().toISOString(),
        }],
      };
      setNotice(`Cycle ${activeSet.cycle} complete in ${bestCycleTime({ ...activeSet, cycles: [...activeSet.cycles, { number: activeSet.cycle, durationMs, mistakesByPuzzle: activeSet.cycleMistakes, completedAt: new Date().toISOString() }] })}. The set is ready to repeat.`);
    } else {
      updated = { ...activeSet, currentIndex: nextIndex };
      setNotice('Puzzle solved. Continue to the next position in your set.');
    }
    await db.woodpeckerSets.put(updated);
    setActiveSet(updated);
    setPuzzleComplete(true);
    await refreshSets();
  }

  async function continueSet() {
    if (!activeSet) return;
    let next = activeSet;
    if (!next.cycleStartedAt) {
      next = { ...next, cycleStartedAt: Date.now() };
      await db.woodpeckerSets.put(next);
      setActiveSet(next);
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

  function returnToSets() {
    setActiveSet(null);
    setActivePuzzle(null);
    setPuzzleComplete(false);
    void refreshSets();
    setPage('home');
  }

  if (page === 'new') {
    return <NewSetForm puzzles={puzzles} onCancel={() => setPage('home')} onCreate={createSet} />;
  }

  if (page === 'run' && activeSet && activePuzzle) {
    const progress = `CYCLE ${activeSet.cycles.length + (puzzleComplete && activeSet.currentIndex === 0 ? 0 : 1)} · ${puzzleComplete && activeSet.currentIndex === 0 ? activeSet.puzzleIds.length : activeSet.currentIndex} / ${activeSet.puzzleIds.length} SOLVED`;
    return (
      <div className="woodpecker-run">
        <div className="woodpecker-run-heading">
          <button className="back-link" onClick={returnToSets}>‹ Sets</button>
          <h2>{activeSet.name}</h2>
          <div className="woodpecker-run-stats"><span>Cycle <strong>{activeSet.cycles.length + 1}</strong></span><span>Elapsed <strong>{formatElapsedTime(Math.max(0, clockNow - (activeSet.cycleStartedAt || clockNow)))}</strong></span><span>Best <strong>{bestCycleTime(activeSet)}</strong></span></div>
        </div>
        {notice && <p className="puzzle-notice" role="status">{notice}</p>}
        <PuzzleSolver
          key={solverKey}
          puzzle={activePuzzle}
          progress={progress}
          nextLabel={activeSet.currentIndex === 0 && activeSet.cycles.length > 0 ? 'Start next cycle' : 'Next in set'}
          onSolved={(result) => void recordSolved(result)}
          onMistake={() => void recordMistake()}
          onNext={() => void continueSet()}
        />
      </div>
    );
  }

  return (
    <section className="woodpecker-home">
      <div className="puzzle-filter-heading"><div><h2>Woodpecker</h2></div></div>
      {notice && <p className="puzzle-notice" role="status">{notice}</p>}
      <button className="primary-button woodpecker-choice" onClick={() => setPage('new')}><span><strong>New Set</strong><small>Choose the positions you want to repeat.</small></span><b>+</b></button>
      <div className="woodpecker-existing-sets">
        <div className="puzzle-filter-heading"><div><h2>Your sets</h2></div></div>
        {sets.length ? (
          <ul className="woodpecker-set-list">
            {sets.map((set) => (
              <li className="woodpecker-set-row" key={set.id}>
                <button className="woodpecker-set-open" onClick={() => void openSet(set)}>
                  <span className="woodpecker-set-main"><strong>{set.name}</strong><small>{set.currentIndex} / {set.puzzleIds.length} this cycle · {set.cycles.length} {set.cycles.length === 1 ? 'cycle' : 'cycles'} complete</small></span>
                  <span className="woodpecker-best">{bestCycleTime(set)}<small>best</small></span>
                </button>
                <button className="delete-button" onClick={() => void deleteSet(set)} aria-label={`Delete ${set.name}`}>×</button>
              </li>
            ))}
          </ul>
        ) : <div className="puzzle-start-state"><p>No sets yet. Create a set to start a repeating practice cycle.</p></div>}
      </div>
    </section>
  );
}