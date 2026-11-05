import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import type { Color, Move, NormalMove } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import type { Key } from 'chessground/types';
import { useMemo, useState } from 'react';
import type { StoredGame } from '../db';
import { parsePgn, startingPosition, type PgnNodeData } from 'chessops/pgn';
import ChessBoard from './ChessBoard';

interface Ply {
  san: string;
  color: Color;
  move: Move;
  comments: string[];
}

interface PositionSnapshot {
  fen: string;
  turn: Color;
  legalDests: Map<number, number[]>;
}

interface GameViewerProps {
  game: StoredGame;
  onBack: () => void;
  score: { correct: number; total: number };
  onScore: (correct: boolean) => void;
}

function readGame(game: StoredGame) {
  const parsed = parsePgn(game.pgn)[0];
  if (!parsed) throw new Error('This game could not be read as PGN.');
  const position = startingPosition(parsed.headers).unwrap();
  const plies: Ply[] = [];
  const positions: PositionSnapshot[] = [];

  const snapshot = () => ({
    fen: makeFen(position.toSetup()),
    turn: position.turn,
    legalDests: new Map([...position.allDests()].map(([from, to]) => [from, [...to]])),
  });
  positions.push(snapshot());

  for (const node of parsed.moves.mainlineNodes()) {
    const data = node.data as PgnNodeData;
    const move = parseSan(position, data.san);
    if (!move) break;
    const color = position.turn;
    position.play(move);
    plies.push({
      san: data.san,
      color,
      move,
      comments: [...(data.startingComments || []), ...(data.comments || [])],
    });
    positions.push(snapshot());
  }

  return { plies, positions, gameComments: parsed.comments || [] };
}

function isNormalMove(move: Move): move is NormalMove {
  return 'from' in move;
}

export default function GameViewer({ game, onBack, score, onScore }: GameViewerProps) {
  const [plyIndex, setPlyIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [guessMode, setGuessMode] = useState(false);
  const [feedback, setFeedback] = useState<boolean | null>(null);
  const parsed = useMemo(() => {
    try {
      return { data: readGame(game), error: '' };
    } catch (reason) {
      return { data: null, error: reason instanceof Error ? reason.message : 'This game could not be read.' };
    }
  }, [game]);

  if (!parsed.data) {
    return (
      <main className="screen viewer-screen">
        <button className="back-link" onClick={onBack}>‹ Library</button>
        <div className="error-block"><h1>Unable to open game</h1><p>{parsed.error}</p></div>
      </main>
    );
  }

  const { plies, positions, gameComments } = parsed.data;
  const expected = plies[plyIndex];
  const showingResult = feedback !== null;
  const shownPosition = positions[Math.min(plyIndex + (showingResult ? 1 : 0), positions.length - 1)];
  const lastPly = plies[showingResult ? plyIndex : plyIndex - 1];
  const lastMove: [Key, Key] | undefined = lastPly && isNormalMove(lastPly.move)
    ? [makeSquare(lastPly.move.from), makeSquare(lastPly.move.to)]
    : undefined;

  function stepTo(index: number) {
    setPlyIndex(Math.max(0, Math.min(plies.length, index)));
    setFeedback(null);
  }

  function checkMove(from: string, to: string) {
    if (!expected || !isNormalMove(expected.move) || feedback !== null) return;
    const correct = from === makeSquare(expected.move.from) && to === makeSquare(expected.move.to);
    setFeedback(correct);
    onScore(correct);
  }

  function toggleGuessMode() {
    setGuessMode((value) => !value);
    setFeedback(null);
  }

  return (
    <main className="screen viewer-screen">
      <button className="back-link" onClick={onBack}>‹ Library</button>
      <header className="viewer-heading">
        <div>
          <p className="eyebrow">GAME STUDY</p>
          <h1>{game.event}</h1>
          <p className="viewer-date">{game.date || 'Date unknown'} <span>·</span> {game.result}</p>
        </div>
      </header>

      <div className="player-strip">
        <span className="player-piece white-piece" aria-hidden="true" />
        <span>{game.white}</span>
        <span className="player-result">{game.result === '1-0' ? '1' : game.result === '0-1' ? '0' : '½'}</span>
      </div>
      <ChessBoard
        fen={shownPosition.fen}
        turnColor={shownPosition.turn}
        orientation={flipped ? 'black' : 'white'}
        lastMove={lastMove}
        destinations={shownPosition.legalDests}
        movable={guessMode && !!expected && !showingResult && isNormalMove(expected.move)}
        onMove={checkMove}
      />
      <div className="player-strip player-bottom">
        <span className="player-piece black-piece" aria-hidden="true" />
        <span>{game.black}</span>
        <span className="player-result">{game.result === '0-1' ? '1' : game.result === '1-0' ? '0' : '½'}</span>
      </div>

      <div className="board-tools">
        <div className="step-controls" aria-label="Move controls">
          <button onClick={() => stepTo(0)} disabled={plyIndex === 0} aria-label="First move">|‹</button>
          <button onClick={() => stepTo(plyIndex - 1)} disabled={plyIndex === 0} aria-label="Previous move">‹</button>
          <span className="move-counter">{plyIndex} <span>/</span> {plies.length}</span>
          <button onClick={() => stepTo(plyIndex + 1)} disabled={plyIndex >= plies.length} aria-label="Next move">›</button>
          <button onClick={() => stepTo(plies.length)} disabled={plyIndex >= plies.length} aria-label="Last move">›|</button>
        </div>
        <button className="flip-button" onClick={() => setFlipped((value) => !value)}>Flip board</button>
      </div>

      <section className="guess-section">
        <div className="guess-topline">
          <div>
            <p className="eyebrow">PRACTICE</p>
            <h2>Guess the move</h2>
          </div>
          <button className={`switch${guessMode ? ' on' : ''}`} role="switch" aria-checked={guessMode} onClick={toggleGuessMode} aria-label="Toggle guess the move">
            <span />
          </button>
        </div>
        {guessMode && (
          <div className="guess-body">
            {feedback === null ? (
              <p>{expected ? `${expected.color === 'white' ? 'White' : 'Black'} to move. Play the next move.` : 'End of game.'}</p>
            ) : (
              <div className={`guess-feedback ${feedback ? 'correct' : 'incorrect'}`} role="status">
                <p>{feedback ? 'Correct move' : 'Not quite'} <strong>{expected?.san}</strong></p>
                <button className="secondary-button" onClick={() => stepTo(plyIndex + 1)}>Continue</button>
              </div>
            )}
            <span className="score-line">Score <strong>{score.correct}</strong><span>/</span>{score.total}</span>
          </div>
        )}
      </section>

      <section className="moves-section">
        <div className="section-title-line"><h2>Moves</h2><span>{plies.length} plies</span></div>
        {plies.length ? (
          <ol className="move-list">
            {Array.from({ length: Math.ceil(plies.length / 2) }, (_, row) => {
              const whiteIndex = row * 2;
              const blackIndex = whiteIndex + 1;
              return (
                <li className="move-row" key={row}>
                  <span className="move-number">{row + 1}.</span>
                  {[whiteIndex, blackIndex].map((index) => {
                    const move = plies[index];
                    if (!move) return <span className="move-cell empty-move" key={index}>—</span>;
                    const hidden = guessMode && index === plyIndex && feedback === null;
                    return (
                      <button className={`move-cell${plyIndex === index + 1 ? ' selected' : ''}`} key={index} onClick={() => stepTo(index + 1)}>
                        {hidden ? '···' : move.san}
                      </button>
                    );
                  })}
                  <span className="move-comment">{[...(plies[whiteIndex]?.comments || []), ...(plies[blackIndex]?.comments || [])].join(' ')}</span>
                </li>
              );
            })}
          </ol>
        ) : <p className="muted-copy">No readable moves in this game.</p>}
        {gameComments.length > 0 && <p className="game-comment">{gameComments.join(' ')}</p>}
      </section>

      <section className="header-details">
        <h2>Game details</h2>
        <dl>
          {(['Event', 'Site', 'Round', 'Date', 'WhiteElo', 'BlackElo'] as const).map((key) => game.headers[key] && (
            <div key={key}><dt>{key.replace('Elo', ' Elo')}</dt><dd>{game.headers[key]}</dd></div>
          ))}
        </dl>
      </section>
    </main>
  );
}