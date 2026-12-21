import type { DrawShape } from 'chessground/draw';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color } from 'chessops/types';
import { makeUci } from 'chessops/util';
import { useEffect, useMemo, useState } from 'react';
import { db, type MoveCard, type PracticeState, type StudyRecord } from '../db';
import { legalDestinations, moveFromBoard, squaresOf } from '../lib/boardMoves';
import { numberedMove, plyOf } from '../lib/daily';
import {
  isLearnt,
  loadPractice,
  practiceChapters,
  PRACTICE_COUNT,
  recordAnswer,
  startPractice,
  type PracticeAnswer,
  type PracticeChapter,
  type PracticePosition,
} from '../lib/practice';
import ChessBoard from './ChessBoard';

const NEXT_DELAY = 900;

interface PracticeViewProps {
  studies: StudyRecord[];
  onBack: () => void;
  onSpar: (fen: string, title: string, color: Color) => void;
}

interface Attempt {
  /** What was played, or undefined after "Show me". */
  san?: string;
  answer?: PracticeAnswer;
}

function lineText({ fen, line }: PracticePosition) {
  const firstPly = plyOf(fen) - line.length;
  return line.map((san, index) => {
    const ply = firstPly + index;
    return ply % 2 === 0 ? `${ply / 2 + 1} ${san}` : index ? san : `${(ply + 1) / 2}… ${san}`;
  }).join(' ');
}

interface PracticeMoveProps {
  position: PracticePosition;
  color: Color;
  isLast: boolean;
  onAnswer: (uci: string | null) => Promise<void>;
  onNext: () => void;
  onSpar: () => void;
}

function PracticeMove({ position, color, isLast, onAnswer, onNext, onSpar }: PracticeMoveProps) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  /** The right move, played on the board after a miss. */
  const [corrected, setCorrected] = useState<PracticeAnswer | undefined>();
  const [tries, setTries] = useState(0);
  const [saved, setSaved] = useState(false);
  const chess = useMemo(() => Chess.fromSetup(parseFen(position.fen).unwrap()).unwrap(), [position.fen]);
  const destinations = useMemo(() => legalDestinations(chess), [chess]);
  const answer = attempt?.answer;
  const played = answer || corrected;
  const main = position.answers[0];
  const lastMove = useMemo(
    () => played ? squaresOf(position.fen, played.uci) : squaresOf(position.previousFen, position.previousUci),
    [played, position],
  );
  const shapes = useMemo<DrawShape[]>(() => {
    if (!attempt || played) return [];
    return position.answers.flatMap(({ uci }) => {
      const squares = squaresOf(position.fen, uci);
      return squares ? [{ orig: squares[0], dest: squares[1], brush: 'green' }] : [];
    });
  }, [attempt, played, position]);

  const comments = [...new Set([position.comment, (played || main).comment].filter(Boolean))];
  const others = position.answers.filter((other) => other !== (played || main));
  const nothingToRead = !!played && !comments.length && !others.length;

  useEffect(() => {
    if (!saved || !nothingToRead) return;
    const timer = window.setTimeout(onNext, NEXT_DELAY);
    return () => window.clearTimeout(timer);
    // Only the first render after saving starts the timer.
  }, [saved, nothingToRead]);

  async function answerWith(uci: string | null, san?: string) {
    if (attempt) return;
    setAttempt({ san, answer: position.answers.find((item) => item.uci === uci) });
    await onAnswer(uci);
    setSaved(true);
  }

  function play(from: string, to: string) {
    const move = moveFromBoard(chess, from, to);
    if (!move) return;
    // Counted so the board puts the piece back after another wrong move.
    setTries((count) => count + 1);
    if (attempt) setCorrected(position.answers.find((item) => item.uci === makeUci(move)));
    else void answerWith(makeUci(move), makeSan(chess, move));
  }

  return (
    <div className="daily-exercise">
      <header className="daily-exercise-heading">
        <h1>What do you play?</h1>
        <p>{lineText(position) || 'The first move'}</p>
      </header>
      <ChessBoard
        fen={played?.fen || position.fen}
        turnColor={played ? (color === 'white' ? 'black' : 'white') : color}
        orientation={color}
        lastMove={lastMove}
        destinations={destinations}
        bestMoves={shapes}
        movable={!played}
        autoCastle
        positionKey={tries}
        onMove={play}
      />
      {!attempt ? <button type="button" className="secondary-button daily-wide" onClick={() => void answerWith(null)}>Show me</button> : <>
        <div role="status">
          <p className={`practice-result${played ? ' right' : ''}`}>{answer ? `Yes, ${numberedMove(position.fen, answer.san)}` : corrected ? `That’s it, ${numberedMove(position.fen, corrected.san)}` : `Your notes play ${numberedMove(position.fen, main.san)}`}</p>
          {!answer && <p className="daily-note">{attempt.san ? `You played ${attempt.san}. ` : ''}{corrected ? 'This one comes back at the end.' : 'Play the right move on the board.'}</p>}
          {others.length > 0 && <p className="daily-note">Your notes also have {others.map(({ san }) => san).join(', ')} here.</p>}
        </div>
        {comments.map((comment) => <blockquote className="daily-quote" key={comment}>{comment}</blockquote>)}
        <div className="daily-actions">
          <button type="button" className="secondary-button" onClick={onSpar}>Spar this</button>
          <button type="button" className="primary-button" onClick={onNext} disabled={!saved}>{isLast ? 'Finish' : 'Next'}</button>
        </div>
      </>}
    </div>
  );
}

export default function PracticeView({ studies, onBack, onSpar }: PracticeViewProps) {
  const chapters = useMemo(() => practiceChapters(studies), [studies]);
  const [state, setState] = useState<PracticeState | null>(null);
  const [cards, setCards] = useState<Map<string, MoveCard>>(new Map());
  // The position on screen stays put while its answer is saved. The count makes a repeat of the same one start afresh.
  const [current, setCurrent] = useState<{ key: string; turn: number } | null>(null);
  const [finished, setFinished] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void Promise.all([loadPractice(), db.moveCards.toArray()])
      .then(([saved, savedCards]) => {
        setState(saved);
        setCards(new Map(savedCards.map((card) => [card.positionKey, card])));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Your practice could not be opened.'));
  }, [current === null]);

  useEffect(() => { window.scrollTo(0, 0); }, [current, finished]);

  const session = state?.session;
  const active = chapters.find((chapter) => chapter.key === session?.chapterKey);
  // A newer copy of the study may no longer hold every position.
  const queue = session?.queue.filter((key) => active?.positions.has(key)) || [];

  function showNext(from: string[]) {
    setNotice('');
    if (from.length) setCurrent((previous) => ({ key: from[0], turn: (previous?.turn || 0) + 1 }));
    else {
      setCurrent(null);
      setFinished(true);
    }
  }

  async function start(chapter: PracticeChapter) {
    // Usually too quick to see, but saving waits while a new install is still storing its puzzles.
    setNotice('Getting your moves ready…');
    try {
      // Reloaded in case the app was left open overnight.
      const next = await startPractice(await loadPractice(), chapter);
      setState(next);
      setFinished(false);
      if (next.session) showNext(next.session.queue);
      else setNotice(`Nothing in ${chapter.title} is due today. Your moves will come back when it’s time.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your practice could not be started.');
    }
  }

  async function answer(position: PracticePosition, uci: string | null) {
    if (!state) return;
    try {
      setState(await recordAnswer(state, position, uci));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your answer could not be saved.');
    }
  }

  const back = <button type="button" className="back-link" onClick={onBack}>‹ Today</button>;
  if (error) return <main className="screen daily-screen">{back}<h1>Your moves</h1><p className="error-message" role="alert">{error}</p></main>;
  if (!state) return <main className="screen daily-screen">{back}<h1>Your moves</h1><p className="muted-copy">Opening your moves…</p></main>;

  const position = current && active?.positions.get(current.key);
  if (position && session && active) {
    const left = queue.length;
    const filled = Math.max(0, session.total - left);
    return (
      <main className="screen daily-screen">
        <div className="daily-progress">
          <button type="button" className="back-link" onClick={() => setCurrent(null)}>Stop here</button>
          <span>{active.title} · {left} to go</span>
        </div>
        <div className="daily-progress-bar" aria-hidden="true">{Array.from({ length: session.total }, (_, index) => <i key={index} className={index < filled ? 'filled' : ''} />)}</div>
        <PracticeMove
          key={current.turn}
          position={position}
          color={active.color}
          isLast={!left}
          onAnswer={(uci) => answer(position, uci)}
          onNext={() => showNext(queue)}
          onSpar={() => onSpar(position.fen, `${active.title} · ${position.line.at(-1) || 'Start'}`, active.color)}
        />
      </main>
    );
  }

  if (finished && session && active) {
    const missed = session.missed.flatMap((key) => active.positions.get(key) || []);
    return (
      <main className="screen daily-screen">
        <h1>{state.doneToday >= PRACTICE_COUNT ? 'Done for today' : 'That’s all for now'}</h1>
        <p className="daily-lead">{missed.length ? `You knew ${session.total - missed.length} of ${session.total}. ${missed.length === 1 ? 'This one comes' : 'These come'} back soon:` : `You knew all ${session.total}. They’ll come back less often now.`}</p>
        {missed.length > 0 && <ul className="daily-takeaways">
          {missed.map((item) => <li key={item.key}>
            <span>{lineText(item) || 'The first move'}</span>
            <p>{numberedMove(item.fen, item.answers[0].san)}</p>
          </li>)}
        </ul>}
        <button type="button" className="primary-button daily-wide" onClick={onBack}>Finish</button>
        <button type="button" className="quiet-button daily-spar-link" onClick={() => setFinished(false)}>Practise more</button>
      </main>
    );
  }

  const main = chapters.filter((chapter) => chapter.isMain);
  const offered = main.length ? main : chapters;
  const rest = main.length ? chapters.filter((chapter) => !chapter.isMain) : [];
  const severalStudies = new Set(chapters.map((chapter) => chapter.studyTitle)).size > 1;
  const chapterRow = (chapter: PracticeChapter) => {
    const learnt = [...chapter.positions.values()].filter((item) => isLearnt(cards.get(item.key), item)).length;
    return <li key={chapter.key}>
      <button type="button" onClick={() => void start(chapter)}>
        <span className="daily-list-copy"><strong>{chapter.title}</strong><small>{severalStudies && `${chapter.studyTitle} · `}{learnt} of {chapter.positions.size} moves practised</small></span>
        <span className="open-chevron" aria-hidden="true">›</span>
      </button>
    </li>;
  };

  return (
    <main className="screen daily-screen">
      {back}
      <h1>Your moves</h1>
      <p className="daily-lead">{state.doneToday >= PRACTICE_COUNT ? 'You’ve done today’s ten. You can stop here, or choose a chapter for ten more.' : `${state.doneToday ? `${state.doneToday} of ${PRACTICE_COUNT} done today` : `${PRACTICE_COUNT} moves a day`}. Choose a chapter.`}</p>
      {queue.length > 0 && active && <button type="button" className="primary-button daily-wide" onClick={() => { setFinished(false); showNext(queue); }}>Carry on with {active.title} · {queue.length} to go</button>}
      {notice && <p className="success-message" role="status">{notice}</p>}
      {chapters.length ? <ul className="practice-chapters">{offered.map(chapterRow)}</ul> : <p className="muted-copy">None of your studies has moves to practise yet.</p>}
      {rest.length > 0 && <details className="daily-sources">
        <summary>Other chapters</summary>
        <ul className="practice-chapters">{rest.map(chapterRow)}</ul>
      </details>}
      <p className="daily-note">Moves you know come back less often. If you miss a few days, it’s still {PRACTICE_COUNT}.</p>
    </main>
  );
}
