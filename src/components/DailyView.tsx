import type { Color } from 'chessops/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, type DailyItem, type DailyState, type PuzzleRecord, type StudyRecord } from '../db';
import {
  buildLibrary,
  detectSide,
  findWhereGameLeft,
  loadDailyState,
  notesAt,
  numberedMove,
  pickDailyItems,
  repertoireStudy,
  seenKey,
  setupAt,
  todayKey,
  type GameCheck,
  type NotesLibrary,
} from '../lib/daily';
import { loadMissedPuzzles, MISSED_COUNT, type MissedPuzzle, type MissedPuzzles } from '../lib/missedPuzzles';
import { loadPractice, PRACTICE_COUNT } from '../lib/practice';
import MiniBoard from './MiniBoard';
import MissedView from './MissedView';
import NextMovesExercise from './NextMovesExercise';
import PracticeView from './PracticeView';
import SetupExercise from './SetupExercise';

interface DailyViewProps {
  active: boolean;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  onOpenPuzzles: () => void;
  onOpenSpar: () => void;
  onOpenLibrary: () => void;
  onSpar: (fen: string, title: string, color: Color) => void;
  onViewInAnalysis: (puzzle: PuzzleRecord) => void;
}

type Screen = { name: 'home' } | { name: 'exercise'; index: number } | { name: 'done' } | { name: 'check' } | { name: 'left'; game: GameCheck } | { name: 'practice' } | { name: 'missed'; puzzles: MissedPuzzle[] };

function isUsable(item: DailyItem, library: NotesLibrary) {
  return item.kind === 'setup' ? !!setupAt(library, item.positionKey) : !!notesAt(library, item.positionKey)?.lines.length;
}

export default function DailyView({ active, homeSignal, onOpenPuzzles, onOpenSpar, onOpenLibrary, onSpar, onViewInAnalysis }: DailyViewProps) {
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [state, setState] = useState<DailyState | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [error, setError] = useState('');
  const [checkError, setCheckError] = useState('');
  const [gameText, setGameText] = useState('');
  const [gameSide, setGameSide] = useState<Color | null>(null);
  const [movesToday, setMovesToday] = useState(0);
  const [missed, setMissed] = useState<MissedPuzzles>({ puzzles: [], doneToday: 0 });
  const fileRef = useRef<HTMLInputElement>(null);

  const repertoire = useMemo(() => repertoireStudy(studies, state), [studies, state?.repertoireId, state?.excludedStudyIds]);
  const included = useMemo(() => repertoire ? [repertoire] : [], [repertoire]);
  const library = useMemo(() => buildLibrary(included), [included]);

  const save = useCallback(async (next: DailyState) => {
    setState(next);
    try {
      await db.dailyState.put(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save today’s progress.');
    }
  }, []);

  const refresh = useCallback(async () => {
    // On its own, because it waits for the puzzles to be ready and the rest of this tab doesn't have to.
    void loadMissedPuzzles().then(setMissed).catch((reason: unknown) => console.error('Missed puzzles could not be loaded.', reason));
    try {
      const [savedStudies, savedState, practice] = await Promise.all([db.studies.toArray(), loadDailyState(), loadPractice()]);
      setStudies(savedStudies);
      setMovesToday(practice.doneToday);
      setState((current) => current || savedState);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your notes could not be opened.');
    }
  }, []);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    if (!homeSignal) return;
    setScreen({ name: 'home' });
    void refresh();
  }, [homeSignal, refresh]);

  // A new day, or notes that no longer hold today's positions, gets a fresh five.
  useEffect(() => {
    if (!state || !active || screen.name !== 'home') return;
    const today = todayKey();
    const current = state.date === today && state.items.length > 0 && state.items.every((item) => isUsable(item, library));
    if (current) return;
    const items = pickDailyItems(library, state.seen);
    if (!items.length && !state.items.length) return;
    void save({ ...state, date: today, items });
  }, [state, active, screen.name, library, save]);

  useEffect(() => { window.scrollTo(0, 0); }, [screen]);

  if (error) return <main className="screen"><h1>Today</h1><p className="error-message" role="alert">{error}</p></main>;
  if (!state) return <main className="screen"><h1>Today</h1><p className="muted-copy">Opening your notes…</p></main>;

  const items = state.items;
  const nextIndex = items.findIndex((item) => !item.done);
  const finished = items.length > 0 && nextIndex < 0;
  const count = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five'][items.length] || items.length;

  function takeawayFor(item: DailyItem) {
    if (item.kind === 'setup') return setupAt(library, item.positionKey)?.moves.map((move) => move.comment).filter(Boolean).at(-1);
    const notes = notesAt(library, item.positionKey);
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

  function anotherFive() {
    if (!state) return;
    void save({ ...state, date: todayKey(), items: pickDailyItems(library, state.seen) });
    setScreen({ name: 'home' });
  }

  function chooseRepertoire(id: number) {
    if (state) void save({ ...state, repertoireId: id, date: '', items: [] });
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

  if (screen.name === 'missed') {
    return <MissedView puzzles={screen.puzzles} onBack={() => { void refresh(); setScreen({ name: 'home' }); }} onViewInAnalysis={onViewInAnalysis} />;
  }

  if (screen.name === 'practice') {
    return <PracticeView studies={included} onBack={() => { void refresh(); setScreen({ name: 'home' }); }} onSpar={onSpar} />;
  }

  if (screen.name === 'exercise') {
    const item = items[screen.index];
    const isLast = items.filter((other) => !other.done).length <= 1;
    const nextLabel = isLast ? 'Finish' : 'Next';
    const setup = item.kind === 'setup' ? setupAt(library, item.positionKey) : null;
    const notes = item.kind === 'moves' ? notesAt(library, item.positionKey) : null;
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
        <h1>That’s your {String(count).toLowerCase()}</h1>
        <p className="daily-lead">From your notes today:</p>
        <ul className="daily-takeaways">
          {items.map((item) => <li key={seenKey(item)}>
            <span>{item.title} · {item.detail}</span>
            <p>{item.takeaway || 'No comment saved here yet.'}</p>
            <button type="button" className="quiet-button" onClick={() => onSpar(item.fen, `${item.title} · ${item.detail}`, item.orientation)}>Spar this</button>
          </li>)}
        </ul>
        <button type="button" className="primary-button daily-wide" onClick={() => setScreen({ name: 'home' })}>Finish</button>
      </main>
    );
  }

  const missedLeft = Math.max(0, MISSED_COUNT - missed.doneToday);
  const studyChoices = studies.map((study) => <label key={study.id}>
    <input type="radio" name="repertoire" checked={study.id === repertoire?.id} onChange={() => chooseRepertoire(study.id!)} />
    <span>{study.title}</span>
  </label>);

  if (studies.length > 1 && !repertoire) {
    return (
      <main className="screen daily-screen">
        <h1>Which is your repertoire?</h1>
        <p className="daily-lead">Your daily five, your moves and game checks all come from this one study.</p>
        <div className="daily-sources">{studyChoices}</div>
      </main>
    );
  }

  return (
    <main className="screen daily-screen">
      <h1>{finished ? 'Done for today' : items.length ? `Today’s ${String(count).toLowerCase()}` : 'Today'}</h1>
      {items.length ? <>
        <ol className="daily-list">
          {items.map((item) => <li key={seenKey(item)} className={item.done ? 'done' : ''}>
            <MiniBoard fen={item.fen} orientation={item.orientation} />
            <span className="daily-list-copy"><strong>{item.title}</strong><small>{item.kind === 'setup' ? 'Piece setup' : 'Next moves'} · {item.detail}</small></span>
            {item.done && <span className="daily-done-mark">Done</span>}
          </li>)}
        </ol>
        {finished
          ? <div className="daily-actions"><button type="button" className="secondary-button" onClick={anotherFive}>Another five</button><button type="button" className="primary-button" onClick={() => setScreen({ name: 'done' })}>See today’s notes</button></div>
          : <button type="button" className="primary-button daily-wide" onClick={() => setScreen({ name: 'exercise', index: nextIndex })}>{nextIndex > 0 ? 'Carry on' : 'Start'}</button>}
      </> : <>
        <p className="daily-lead">{studies.length ? 'Your repertoire has no line long enough to practise yet.' : 'Import your opening study to get five positions from it each day.'}</p>
        <button type="button" className="primary-button daily-wide" onClick={onOpenLibrary}>Open Library</button>
      </>}
      <section className="daily-more">
        {(missed.puzzles.length > 0 || missed.doneToday > 0) && <button type="button" className="secondary-button practice-open" disabled={!missed.puzzles.length} onClick={() => setScreen({ name: 'missed', puzzles: missed.puzzles.slice(0, missedLeft || MISSED_COUNT) })}>
          <span>Puzzles you missed</span>
          <small>{missedLeft && missed.puzzles.length ? `${Math.min(missedLeft, missed.puzzles.length)} today` : `Done for today${missed.puzzles.length ? ', tap for more' : ''}`}</small>
        </button>}
        {library.chapterCount > 0 && <button type="button" className="secondary-button practice-open" onClick={() => setScreen({ name: 'practice' })}>
          <span>Practise your moves</span>
          <small>{movesToday >= PRACTICE_COUNT ? 'Done for today' : movesToday ? `${movesToday} of ${PRACTICE_COUNT} today` : `${PRACTICE_COUNT} a day, from White or Black`}</small>
        </button>}
        {library.chapterCount > 0 && <button type="button" className="secondary-button" onClick={() => { setCheckError(''); setScreen({ name: 'check' }); }}>Check a game against my notes</button>}
        <div>
          <button type="button" className="secondary-button" onClick={onOpenPuzzles}>Solve puzzles</button>
          <button type="button" className="secondary-button" onClick={onOpenSpar}>Spar a position</button>
        </div>
      </section>
      {studies.length > 1 && <details className="daily-sources">
        <summary>Repertoire: {repertoire?.title}</summary>
        {studyChoices}
        <p className="daily-note">Everything on this tab comes from this study. Changing it gives you a new five.</p>
      </details>}
    </main>
  );
}
