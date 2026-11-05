import { useMemo, useRef, useState } from 'react';
import type { StoredGame } from '../db';

interface GamesViewProps {
  games: StoredGame[];
  onImport: (text: string) => Promise<number>;
  onOpen: (game: StoredGame) => void;
  onDelete: (id: number) => void;
  onSettings: () => void;
  onFreeBoard: () => void;
  onBack?: () => void;
}

export default function GamesView({ games, onImport, onOpen, onDelete, onSettings, onFreeBoard, onBack }: GamesViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [pgnText, setPgnText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const filteredGames = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    if (!search) return games;
    return games.filter((game) => `${game.white} ${game.black} ${game.event}`.toLocaleLowerCase().includes(search));
  }, [games, query]);

  async function importText(text: string) {
    setBusy(true);
    setError('');
    try {
      const count = await onImport(text);
      if (!count) setError('No games found in that PGN.');
      else setPgnText('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import PGN.');
    } finally {
      setBusy(false);
    }
  }

  async function handleFile(file?: File) {
    if (!file) return;
    await importText(await file.text());
    if (fileRef.current) fileRef.current.value = '';
  }

  return (
    <main className="screen games-screen">
      <header className="screen-heading">
        <div>
          {onBack && <button className="back-link analysis-games-back" onClick={onBack}>‹ Analysis</button>}
          <p className="eyebrow">YOUR STUDY LIBRARY</p>
          <h1>Games</h1>
          <p className="heading-note">{games.length} {games.length === 1 ? 'game' : 'games'} saved on this device</p>
        </div>
        <div className="games-header-actions">
          <button className="quiet-button" onClick={onFreeBoard}>Free board</button>
          <button className="quiet-button settings-button" onClick={onSettings} aria-label="Open settings">Settings</button>
        </div>
      </header>

      <section className="import-section" aria-label="Import games">
        <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0])} />
        <button className="primary-button import-file" onClick={() => fileRef.current?.click()} disabled={busy}>
          <span className="button-plus">+</span> Import PGN file
        </button>
        <details className="paste-panel">
          <summary>Paste PGN instead</summary>
          <textarea
            value={pgnText}
            onChange={(event) => setPgnText(event.target.value)}
            placeholder={'[Event "Casual game"]\n[White "Player one"]\n[Black "Player two"]\n\n1. e4 e5 ...'}
            rows={5}
            aria-label="Paste PGN text"
          />
          <button className="secondary-button" onClick={() => void importText(pgnText)} disabled={busy || !pgnText.trim()}>
            {busy ? 'Importing…' : 'Add games'}
          </button>
        </details>
        {error && <p className="error-message" role="alert">{error}</p>}
      </section>

      <div className="list-toolbar">
        <h2>Recent games</h2>
        <label className="search-box">
          <span className="search-mark" aria-hidden="true">⌕</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Player or event" aria-label="Search games" />
        </label>
      </div>

      {filteredGames.length ? (
        <ul className="game-list">
          {filteredGames.map((game) => (
            <li className="game-row" key={game.id}>
              <button className="game-open" onClick={() => onOpen(game)}>
                <span className="game-result">{game.result === '1-0' ? '1' : game.result === '0-1' ? '0' : '½'}</span>
                <span className="game-copy">
                  <span className="game-players">{game.white} <span>vs</span> {game.black}</span>
                  <span className="game-meta">{game.event}<span className="meta-separator">·</span>{game.date || 'Date unknown'}</span>
                </span>
                <span className="open-chevron" aria-hidden="true">›</span>
              </button>
              <button className="delete-button" onClick={() => game.id !== undefined && onDelete(game.id)} aria-label={`Delete ${game.white} versus ${game.black}`}>×</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-guidance">{query ? 'Try another player or event.' : 'Import a PGN to begin your study library.'}</p>
      )}
    </main>
  );
}