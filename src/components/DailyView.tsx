import type { Color } from 'chessops/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, type DailyItem, type DailyPuzzle, type DailyRoutine, type DailyState, type PuzzleRecord, type SparSettings, type StudyRecord } from '../db';
import {
  buildLibrary,
  detectSide,
  findWhereGameLeft,
  isOffered,
  loadDailyState,
  notesAt,
  numberedMove,
  pickDailyItems,
  repertoireStudy,
  seenKey,
  setupAt,
  todayKey,
  type GameCheck,
} from '../lib/daily';
import { choosePuzzleCount, pickMorePuzzles, preparePuzzles } from '../lib/dailyPuzzles';
import { chooseSparStudy, DEFAULT_SPAR_SETTINGS, prepareSpar } from '../lib/dailySpar';
import { openingChapters, openingLibrary } from '../lib/openingChapters';
import { chapterTitle, isMainChapter, loadPractice, PRACTICE_COUNT } from '../lib/practice';
import DailyPuzzlesView, { type OpenDailyPuzzle } from './DailyPuzzlesView';
import { OpeningsSheet, PuzzleCountSheet, SparStudySheet } from './DailySheets';
import MiniBoard from './MiniBoard';
import NextMovesExercise from './NextMovesExercise';
import PracticeView from './PracticeView';
import SetupExercise from './SetupExercise';

interface DailyViewProps {
  active: boolean;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  onOpenLibrary: () => void;
  onSpar: (fen: string, title: string, color: Color, daily?: SparSettings) => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

type Screen = { name: 'home' } | { name: 'exercise'; index: number } | { name: 'done' } | { name: 'check' } | { name: 'left'; game: GameCheck } | { name: 'practice' } | { name: 'puzzles'; puzzles: OpenDailyPuzzle[]; doneBefore: number };

/** One row on the home screen, and one part of the routine. */
interface DailyStep {
  name: string;
  title: string;
  detail: string;
  fen?: string;
  orientation?: Color;
  /** Set up, with something left to do. */
  ready: boolean;
  done: boolean;
  open: () => void;
  change?: () => void;
}

const EMPTY_BOARD = '8/8/8/8/8/8/8/8';

function describePuzzles(puzzles: DailyPuzzle[]) {
  const labels = { missed: 'you missed', woodpecker: 'Woodpecker', new: 'new' };
  return (['missed', 'woodpecker', 'new'] as const).flatMap((source) => {
    const amount = puzzles.filter((item) => item.source === source).length;
    return amount ? [`${amount} ${labels[source]}`] : [];
  }).join(', ');
}

/** A puzzle starts with the opponent's move, so the solver has the other side. */
function solverColor(puzzle: PuzzleRecord): Color {
  return puzzle.fen.split(' ')[1] === 'w' ? 'black' : 'white';
}

export default function DailyView({ active, homeSignal, onOpenLibrary, onSpar, onViewInAnalysis }: DailyViewProps) {
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [state, setState] = useState<DailyState | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [error, setError] = useState('');
  const [checkError, setCheckError] = useState('');
  const [gameText, setGameText] = useState('');
  const [gameSide, setGameSide] = useState<Color | null>(null);
  const [movesToday, setMovesToday] = useState(0);
  const [routine, setRoutine] = useState<DailyRoutine | null>(null);
  const [puzzles, setPuzzles] = useState<OpenDailyPuzzle[] | null>(null);
  const [puzzleError, setPuzzleError] = useState('');
  const [sheet, setSheet] = useState<'spar' | 'puzzles' | 'openings' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const repertoire = useMemo(() => repertoireStudy(studies, state), [studies, state?.repertoireId, state?.excludedStudyIds]);
  const included = useMemo(() => repertoire ? [repertoire] : [], [repertoire]);
  const library = useMemo(() => buildLibrary(included), [included]);
  const openings = useMemo(() => repertoire ? openingLibrary(repertoire, state?.chapterKeys, library) : library, [repertoire, state?.chapterKeys, library]);

  const save = useCallback(async (next: DailyState) => {
    setState(next);
    try {
      await db.dailyState.put(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save today’s progress.');
    }
  }, []);

  const showPuzzles = useCallback(async (loading: Promise<DailyRoutine>) => {
    try {
      const { puzzles: items } = await loading;
      const records = await db.puzzles.bulkGet(items.map((item) => item.puzzleId));
      const found = items.flatMap((item, index) => {
        const puzzle = records[index];
        return puzzle ? [{ item, puzzle }] : [];
      });
      setPuzzles(found);
      setPuzzleError('');
      return found;
    } catch (reason) {
      setPuzzleError(reason instanceof Error ? reason.message : 'Today’s puzzles could not be opened.');
      return [];
    }
  }, []);

  const refresh = useCallback(async () => {
    // On their own, because they wait for the puzzle collection to be ready and the rest of this tab doesn't have to.
    void showPuzzles(preparePuzzles());
    try {
      const [savedStudies, savedState, practice, savedRoutine] = await Promise.all([db.studies.toArray(), loadDailyState(), loadPractice(), prepareSpar()]);
      setRoutine(savedRoutine);
      setStudies(savedStudies);
      setMovesToday(practice.doneToday);
      setState((current) => current || savedState);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your notes could not be opened.');
    }
  }, [showPuzzles]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    if (!homeSignal) return;
    setScreen({ name: 'home' });
    void refresh();
  }, [homeSignal, refresh]);

  // A new day gets a fresh five. A position no longer in the notes is replaced, and what is done stays done.
  useEffect(() => {
    if (!state || !active || screen.name !== 'home') return;
    const today = todayKey();
    const keep = state.date === today ? state.items.filter((item) => item.done || isOffered(openings, item)) : [];
    if (keep.length && keep.length === state.items.length) return;
    const items = pickDailyItems(openings, state.seen, keep);
    if (!items.length && !state.items.length) return;
    // Remembered, so adding a second study, such as one to spar from, doesn't raise the question again.
    const repertoireId = state.repertoireId ?? (repertoire?.chapters.some((chapter) => isMainChapter(chapterTitle(chapter))) ? repertoire.id : undefined);
    void save({ ...state, date: today, items, repertoireId });
  }, [state, active, screen.name, openings, repertoire, save]);

  useEffect(() => { window.scrollTo(0, 0); }, [screen]);

  if (error) return <main className="screen"><h1>Today</h1><p className="error-message" role="alert">{error}</p></main>;
  if (!state || !routine) return <main className="screen"><h1>Today</h1><p className="muted-copy">Opening your notes…</p></main>;

  const items = state.items;
  const nextIndex = items.findIndex((item) => !item.done);
  const finished = items.length > 0 && nextIndex < 0;
  const count = ['zero', 'one', 'two', 'three', 'four', 'five'][items.length] || items.length;
  // Chapters that are only a starting position borrow notes from the rest of the study.
  const notesFor = (key: string) => notesAt(openings, key) || notesAt(library, key);
  const setupFor = (key: string) => setupAt(openings, key) || setupAt(library, key);

  function takeawayFor(item: DailyItem) {
    if (item.kind === 'setup') return setupFor(item.positionKey)?.moves.map((move) => move.comment).filter(Boolean).at(-1);
    const notes = notesFor(item.positionKey);
    return notes?.comments[0] || notes?.lines.flatMap(({ moves }) => moves.map((move) => move.comment)).find(Boolean);
  }

  function finishItem(index: number) {
    if (!state) return;
    const item = items[index];
    const nextItems = items.map((other, position) => position === index ? { ...other, done: true, takeaway: takeawayFor(item) } : other);
    void save({ ...state, items: nextItems, seen: { ...state.seen, [seenKey(item)]: Date.now() } });
    const following = nextItems.findIndex((other) => !other.done);
    setScreen(following < 0 ? { name: 'done' } : { name: 'exercise', index: following });
  }

  function someMore() {
    if (!state) return;
    const next = pickDailyItems(openings, state.seen);
    void save({ ...state, date: todayKey(), items: next });
    setScreen(next.length ? { name: 'exercise', index: 0 } : { name: 'home' });
  }

  function chooseRepertoire(id: number) {
    if (state && id !== repertoire?.id) void save({ ...state, repertoireId: id, chapterKeys: undefined, date: '', items: [] });
  }

  function chooseChapters(chapterKeys: string[]) {
    if (!state || !repertoire) return;
    const done = items.filter((item) => item.done);
    void save({ ...state, chapterKeys, items: pickDailyItems(openingLibrary(repertoire, chapterKeys, library), state.seen, done) });
  }

  async function openSpar() {
    try {
      const next = routine?.spar?.done ? await prepareSpar(true) : routine;
      if (!next?.spar) return setSheet('spar');
      setRoutine(next);
      onSpar(next.spar.fen, next.spar.title, next.spar.color, next.sparSettings || DEFAULT_SPAR_SETTINGS);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Today’s position could not be opened.');
    }
  }

  async function openPuzzles() {
    const all = puzzles?.every(({ item }) => item.done) ? await showPuzzles(pickMorePuzzles()) : puzzles || [];
    const left = all.filter(({ item }) => !item.done);
    if (left.length) setScreen({ name: 'puzzles', puzzles: left, doneBefore: all.length - left.length });
  }

  function openOpenings() {
    if (!studies.length) return onOpenLibrary();
    if (!items.length) return setSheet('openings');
    setScreen(finished ? { name: 'done' } : { name: 'exercise', index: nextIndex });
  }

  function checkGame(text: string, side: Color) {
    setCheckError('');
    try {
      setScreen({ name: 'left', game: findWhereGameLeft(library, text, side) });
    } catch (reason) {
      setCheckError(reason instanceof Error ? reason.message : 'That game could not be read.');
    }
  }

  function changeGame(text: string) {
    setGameText(text);
    setCheckError('');
    const detected = detectSide(text, studies);
    if (detected) setGameSide(detected);
  }

  function closeGame() {
    setGameText('');
    setGameSide(null);
    setScreen({ name: 'home' });
  }

  async function checkFile(file?: File) {
    if (!file) return;
    changeGame(await file.text());
    if (fileRef.current) fileRef.current.value = '';
  }

  if (screen.name === 'puzzles') {
    return <DailyPuzzlesView puzzles={screen.puzzles} doneBefore={screen.doneBefore} onBack={() => { void refresh(); setScreen({ name: 'home' }); }} onViewInAnalysis={onViewInAnalysis} />;
  }

  if (screen.name === 'practice') {
    return <PracticeView studies={included} onBack={() => { void refresh(); setScreen({ name: 'home' }); }} onSpar={onSpar} />;
  }

  if (screen.name === 'exercise') {
    const item = items[screen.index];
    const isLast = items.filter((other) => !other.done).length <= 1;
    const nextLabel = isLast ? 'Finish' : 'Next';
    const setup = item.kind === 'setup' ? setupFor(item.positionKey) : null;
    const notes = item.kind === 'moves' ? notesFor(item.positionKey) : null;
    const turn = item.fen.split(' ')[1] === 'w' ? 'White' : 'Black';
    return (
      <main className="screen daily-screen">
        <div className="daily-progress">
          <button type="button" className="back-link" onClick={() => setScreen({ name: 'home' })}>Stop here</button>
          <span>{screen.index + 1} of {items.length}</span>
        </div>
        <div className="daily-progress-bar" aria-hidden="true">{items.map((other, index) => <i key={seenKey(other)} className={other.done || index === screen.index ? 'filled' : ''} />)}</div>
        {setup && <SetupExercise key={seenKey(item)} setup={setup} detail={item.title} nextLabel={nextLabel} onNext={() => finishItem(screen.index)} />}
        {notes && <NextMovesExercise
          key={seenKey(item)}
          fen={item.fen}
          orientation={item.orientation}
          notes={notes}
          title="What happens next?"
          intro={`From “${item.title}”. ${turn} to move. Play a few moves for both sides.`}
          nextLabel={nextLabel}
          onNext={() => finishItem(screen.index)}
          onSpar={() => onSpar(item.fen, `${item.title} · ${item.detail}`, item.orientation)}
          onNotesChanged={() => void refresh()}
        />}
        {!setup && !notes && <><p className="muted-copy">This position is no longer in your notes.</p><button type="button" className="primary-button daily-wide" onClick={() => finishItem(screen.index)}>{nextLabel}</button></>}
      </main>
    );
  }

  if (screen.name === 'left') {
    const { game } = screen;
    const notes = notesAt(library, game.positionKey);
    const moveNumber = Number(game.fen.split(' ')[5]);
    const played = game.played && numberedMove(game.fen, game.played);
    const you = game.leftBy === 'you';
    const who = you ? 'you' : 'your opponent';
    const expected = [...new Set(notes?.lines.map(({ moves }) => moves[0].san))];
    const boardFen = you ? game.fen : game.fenAfter || game.fen;
    const sparTitle = `${notes?.source.chapterTitle || 'Game'} · move ${moveNumber}`;
    return (
      <main className="screen daily-screen">
        <button type="button" className="back-link" onClick={() => setScreen({ name: 'check' })}>‹ Check a game</button>
        {notes && game.notesContinue && played && you ? <NextMovesExercise
          key={game.fen}
          fen={game.fen}
          orientation={game.side}
          notes={notes}
          title={`You left your notes at move ${moveNumber}`}
          intro={`From “${notes.source.chapterTitle}”. You played ${played}. What would you play here now?`}
          gameMove={played}
          nextLabel="Done"
          onNext={closeGame}
          onSpar={() => onSpar(game.fen, sparTitle, game.side)}
          onNotesChanged={() => void refresh()}
        /> : <div className="daily-exercise">
          <header className="daily-exercise-heading">
            <h1>{!played ? 'The whole game is in your notes' : game.notesContinue ? `Your opponent left your notes at move ${moveNumber}` : `Your notes stop at move ${moveNumber}`}</h1>
            <p>{!played ? 'It ended before leaving any line you have saved.'
              : game.notesContinue ? `You were still in your notes. Your opponent played ${played}, which isn’t in them.`
                : `The game followed them all the way, then ${who} played ${played}.`}</p>
          </header>
          <span className="daily-large-board"><MiniBoard fen={boardFen} orientation={game.side} /></span>
          {played && game.notesContinue && <p className="daily-note">Your notes cover {expected.join(', ')} here.</p>}
          {notes?.comments.map((comment) => <blockquote className="daily-quote" key={comment}>{comment}</blockquote>)}
          <div className="daily-actions">
            <button type="button" className="secondary-button" onClick={() => onSpar(boardFen, sparTitle, game.side)}>Spar from here</button>
            <button type="button" className="primary-button" onClick={closeGame}>Done</button>
          </div>
        </div>}
      </main>
    );
  }

  if (screen.name === 'check') {
    return (
      <main className="screen daily-screen">
        <button type="button" className="back-link" onClick={() => setScreen({ name: 'home' })}>‹ Today</button>
        <h1>Check a game</h1>
        <p className="daily-lead">Paste a game to find where it left your notes.</p>
        <textarea className="daily-game-input" value={gameText} onChange={(event) => changeGame(event.target.value)} rows={9} aria-label="Game PGN" placeholder="1. e4 c5 2. Nf3 Nc6 …" />
        <div className="daily-side" role="group" aria-label="Which side did you play?">
          <span>I played</span>
          {(['white', 'black'] as const).map((side) => <button type="button" key={side} className={gameSide === side ? 'active' : ''} aria-pressed={gameSide === side} onClick={() => setGameSide(side)}>{side === 'white' ? 'White' : 'Black'}</button>)}
        </div>
        {checkError && <p className="error-message" role="alert">{checkError}</p>}
        <input ref={fileRef} type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain" hidden onChange={(event) => void checkFile(event.target.files?.[0])} />
        <button type="button" className="primary-button daily-wide" onClick={() => gameSide && checkGame(gameText, gameSide)} disabled={!gameText.trim() || !gameSide}>Find the moment</button>
        <button type="button" className="secondary-button daily-wide" onClick={() => fileRef.current?.click()}>Choose a PGN file</button>
        <p className="daily-note">The game is only used for this check. It isn’t saved.</p>
      </main>
    );
  }

  if (screen.name === 'done') {
    return (
      <main className="screen daily-screen">
        <h1>That’s your {count}</h1>
        <p className="daily-lead">From your notes today:</p>
        <ul className="daily-takeaways">
          {items.map((item) => <li key={seenKey(item)}>
            <span>{item.title} · {item.detail}</span>
            <p>{item.takeaway || 'No comment saved here yet.'}</p>
            <button type="button" className="quiet-button" onClick={() => onSpar(item.fen, `${item.title} · ${item.detail}`, item.orientation)}>Spar this</button>
          </li>)}
        </ul>
        <div className="daily-actions">
          <button type="button" className="secondary-button" onClick={someMore}>Some more</button>
          <button type="button" className="primary-button" onClick={() => setScreen({ name: 'home' })}>Back to Today</button>
        </div>
      </main>
    );
  }

  const { spar, sparSettings = DEFAULT_SPAR_SETTINGS } = routine;
  const puzzlesLeft = puzzles?.filter(({ item }) => !item.done) || [];
  const puzzlesDone = !!puzzles?.length && !puzzlesLeft.length;
  const nextPuzzle = (puzzlesLeft[0] || puzzles?.at(-1))?.puzzle;
  const nextItem = items[nextIndex] || items.at(-1);
  const chapters = repertoire ? openingChapters(repertoire, state.chapterKeys) : [];
  const chosenChapters = chapters.filter((chapter) => chapter.chosen);
  const itemsDone = items.filter((item) => item.done).length;

  const steps: DailyStep[] = [
    {
      name: 'Spar',
      title: spar ? 'Spar' : 'Spar a position',
      detail: !spar ? 'Pick a study to play from'
        : spar.done ? 'Tap for another'
          : `${spar.title}, ${spar.color === 'white' ? 'White' : 'Black'}${sparSettings.minutes ? `, ${sparSettings.minutes} min` : ''}`,
      fen: spar?.fen,
      orientation: spar?.color,
      ready: !!spar && !spar.done,
      done: !!spar?.done,
      open: () => void openSpar(),
      change: spar && (() => setSheet('spar')),
    },
    {
      name: 'Puzzles',
      title: puzzles?.length ? `${puzzles.length} ${puzzles.length === 1 ? 'puzzle' : 'puzzles'}` : 'Puzzles',
      detail: puzzleError || (!puzzles ? 'Getting them ready…'
        : !puzzles.length ? 'None left at your rating'
          : puzzlesDone ? 'Tap for more'
            : puzzlesLeft.length < puzzles.length ? `${puzzles.length - puzzlesLeft.length} of ${puzzles.length} done`
              : describePuzzles(puzzles.map(({ item }) => item))),
      fen: nextPuzzle?.fen,
      orientation: nextPuzzle && solverColor(nextPuzzle),
      ready: puzzlesLeft.length > 0,
      done: puzzlesDone,
      open: () => void openPuzzles(),
      change: () => setSheet('puzzles'),
    },
    {
      name: 'Openings',
      title: items.length ? `${items.length} from your openings` : 'Openings',
      detail: !studies.length ? 'Import your opening study'
        : !repertoire ? 'Pick your opening study'
          : !items.length ? 'No line long enough here yet'
            : finished ? 'Tap for today’s notes'
              : itemsDone ? `${itemsDone} of ${items.length} done`
                : chosenChapters.length > 2 ? `${chosenChapters.length} chapters` : chosenChapters.map(({ title }) => title).join(', '),
      fen: nextItem?.fen,
      orientation: nextItem?.orientation,
      ready: nextIndex >= 0,
      done: finished,
      open: openOpenings,
      change: repertoire && (() => setSheet('openings')),
    },
  ];
  // A step that isn't set up yet doesn't hold up the others.
  const nextStep = steps.find((step) => step.ready);
  const allDone = !nextStep && !!puzzles && steps.some((step) => step.done);
  const started = steps.some((step) => step.done) || itemsDone > 0 || (!!puzzles && puzzlesLeft.length < puzzles.length);

  return (
    <main className="screen daily-screen">
      <h1>{allDone ? 'Done for today' : 'Today'}</h1>
      <ol className="daily-list">
        {steps.map((step) => <li key={step.name} className={step.done ? 'done' : ''}>
          <button type="button" className="row-button" onClick={step.open}>
            <MiniBoard fen={step.fen || EMPTY_BOARD} orientation={step.orientation || 'white'} />
            <span className="row-copy">
              <strong>{step.title}{step.done && <span className="daily-done-mark">Done</span>}</strong>
              <small>{step.detail}</small>
            </span>
          </button>
          {step.change && <button type="button" className="text-button" aria-label={`Change ${step.name.toLowerCase()}`} onClick={step.change}>Change</button>}
        </li>)}
      </ol>
      {nextStep && <button type="button" className="primary-button daily-wide" onClick={nextStep.open}>{started ? 'Carry on' : 'Start'}</button>}
      {library.chapterCount > 0 && <section className="daily-more">
        <button type="button" className="secondary-button practice-open" onClick={() => setScreen({ name: 'practice' })}>
          <span>Practise your moves</span>
          <small>{movesToday >= PRACTICE_COUNT ? 'Done for today' : movesToday ? `${movesToday} of ${PRACTICE_COUNT} today` : `${PRACTICE_COUNT} a day, from White or Black`}</small>
        </button>
        <button type="button" className="secondary-button" onClick={() => { setCheckError(''); setScreen({ name: 'check' }); }}>Check a game against my notes</button>
      </section>}
      {sheet === 'spar' && <SparStudySheet
        studies={studies}
        chosenId={routine.sparStudyId}
        onChoose={(id) => void chooseSparStudy(id).then(setRoutine).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not save that choice.'))}
        onOpenLibrary={onOpenLibrary}
        onClose={() => setSheet(null)}
      />}
      {sheet === 'puzzles' && <PuzzleCountSheet
        count={routine.puzzleCount}
        onChoose={(puzzleCount) => {
          setRoutine({ ...routine, puzzleCount });
          void showPuzzles(choosePuzzleCount(puzzleCount));
        }}
        onClose={() => setSheet(null)}
      />}
      {sheet === 'openings' && <OpeningsSheet
        studies={studies}
        repertoire={repertoire}
        chapters={chapters}
        onChooseStudy={chooseRepertoire}
        onChooseChapters={chooseChapters}
        onClose={() => setSheet(null)}
      />}
    </main>
  );
}
