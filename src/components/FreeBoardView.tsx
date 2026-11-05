import { Chess } from 'chessops/chess';
import { EMPTY_FEN, INITIAL_FEN, makeBoardFen, makeFen, parseBoardFen, parseFen } from 'chessops/fen';
import { parseSquare } from 'chessops/util';
import type { Color, Role } from 'chessops/types';
import { useState } from 'react';
import type { StoredGame } from '../db';
import ChessBoard from './ChessBoard';

const roles: Role[] = ['queen', 'rook', 'bishop', 'knight', 'pawn', 'king'];
const castlingOptions = [
  { value: 'K', label: 'White O-O' },
  { value: 'Q', label: 'White O-O-O' },
  { value: 'k', label: 'Black O-O' },
  { value: 'q', label: 'Black O-O-O' },
];
const glyphs: Record<Color, Record<Role, string>> = {
  white: { king: '♔', queen: '♕', rook: '♖', bishop: '♗', knight: '♘', pawn: '♙' },
  black: { king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟' },
};

interface FreeBoardViewProps {
  onCancel: () => void;
  onAnalyze: (game: StoredGame) => void;
  initialFen?: string;
}

export default function FreeBoardView({ onCancel, onAnalyze, initialFen = INITIAL_FEN }: FreeBoardViewProps) {
  const [initialPosition] = useState(() => {
    const setup = parseFen(initialFen).unwrap();
    const normalized = makeFen(setup);
    const fields = normalized.split(' ');
    return { fen: normalized, turn: setup.turn, castling: fields[2] === '-' ? '' : fields[2] };
  });
  const [fen, setFen] = useState(initialPosition.fen);
  const [fenDraft, setFenDraft] = useState(initialPosition.fen);
  const [color, setColor] = useState<Color>('white');
  const [selectedPiece, setSelectedPiece] = useState<Role | 'remove'>('queen');
  const [sideToMove, setSideToMove] = useState<Color>(initialPosition.turn);
  const [castling, setCastling] = useState(initialPosition.castling);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');

  function applyFen(nextFen: string, fromPaste = false) {
    try {
      const setup = parseFen(nextFen).unwrap();
      const normalized = makeFen(setup);
      const fields = normalized.split(' ');
      setFen(normalized);
      setFenDraft(normalized);
      setSideToMove(setup.turn);
      setCastling(fields[2] === '-' ? '' : fields[2]);
      setError('');
      if (fromPaste) setCopyStatus('FEN applied');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Invalid FEN.');
      setCopyStatus('');
    }
  }

  function handleSquareClick(key: string) {
    try {
      const boardFen = fen.trim().split(/\s+/)[0];
      const board = parseBoardFen(boardFen).unwrap();
      const square = parseSquare(key);
      if (square === undefined) return;
      if (selectedPiece === 'remove') board.take(square);
      else board.set(square, { role: selectedPiece, color });
      const nextFen = `${makeBoardFen(board)} ${sideToMove} ${castling || '-'} - 0 1`;
      setFen(nextFen);
      setFenDraft(nextFen);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not edit this square.');
    }
  }

  function setPositionTurn(turn: Color) {
    setSideToMove(turn);
    const fields = fen.split(' ');
    fields[1] = turn;
    fields[3] = '-';
    const nextFen = fields.join(' ');
    setFen(nextFen);
    setFenDraft(nextFen);
  }

  function toggleCastling(right: string) {
    const next = castling.includes(right) ? castling.replace(right, '') : `${castling}${right}`;
    const ordered = ['K', 'Q', 'k', 'q'].filter((value) => next.includes(value)).join('');
    setCastling(ordered);
    const fields = fen.split(' ');
    fields[2] = ordered || '-';
    const nextFen = fields.join(' ');
    setFen(nextFen);
    setFenDraft(nextFen);
  }

  async function copyFen() {
    try {
      await navigator.clipboard.writeText(fen);
      setCopyStatus('FEN copied');
      setError('');
    } catch {
      setError('Clipboard access is unavailable.');
      setCopyStatus('');
    }
  }

  function analyzePosition() {
    try {
      const setup = parseFen(fen).unwrap();
      Chess.fromSetup(setup).unwrap();
      const headers = {
        Event: 'Free board',
        White: 'White',
        Black: 'Black',
        Result: '*',
        SetUp: '1',
        FEN: fen,
      };
      const pgn = `${Object.entries(headers).map(([name, value]) => `[${name} "${value}"]`).join('\n')}\n\n*`;
      onAnalyze({
        pgn,
        headers,
        white: headers.White,
        black: headers.Black,
        result: headers.Result,
        event: headers.Event,
        date: '',
        importedAt: Date.now(),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Set a valid chess position to analyse.');
    }
  }

  function reset(nextFen: string) {
    applyFen(nextFen);
    setCopyStatus('');
  }

  return (
    <main className="screen free-board-screen">
      <div className="analysis-board-toolbar">
        <button className="back-link" onClick={onCancel}>‹ Analysis</button>
        <button className="primary-button free-board-analyse" onClick={analyzePosition}>Analyse <span>›</span></button>
      </div>
      <header className="analysis-game-heading"><p className="eyebrow">ANALYSIS</p><h1>Free board</h1></header>
      <ChessBoard fen={fen} turnColor={sideToMove} orientation="white" movable={false} onSquareClick={handleSquareClick} />
      <section className="free-board-editor">
        <div className="editor-row">
          <span className="editor-label">Pieces</span>
          <div className="editor-color-tabs" role="group" aria-label="Piece color">
            {(['white', 'black'] as const).map((value) => <button key={value} className={color === value ? 'active' : ''} onClick={() => setColor(value)}>{value}</button>)}
          </div>
        </div>
        <div className="piece-palette" role="group" aria-label="Piece palette">
          {roles.map((role) => <button key={role} className={selectedPiece === role ? 'selected' : ''} aria-label={`${color} ${role}`} aria-pressed={selectedPiece === role} onClick={() => setSelectedPiece(role)}>{glyphs[color][role]}</button>)}
          <button className={`remove-piece${selectedPiece === 'remove' ? ' selected' : ''}`} aria-pressed={selectedPiece === 'remove'} onClick={() => setSelectedPiece('remove')}>Remove</button>
        </div>
        <div className="editor-row">
          <span className="editor-label">Side to move</span>
          <div className="editor-color-tabs" role="group" aria-label="Side to move">
            {(['white', 'black'] as const).map((value) => <button key={value} className={sideToMove === value ? 'active' : ''} onClick={() => setPositionTurn(value)}>{value}</button>)}
          </div>
        </div>
        <fieldset className="castling-rights">
          <legend>Castling rights</legend>
          <div>{castlingOptions.map((option) => <label key={option.value}><input type="checkbox" checked={castling.includes(option.value)} onChange={() => toggleCastling(option.value)} /><span>{option.label}</span></label>)}</div>
        </fieldset>
        <label className="free-fen-field"><span>FEN</span><textarea rows={3} value={fenDraft} onChange={(event) => setFenDraft(event.target.value)} spellCheck={false} aria-label="FEN position" /></label>
        <div className="fen-actions">
          <button className="secondary-button" onClick={() => applyFen(fenDraft, true)}>Apply FEN</button>
          <button className="secondary-button" onClick={() => void copyFen()}>Copy FEN</button>
        </div>
        {copyStatus && <p className="success-message" role="status">{copyStatus}</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
        <div className="position-reset-actions">
          <button className="quiet-button" onClick={() => reset(EMPTY_FEN)}>Clear</button>
          <button className="quiet-button" onClick={() => reset(INITIAL_FEN)}>Start position</button>
        </div>
      </section>
    </main>
  );
}