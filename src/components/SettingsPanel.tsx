import { useRef, useState } from 'react';
import { db, restoreGames, type PuzzleReviewCard, type PuzzleStudySettings, type StoredGame } from '../db';
import { validateStoredGame } from '../pgn';
import type { DefaultSchedulerCard, DefaultSchedulerRevlog } from 'ts-fsrs';

interface SettingsPanelProps {
  games: StoredGame[];
  onClose: () => void;
  onRestored: () => Promise<void>;
}

export default function SettingsPanel({ games, onClose, onRestored }: SettingsPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);

  async function exportBackup() {
    const [reviewCards, studySettings] = await Promise.all([db.reviewCards.toArray(), db.studySettings.toArray()]);
    const backup = { format: 'pocket-board', version: 2, exportedAt: new Date().toISOString(), games, reviewCards, studySettings };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pocket-board-backup.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage('Backup exported.');
    setError(false);
  }

  async function importBackup(file?: File) {
    if (!file) return;
    try {
      const backup: unknown = JSON.parse(await file.text());
      if (!backup || typeof backup !== 'object' || !('games' in backup) || !Array.isArray(backup.games) || !backup.games.every(validateStoredGame)) {
        throw new Error('That file is not a Pocket Board backup.');
      }
      const data = backup as Record<string, unknown>;
      const reviewCards = data.reviewCards === undefined
        ? undefined
        : Array.isArray(data.reviewCards) ? data.reviewCards.map(restoreReviewCard) : (() => { throw new Error('Review data has an unexpected format.'); })();
      const studySettings = data.studySettings === undefined
        ? undefined
        : Array.isArray(data.studySettings) ? data.studySettings.map(restoreStudySettings) : (() => { throw new Error('Study settings have an unexpected format.'); })();
      await restoreGames(backup.games, reviewCards, studySettings);
      await onRestored();
      setMessage(`Restored ${backup.games.length} ${backup.games.length === 1 ? 'game' : 'games'}.`);
      setError(false);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Could not read this backup.');
      setError(true);
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <main className="screen stack">
      <button type="button" className="back-link" onClick={onClose}>‹ Library</button>
      <h1>Back up</h1>
      <p className="lead">Saves your single games and puzzle reviews to a file, or brings them back from one. Studies aren’t included. Export those from the Library.</p>
      <button type="button" className="primary-button wide" onClick={() => void exportBackup()}>Save a backup</button>
      <input ref={inputRef} type="file" accept=".json,application/json" hidden onChange={(event) => void importBackup(event.target.files?.[0])} />
      <button type="button" className="secondary-button wide" onClick={() => inputRef.current?.click()}>Restore a backup</button>
      {message && <p className={error ? 'error-message' : 'success-message'} role="status">{message}</p>}
      <p className="note">Everything is kept on this device. Pocket Board has no account and sends nothing to a server.</p>
    </main>
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Backup contains an invalid record.');
  return value as Record<string, unknown>;
}

function restoreDate(value: unknown) {
  const date = value instanceof Date ? value : new Date(typeof value === 'string' || typeof value === 'number' ? value : NaN);
  if (Number.isNaN(date.getTime())) throw new Error('Backup contains an invalid date.');
  return date;
}

function restoreFsrsCard(value: unknown): DefaultSchedulerCard {
  const card = asRecord(value);
  return {
    ...card,
    dueAt: restoreDate(card.dueAt),
    lastReviewAt: card.lastReviewAt == null ? null : restoreDate(card.lastReviewAt),
  } as DefaultSchedulerCard;
}

function restoreFsrsRevlog(value: unknown): DefaultSchedulerRevlog {
  const revlog = asRecord(value);
  return {
    ...revlog,
    dueAt: restoreDate(revlog.dueAt),
    lastReviewAt: revlog.lastReviewAt == null ? null : restoreDate(revlog.lastReviewAt),
    reviewTime: restoreDate(revlog.reviewTime),
  } as DefaultSchedulerRevlog;
}

function restoreReviewCard(value: unknown): PuzzleReviewCard {
  const record = asRecord(value);
  if (typeof record.puzzleId !== 'string' || !Array.isArray(record.history)) throw new Error('Backup contains an invalid review card.');
  const history = record.history.map((item) => {
    const entry = asRecord(item);
    if (typeof entry.id !== 'string' || ![1, 2, 3, 4].includes(Number(entry.grade)) || typeof entry.timeMs !== 'number' || typeof entry.mistakes !== 'number' || typeof entry.wasNew !== 'boolean') {
      throw new Error('Backup contains an invalid review history entry.');
    }
    return {
      id: entry.id,
      reviewedAt: restoreDate(entry.reviewedAt),
      grade: Number(entry.grade) as PuzzleReviewCard['history'][number]['grade'],
      timeMs: entry.timeMs,
      mistakes: entry.mistakes,
      wasNew: entry.wasNew,
      previousCard: restoreFsrsCard(entry.previousCard),
      revlog: restoreFsrsRevlog(entry.revlog),
    };
  });
  return {
    puzzleId: record.puzzleId,
    card: restoreFsrsCard(record.card),
    dueAt: restoreDate(record.dueAt),
    history,
  };
}

function restoreStudySettings(value: unknown): PuzzleStudySettings {
  const settings = asRecord(value);
  if (settings.id !== 'puzzle-study'
    || typeof settings.dailyNewLimit !== 'number'
    || typeof settings.newCountDate !== 'string'
    || typeof settings.newCount !== 'number'
    || (settings.puzzleRatingMaximum !== undefined
      && (typeof settings.puzzleRatingMaximum !== 'number' || !Number.isFinite(settings.puzzleRatingMaximum) || settings.puzzleRatingMaximum < 0))
    || (settings.puzzleRating !== undefined && (typeof settings.puzzleRating !== 'number' || !Number.isFinite(settings.puzzleRating)))) {
    throw new Error('Backup contains invalid puzzle study settings.');
  }
  return settings as unknown as PuzzleStudySettings;
}