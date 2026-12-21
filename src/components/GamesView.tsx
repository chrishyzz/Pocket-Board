import { useMemo, useRef, useState } from 'react';
import type { StoredGame } from '../db';
import HoldButton from './HoldButton';
import { ActionSheet, PasteSheet } from './Sheet';

interface GamesViewProps {
  games: StoredGame[];
  onImport: (text: string) => Promise<number>;
  onOpen: (game: StoredGame) => void;
  onDelete: (id: number) => void;
  onBack: () => void;
}

/** Games kept on their own, outside any study. */
export default function GamesView({ games, onImport, onOpen, onDelete, onBack }: GamesViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState<'add' | 'paste' | null>(null);
  const [heldGame, setHeldGame] = useState<StoredGame | null>(null);
  const filteredGames = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    if (!search) return games;
    return games.filter((game) => `${game.white} ${game.black} ${game.event}`.toLocaleLowerCase().includes(search));
  }, [games, query]);

  async function importText(text: string) {
    try {
      if (!await onImport(text)) return 'No games found in that PGN.';
    } catch (reason) {
      return reason instanceof Error ? reason.message : 'Could not import PGN.';
    }
  }

  async function handleFile(file?: File) {
    if (!file) return;
    setError(await importText(await file.text()) || '');
    if (fileRef.current) fileRef.current.value = '';
  }

  return (
    <main className="screen stack">
      <button type="button" className="back-link" onClick={onBack}>‹ Library</button>
      <h1>Single games</h1>
      <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0])} />
      {games.length > 0 && <label className="search-box">
        <span className="search-mark" aria-hidden="true">⌕</span>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Player or event" aria-label="Search games" />
      </label>}
      {error && <p className="error-message" role="alert">{error}</p>}
      {filteredGames.length ? <>
        <ul className="row-list">
          {filteredGames.map((game) => <li key={game.id}>
            <HoldButton className="row-button" onClick={() => onOpen(game)} onHold={() => setHeldGame(game)}>
              <span className="row-copy"><strong>{game.white} vs {game.black}</strong><small>{[game.result, game.event, game.date].filter(Boolean).join(', ')}</small></span>
              <span className="row-chevron" aria-hidden="true">›</span>
            </HoldButton>
          </li>)}
        </ul>
        <p className="note">Hold a game to delete it.</p>
      </> : <p className="lead">{query ? 'No games match.' : 'Games you add here stay out of your studies.'}</p>}
      <button type="button" className="primary-button wide" onClick={() => setSheet('add')}>Add games</button>
      {sheet === 'add' && <ActionSheet title="Add games" onClose={() => setSheet(null)} actions={[
        { label: 'Choose a PGN file', onSelect: () => fileRef.current?.click() },
        { label: 'Paste a PGN', onSelect: () => setSheet('paste') },
      ]} />}
      {sheet === 'paste' && <PasteSheet title="Paste a PGN" submitLabel="Add games" onSubmit={importText} onClose={() => setSheet(null)} />}
      {heldGame && <ActionSheet title={`${heldGame.white} vs ${heldGame.black}`} onClose={() => setHeldGame(null)} actions={[
        { label: 'Delete', danger: true, onSelect: () => heldGame.id !== undefined && onDelete(heldGame.id) },
      ]} />}
    </main>
  );
}
