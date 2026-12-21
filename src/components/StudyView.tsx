import type { Color } from 'chessops/types';
import { INITIAL_FEN } from 'chessops/fen';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, toStoredGame, type PgnDatabase, type PgnDatabaseGame, type StoredGame, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { parseMoveTree } from '../lib/moveTree';
import { findEarlierCopy, linesOnlyInLibrary, withEarlierIds } from '../lib/studyImport';
import AnalysisBoardView from './AnalysisBoardView';
import HoldButton from './HoldButton';
import MiniBoard from './MiniBoard';
import { ActionSheet, MoreMenu, NameSheet, PasteSheet, type SheetAction } from './Sheet';

const LARGE_PGN_GAME_COUNT = 64;
const DATABASE_IMPORT_BATCH_SIZE = 200;
const DATABASE_PAGE_SIZE = 40;
/** How far into a chapter its small board looks, so chapters from the starting position don't all look the same. */
const PREVIEW_PLIES = 12;
const BLANK_HEADERS = { Event: 'Study', White: 'White', Black: 'Black', Result: '*' };

function makeChapter(game: StoredGame): StudyChapter {
  return {
    id: crypto.randomUUID(),
    title: game.headers.ChapterName || (game.event === 'Unlabelled game' ? `${game.white} vs ${game.black}` : game.event),
    pgn: game.pgn,
    headers: game.headers,
    white: game.white,
    black: game.black,
    result: game.result,
    event: game.event,
    date: game.date,
    importedAt: game.importedAt,
  };
}

function makeStudy(title: string, tags: string[], chapters: StudyChapter[], now = Date.now()): StudyRecord {
  return { title, tags, chapters, createdAt: now, updatedAt: now };
}

function blankChapter(title: string): StudyChapter {
  const pgn = `${Object.entries(BLANK_HEADERS).map(([name, value]) => `[${name} "${value}"]`).join('\n')}\n\n*`;
  return { ...makeChapter(toStoredGame(pgn, BLANK_HEADERS)), title };
}

function chapterTitle(chapter: StudyChapter) {
  return chapter.title || chapter.event || 'Chapter';
}

function chapterPreview(chapter: StudyChapter): { fen: string; orientation: Color } {
  const orientation = chapter.headers.Orientation === 'black' ? 'black' : 'white';
  try {
    const tree = parseMoveTree(chapter.pgn);
    let node = tree.root;
    if (!tree.headers.FEN) for (let ply = 0; ply < PREVIEW_PLIES && node.children[0]; ply += 1) node = node.children[0];
    return { fen: node.fen, orientation };
  } catch {
    return { fen: INITIAL_FEN, orientation };
  }
}

function countOf(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}

function fileSlug(value: string) {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'study';
}

function downloadPgn(pgn: string, filename: string) {
  const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function gameFromChapter(chapter: StudyChapter): StoredGame {
  return {
    pgn: chapter.pgn,
    headers: chapter.headers,
    white: chapter.white,
    black: chapter.black,
    result: chapter.result,
    event: chapter.event,
    date: chapter.date,
    importedAt: chapter.importedAt,
  };
}

function databaseGameFromStoredGame(game: StoredGame, databaseId: number): Omit<PgnDatabaseGame, 'id'> {
  return {
    databaseId,
    headers: game.headers,
    white: game.white,
    black: game.black,
    result: game.result,
    event: game.event,
    date: game.date,
    opening: game.headers.Opening || game.headers.OpeningTitle || '',
    eco: game.headers.ECO || '',
    importedAt: game.importedAt,
  };
}

function resultMark(result: string) {
  return result === '1-0' ? '1' : result === '0-1' ? '0' : '½';
}

/** An imported file that looks like a newer copy of a study already in the library. */
interface PendingImport {
  title: string;
  chapters: StudyChapter[];
  existing: StudyRecord;
  onlyInLibrary: string[];
}

export type LibraryTool = 'board' | 'setup' | 'games' | 'backup';

interface StudyViewProps {
  active: boolean;
  /** Changes when the person asks to return to the first screen. */
  homeSignal: number;
  /** Where to return to when Spar asked for a position from here. */
  backToSpar?: () => void;
  onSpar: (fen: string, title: string, color: Color) => void;
  onOpenTool: (tool: LibraryTool) => void;
}

export default function StudyView({ active, homeSignal, backToSpar, onSpar, onOpenTool }: StudyViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const databaseFileRef = useRef<HTMLInputElement>(null);
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [pgnDatabases, setPgnDatabases] = useState<PgnDatabase[]>([]);
  const [singleGames, setSingleGames] = useState(0);
  const [selectedStudyId, setSelectedStudyId] = useState<number | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'add' | 'paste' | 'chapters' | null>(null);
  const [held, setHeld] = useState<{ study: StudyRecord; chapter?: StudyChapter } | { database: PgnDatabase } | null>(null);
  const [renaming, setRenaming] = useState<{ study: StudyRecord; chapter?: StudyChapter } | null>(null);
  const [selectedDatabaseId, setSelectedDatabaseId] = useState<number | null>(null);
  const [databaseGames, setDatabaseGames] = useState<PgnDatabaseGame[]>([]);
  const [databaseLoading, setDatabaseLoading] = useState(false);
  const [databaseSearch, setDatabaseSearch] = useState('');
  const [databasePage, setDatabasePage] = useState(0);
  const [selectedGameIds, setSelectedGameIds] = useState<number[]>([]);
  const [targetStudyId, setTargetStudyId] = useState('');
  const [busy, setBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<{ completed: number; total: number } | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refreshStudies = useCallback(async () => {
    const [savedStudies, savedDatabases, gameCount] = await Promise.all([
      db.studies.orderBy('updatedAt').reverse().toArray(),
      db.pgnDatabases.orderBy('importedAt').reverse().toArray(),
      db.games.count(),
    ]);
    setStudies(savedStudies);
    setPgnDatabases(savedDatabases);
    setSingleGames(gameCount);
  }, []);

  // Also picks up a game that Spar has just saved to a study.
  useEffect(() => {
    if (!active) return;
    void refreshStudies()
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'The study library could not be opened.'))
      .finally(() => setLoading(false));
  }, [active, refreshStudies]);

  useEffect(() => {
    if (selectedDatabaseId === null) {
      setDatabaseGames([]);
      return;
    }
    let active = true;
    setDatabaseLoading(true);
    setDatabaseSearch('');
    setDatabasePage(0);
    setSelectedGameIds([]);
    void db.pgnDatabaseGames.where('databaseId').equals(selectedDatabaseId).toArray()
      .then((games) => { if (active) setDatabaseGames(games); })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not open this PGN database.'))
      .finally(() => { if (active) setDatabaseLoading(false); });
    return () => { active = false; };
  }, [selectedDatabaseId]);

  useEffect(() => {
    if (!homeSignal) return;
    goHome();
  }, [homeSignal]);

  useEffect(() => { window.scrollTo(0, 0); }, [selectedStudyId, activeChapterId, selectedDatabaseId, databasePage]);

  const selectedStudy = studies.find((study) => study.id === selectedStudyId);
  const previews = useMemo(() => selectedStudy?.chapters.map(chapterPreview) || [], [selectedStudy?.chapters]);
  const activeChapter = selectedStudy?.chapters.find((chapter) => chapter.id === activeChapterId);
  const selectedDatabase = pgnDatabases.find((database) => database.id === selectedDatabaseId);

  function goHome() {
    setSelectedStudyId(null);
    setActiveChapterId(null);
    setSelectedDatabaseId(null);
    setError('');
    setMessage('');
  }

  function showStudy(study: StudyRecord, chapterId: string | null = null) {
    setSelectedDatabaseId(null);
    setSelectedStudyId(study.id!);
    setActiveChapterId(chapterId);
    setError('');
    setMessage('');
  }

  /** Changes the saved copy of a study, so an edit never overwrites one made a moment earlier. */
  async function updateStudy(id: number, change: (study: StudyRecord) => Partial<StudyRecord>) {
    const updated = await db.transaction('rw', db.studies, async () => {
      const study = await db.studies.get(id);
      if (!study) throw new Error('This study no longer exists in the library.');
      const next = { ...study, ...change(study), updatedAt: Date.now() };
      await db.studies.put(next);
      return next;
    });
    setStudies((previous) => previous.map((study) => study.id === id ? updated : study));
    return updated;
  }

  async function attempt(action: () => Promise<unknown>, fallback: string) {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : fallback);
    }
  }

  async function createPgnDatabase(name: string, games: StoredGame[]) {
    const generatedId = await db.pgnDatabases.add({ name, importedAt: Date.now(), gameCount: 0 });
    if (generatedId === undefined) throw new Error('Could not create the PGN database.');
    const databaseId = generatedId;
    try {
      for (let offset = 0; offset < games.length; offset += DATABASE_IMPORT_BATCH_SIZE) {
        const batch = games.slice(offset, offset + DATABASE_IMPORT_BATCH_SIZE);
        const completed = Math.min(offset + batch.length, games.length);
        await db.transaction('rw', db.pgnDatabases, db.pgnDatabaseGames, db.pgnDatabaseGameContent, async () => {
          const ids = await db.pgnDatabaseGames.bulkAdd(
            batch.map((game) => databaseGameFromStoredGame(game, databaseId)),
            { allKeys: true },
          ) as number[];
          await db.pgnDatabaseGameContent.bulkAdd(batch.map((game, index) => ({ id: ids[index], pgn: game.pgn })));
          await db.pgnDatabases.update(databaseId, { gameCount: completed });
        });
        setImportProgress({ completed, total: games.length });
      }
    } catch (reason) {
      const imported = await db.pgnDatabaseGames.where('databaseId').equals(databaseId).toArray();
      await db.pgnDatabaseGameContent.bulkDelete(imported.flatMap((game) => game.id === undefined ? [] : [game.id]));
      await db.pgnDatabaseGames.where('databaseId').equals(databaseId).delete();
      await db.pgnDatabases.delete(databaseId);
      throw reason;
    }
    await refreshStudies();
    setSelectedDatabaseId(databaseId);
  }

  async function createStudy(title: string, tags: string[], chapters: StudyChapter[]) {
    const study = makeStudy(title, tags, chapters);
    const id = await db.studies.add(study);
    const saved = { ...study, id };
    setStudies((previous) => [saved, ...previous]);
    showStudy(saved, chapters.length === 1 ? chapters[0].id : null);
  }

  async function importPgn(text: string, fileName = '', forceDatabase = false) {
    setBusy(true);
    setPendingImport(null);
    setError('');
    setMessage('');
    setImportProgress(null);
    try {
      const games = splitPgnGames(text);
      if (!games.length) throw new Error('No PGN games found in that file.');
      if (forceDatabase || games.length >= LARGE_PGN_GAME_COUNT) {
        const suggestedName = fileName.replace(/\.(pgn|txt)$/i, '').trim();
        const databaseName = suggestedName || (games[0].event !== 'Unlabelled game' ? games[0].event : `${games[0].white} vs ${games[0].black}`);
        await createPgnDatabase(databaseName, games);
        return games.length;
      }
      games.forEach((game) => parseMoveTree(game.pgn));
      const defaultTitle = games[0].headers.StudyName || (games[0].event === 'Unlabelled game'
        ? `${games[0].white} vs ${games[0].black}`
        : games[0].event);
      const title = defaultTitle;
      const chapters = games.map(makeChapter);
      const existing = findEarlierCopy(await db.studies.toArray(), chapters);
      if (existing) {
        setPendingImport({ title, chapters, existing, onlyInLibrary: linesOnlyInLibrary(existing, chapters) });
        return games.length;
      }
      await createStudy(title, [], chapters);
      return games.length;
    } finally {
      setBusy(false);
      setImportProgress(null);
    }
  }

  async function replaceStudy({ existing, chapters: imported }: PendingImport) {
    setBusy(true);
    try {
      const chapters = withEarlierIds(existing, imported);
      const updatedAt = Date.now();
      const updated = await db.studies.update(existing.id!, { chapters, updatedAt });
      if (!updated) throw new Error('This study no longer exists in the library.');
      setStudies((previous) => [{ ...existing, chapters, updatedAt }, ...previous.filter((study) => study.id !== existing.id)]);
      setPendingImport(null);
      setMessage(`“${existing.title}” is up to date.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not replace the study.');
    } finally {
      setBusy(false);
    }
  }

  async function keepBoth({ title, chapters }: PendingImport) {
    try {
      await createStudy(title, [], chapters);
      setPendingImport(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import PGN.');
    }
  }

  async function handleFile(file?: File, forceDatabase = false) {
    if (!file) return;
    await attempt(async () => importPgn(await file.text(), file.name, forceDatabase), 'Could not import PGN.');
    if (fileRef.current) fileRef.current.value = '';
    if (databaseFileRef.current) databaseFileRef.current.value = '';
  }

  async function pasteGames(text: string) {
    try {
      await importPgn(text);
    } catch (reason) {
      return reason instanceof Error ? reason.message : 'Could not import PGN.';
    }
  }

  async function pasteChapters(text: string) {
    if (!selectedStudy?.id) return;
    try {
      const games = splitPgnGames(text);
      if (!games.length) return 'No games found in that PGN.';
      await updateStudy(selectedStudy.id, (study) => ({ chapters: [...study.chapters, ...games.map(makeChapter)] }));
    } catch (reason) {
      return reason instanceof Error ? reason.message : 'Could not add PGN chapters.';
    }
  }

  async function addSelectedDatabaseGames() {
    if (!selectedDatabase || !selectedGameIds.length) return;
    setBusy(true);
    setError('');
    try {
      const selectedGames = databaseGames.filter((game) => game.id !== undefined && selectedGameIds.includes(game.id));
      const ids = selectedGames.flatMap((game) => game.id === undefined ? [] : [game.id]);
      const contents = await db.pgnDatabaseGameContent.bulkGet(ids);
      if (contents.some((content) => !content)) throw new Error('Some selected PGNs are missing from this database.');
      const chapters = selectedGames.map((game, index) => makeChapter({
        pgn: contents[index]!.pgn,
        headers: game.headers,
        white: game.white,
        black: game.black,
        result: game.result,
        event: game.event,
        date: game.date,
        importedAt: game.importedAt,
      }));
      if (targetStudyId) {
        const study = studies.find((item) => item.id?.toString() === targetStudyId);
        if (!study?.id) throw new Error('The selected study is no longer available.');
        showStudy(await updateStudy(study.id, (saved) => ({ chapters: [...saved.chapters, ...chapters] })));
      } else {
        await createStudy(selectedDatabase.name, [], chapters);
      }
      setSelectedGameIds([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not add these games to the study.');
    } finally {
      setBusy(false);
    }
  }

  async function deletePgnDatabase(database: PgnDatabase) {
    if (database.id === undefined || !window.confirm(`Delete “${database.name}” and its ${database.gameCount} games?`)) return;
    try {
      const games = await db.pgnDatabaseGames.where('databaseId').equals(database.id).toArray();
      const ids = games.flatMap((game) => game.id === undefined ? [] : [game.id]);
      await db.transaction('rw', db.pgnDatabases, db.pgnDatabaseGames, db.pgnDatabaseGameContent, async () => {
        await db.pgnDatabaseGameContent.bulkDelete(ids);
        await db.pgnDatabaseGames.where('databaseId').equals(database.id!).delete();
        await db.pgnDatabases.delete(database.id!);
      });
      setPgnDatabases((previous) => previous.filter((item) => item.id !== database.id));
      if (selectedDatabaseId === database.id) setSelectedDatabaseId(null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete the PGN database.');
    }
  }

  async function addBlankChapter(study: StudyRecord) {
    const chapter = blankChapter(`Chapter ${study.chapters.length + 1}`);
    await updateStudy(study.id!, (saved) => ({ chapters: [...saved.chapters, chapter] }));
    setActiveChapterId(chapter.id);
  }

  async function persistChapter(study: StudyRecord, chapterId: string, game: StoredGame) {
    await updateStudy(study.id!, (saved) => ({
      chapters: saved.chapters.map((chapter) => chapter.id === chapterId ? { ...chapter, ...game, id: chapterId } : chapter),
    }));
  }

  async function rename(study: StudyRecord, title: string, chapterId?: string) {
    await updateStudy(study.id!, (saved) => chapterId
      ? { chapters: saved.chapters.map((chapter) => chapter.id === chapterId ? { ...chapter, title } : chapter) }
      : { title });
  }

  async function deleteStudy(study: StudyRecord) {
    if (!window.confirm(`Delete “${study.title}” and all its chapters?`)) return;
    await db.studies.delete(study.id!);
    setStudies((previous) => previous.filter((item) => item.id !== study.id));
    if (selectedStudyId === study.id) goHome();
  }

  function studyActions(study: StudyRecord): SheetAction[] {
    return [
      { label: 'Rename', onSelect: () => setRenaming({ study }) },
      { label: 'Export as PGN', onSelect: () => downloadPgn(study.chapters.map((chapter) => chapter.pgn.trim()).join('\n\n'), `${fileSlug(study.title)}.pgn`) },
      { label: 'Delete', danger: true, onSelect: () => void attempt(() => deleteStudy(study), 'Could not delete the study.') },
    ];
  }

  function chapterActions(study: StudyRecord, chapter: StudyChapter): SheetAction[] {
    return [
      { label: 'Rename', onSelect: () => setRenaming({ study, chapter }) },
      { label: 'Export as PGN', onSelect: () => downloadPgn(chapter.pgn, `${fileSlug(chapterTitle(chapter))}.pgn`) },
    ];
  }

  const sheets = <>
    {held && ('database' in held
      ? <ActionSheet title={held.database.name} actions={[{ label: 'Delete', danger: true, onSelect: () => void deletePgnDatabase(held.database) }]} onClose={() => setHeld(null)} />
      : <ActionSheet title={held.chapter ? chapterTitle(held.chapter) : held.study.title} actions={held.chapter ? chapterActions(held.study, held.chapter) : studyActions(held.study)} onClose={() => setHeld(null)} />)}
    {renaming && <NameSheet
      title={renaming.chapter ? 'Rename chapter' : 'Rename study'}
      value={renaming.chapter ? chapterTitle(renaming.chapter) : renaming.study.title}
      onSave={(title) => void attempt(() => rename(renaming.study, title, renaming.chapter?.id), 'Could not save the name.')}
      onClose={() => setRenaming(null)}
    />}
  </>;
  const errorMessage = error && <p className="error-message" role="alert">{error}</p>;

  if (loading) return <main className="screen stack"><h1>Library</h1><p className="lead">Opening your studies…</p></main>;

  if (selectedStudy && activeChapter) {
    return <>
      <AnalysisBoardView
        key={activeChapter.id}
        game={gameFromChapter(activeChapter)}
        title={chapterTitle(activeChapter)}
        backLabel="Chapters"
        onBack={() => { setActiveChapterId(null); setError(''); }}
        onSpar={(fen, color) => onSpar(fen, `${selectedStudy.title} · ${chapterTitle(activeChapter)}`, color)}
        onPersist={(game) => persistChapter(selectedStudy, activeChapter.id, game)}
        menuActions={[{ label: 'Rename', onSelect: () => setRenaming({ study: selectedStudy, chapter: activeChapter }) }]}
      />
      {errorMessage}
      {sheets}
    </>;
  }

  if (selectedStudy) {
    return (
      <main className="screen stack">
        <div className="screen-top">
          <button type="button" className="back-link" onClick={goHome}>‹ Library</button>
          <MoreMenu title="This study" actions={[
            studyActions(selectedStudy)[0],
            { label: 'Add an empty chapter', onSelect: () => void attempt(() => addBlankChapter(selectedStudy), 'Could not create a new chapter.') },
            { label: 'Paste chapters from a PGN', onSelect: () => setSheet('chapters') },
            ...studyActions(selectedStudy).slice(1),
          ]} />
        </div>
        <h1>{selectedStudy.title}</h1>
        {selectedStudy.tags.length > 0 && <p className="note">{selectedStudy.tags.join(', ')}</p>}
        {backToSpar && <p className="lead">Open a chapter and go to the position you want.</p>}
        {errorMessage}
        <ul className="row-list">
          {selectedStudy.chapters.map((chapter, index) => <li key={chapter.id}>
            <HoldButton className="row-button" onClick={() => setActiveChapterId(chapter.id)} onHold={() => setHeld({ study: selectedStudy, chapter })}>
              <MiniBoard {...previews[index]} />
              <span className="row-copy"><strong>{chapterTitle(chapter)}</strong>{chapter.result !== '*' && <small>{chapter.white} vs {chapter.black}, {chapter.result}</small>}</span>
              <span className="row-chevron" aria-hidden="true">›</span>
            </HoldButton>
          </li>)}
        </ul>
        <p className="note">Hold a chapter to rename or export it.</p>
        {sheet === 'chapters' && <PasteSheet title="Paste chapters" submitLabel="Add chapters" onSubmit={pasteChapters} onClose={() => setSheet(null)} />}
        {sheets}
      </main>
    );
  }

  const normalizedDatabaseSearch = databaseSearch.trim().toLocaleLowerCase();
  const matchingDatabaseGames = databaseGames.filter((game) => [
    game.white,
    game.black,
    game.result,
    game.date,
    game.event,
    game.opening,
    game.eco,
  ].some((value) => value.toLocaleLowerCase().includes(normalizedDatabaseSearch)));
  const databasePageCount = Math.max(1, Math.ceil(matchingDatabaseGames.length / DATABASE_PAGE_SIZE));
  const visibleDatabaseGames = matchingDatabaseGames.slice(databasePage * DATABASE_PAGE_SIZE, (databasePage + 1) * DATABASE_PAGE_SIZE);
  const visibleDatabaseGameIds = visibleDatabaseGames.flatMap((game) => game.id === undefined ? [] : [game.id]);
  const allVisibleGamesSelected = visibleDatabaseGameIds.length > 0 && visibleDatabaseGameIds.every((id) => selectedGameIds.includes(id));

  if (selectedDatabase) {
    return (
      <main className="screen stack">
        <div className="screen-top">
          <button type="button" className="back-link" onClick={goHome}>‹ Library</button>
          <MoreMenu title="This collection" actions={[{ label: 'Delete', danger: true, onSelect: () => void deletePgnDatabase(selectedDatabase) }]} />
        </div>
        <h1>{selectedDatabase.name}</h1>
        <p className="lead">{countOf(selectedDatabase.gameCount, 'game')}. Tick the ones you want in a study.</p>
        <label className="search-box database-search"><span className="search-mark" aria-hidden="true">⌕</span><input value={databaseSearch} onChange={(event) => { setDatabaseSearch(event.target.value); setDatabasePage(0); }} placeholder="Search players, event, opening, date" aria-label="Search database games" /></label>
        <div className="database-selection-toolbar">
          <button className="quiet-button" onClick={() => setSelectedGameIds((previous) => allVisibleGamesSelected ? previous.filter((id) => !visibleDatabaseGameIds.includes(id)) : [...new Set([...previous, ...visibleDatabaseGameIds])])} disabled={!visibleDatabaseGameIds.length}>{allVisibleGamesSelected ? 'Deselect page' : 'Select page'}</button>
          <span>{selectedGameIds.length} selected</span>
          {selectedGameIds.length > 0 && <button className="quiet-button" onClick={() => setSelectedGameIds([])}>Clear</button>}
        </div>
        {selectedGameIds.length > 0 && <div className="database-add-toolbar">
          <label><span>Add to</span><select value={targetStudyId} onChange={(event) => setTargetStudyId(event.target.value)}><option value="">New study</option>{studies.map((study) => <option value={study.id} key={study.id}>{study.title}</option>)}</select></label>
          <button className="primary-button" onClick={() => void addSelectedDatabaseGames()} disabled={busy}>{targetStudyId ? 'Add to study' : 'Create study'} ({selectedGameIds.length})</button>
        </div>}
        {errorMessage}
        {databaseLoading ? <p className="empty-guidance">Opening database index…</p> : matchingDatabaseGames.length ? <>
          <ul className="database-game-list">
            {visibleDatabaseGames.map((game) => game.id === undefined ? null : <li className="database-game-row" key={game.id}>
              <label className="database-game-select" aria-label={`Select ${game.white} versus ${game.black}`}><input type="checkbox" checked={selectedGameIds.includes(game.id)} onChange={(event) => setSelectedGameIds((previous) => event.target.checked ? [...previous, game.id!] : previous.filter((id) => id !== game.id))} /><span /></label>
              <span className="game-result">{resultMark(game.result)}</span>
              <span className="game-copy"><span className="game-players">{game.white} <span>vs</span> {game.black}<b>{game.result}</b></span><span className="game-meta">{game.date || 'Date unknown'}<span className="meta-separator">·</span>{game.event}{(game.opening || game.eco) && <><span className="meta-separator">·</span>{game.opening || game.eco}{game.opening && game.eco ? ` · ${game.eco}` : ''}</>}</span></span>
            </li>)}
          </ul>
          <nav className="database-pagination" aria-label="Database pages"><span>{(databasePage * DATABASE_PAGE_SIZE + 1).toLocaleString()}–{Math.min((databasePage + 1) * DATABASE_PAGE_SIZE, matchingDatabaseGames.length).toLocaleString()} of {matchingDatabaseGames.length.toLocaleString()}</span><div><button className="secondary-button" onClick={() => setDatabasePage((page) => Math.max(0, page - 1))} disabled={databasePage === 0}>Previous</button><button className="secondary-button" onClick={() => setDatabasePage((page) => Math.min(databasePageCount - 1, page + 1))} disabled={databasePage >= databasePageCount - 1}>Next</button></div></nav>
        </> : <p className="empty-guidance">{databaseSearch ? 'No games match this search.' : 'This database has no games.'}</p>}
      </main>
    );
  }

  return (
    <main className="screen stack">
      {backToSpar ? <button type="button" className="back-link" onClick={backToSpar}>‹ Spar</button> : null}
      <div className="title-row">
        <h1>{backToSpar ? 'Pick a study' : 'Library'}</h1>
        {!backToSpar && <MoreMenu title="Library" actions={[
          { label: 'Open a blank board', onSelect: () => onOpenTool('board') },
          { label: 'Set up a position', onSelect: () => onOpenTool('setup') },
          { label: 'Back up or restore', detail: 'Single games and puzzle reviews', onSelect: () => onOpenTool('backup') },
        ]} />}
      </div>
      <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0])} />
      <input ref={databaseFileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0], true)} />
      {pendingImport && <section className="study-replace" aria-label="Replace an earlier copy">
        <h2>You already have “{pendingImport.existing.title}”</h2>
        {pendingImport.onlyInLibrary.length ? <>
          <p>Replacing it removes these, which aren’t in the new file. Add any you want to keep to your study on Lichess first.</p>
          <ul>{pendingImport.onlyInLibrary.slice(0, 8).map((line, index) => <li key={index}>{line}</li>)}</ul>
          {pendingImport.onlyInLibrary.length > 8 && <p>And {pendingImport.onlyInLibrary.length - 8} more.</p>}
        </> : <p>Every line in the app’s copy is also in the new file.</p>}
        <p>Comments you changed in the app are replaced too. Your practice progress is kept.</p>
        <button type="button" className="primary-button" onClick={() => void replaceStudy(pendingImport)} disabled={busy}>Replace it</button>
        <div>
          <button type="button" className="secondary-button" onClick={() => void keepBoth(pendingImport)} disabled={busy}>Keep both</button>
          <button type="button" className="secondary-button" onClick={() => setPendingImport(null)} disabled={busy}>Cancel</button>
        </div>
      </section>}
      {importProgress && <p className="lead" role="status">Saving {importProgress.completed.toLocaleString()} of {importProgress.total.toLocaleString()} games…</p>}
      {errorMessage}
      {message && <p className="success-message" role="status">{message}</p>}
      {studies.length ? <ul className="row-list">
        {studies.map((study) => <li key={study.id}>
          <HoldButton className="row-button" onClick={() => showStudy(study)} onHold={() => setHeld({ study })}>
            <span className="row-copy"><strong>{study.title}</strong><small>{countOf(study.chapters.length, 'chapter')}</small></span>
            <span className="row-chevron" aria-hidden="true">›</span>
          </HoldButton>
        </li>)}
      </ul> : <p className="lead">Add a PGN, such as a study exported from Lichess.</p>}
      {!backToSpar && <>
        {pgnDatabases.length > 0 && <section className="list-section">
          <h2>Big collections</h2>
          <ul className="row-list">
            {pgnDatabases.map((database) => <li key={database.id}>
              <HoldButton className="row-button" onClick={() => { setSelectedDatabaseId(database.id ?? null); setError(''); setMessage(''); }} onHold={() => setHeld({ database })}>
                <span className="row-copy"><strong>{database.name}</strong><small>{countOf(database.gameCount, 'game')} to search</small></span>
                <span className="row-chevron" aria-hidden="true">›</span>
              </HoldButton>
            </li>)}
          </ul>
        </section>}
        <section className="list-section">
          <h2>Not in a study</h2>
          <ul className="row-list"><li><button type="button" className="row-button" onClick={() => onOpenTool('games')}>
            <span className="row-copy"><strong>Single games</strong><small>{singleGames ? countOf(singleGames, 'game') : 'None yet'}</small></span>
            <span className="row-chevron" aria-hidden="true">›</span>
          </button></li></ul>
        </section>
        <button type="button" className="primary-button wide" onClick={() => setSheet('add')} disabled={busy}>{busy ? 'Adding…' : 'Add games'}</button>
        {studies.length > 0 && <p className="note">Hold a study to rename, export or delete it.</p>}
      </>}
      {sheet === 'add' && <ActionSheet title="Add games" onClose={() => setSheet(null)} actions={[
        { label: 'Choose a PGN file', detail: `${LARGE_PGN_GAME_COUNT} games or more become a collection`, onSelect: () => fileRef.current?.click() },
        { label: 'Paste a PGN', onSelect: () => setSheet('paste') },
        { label: 'Start an empty study', onSelect: () => void attempt(() => createStudy('Untitled study', [], [blankChapter('Chapter 1')]), 'Could not create a study.') },
        { label: 'Add a file as a collection', detail: 'To search, whatever its size', onSelect: () => databaseFileRef.current?.click() },
      ]} />}
      {sheet === 'paste' && <PasteSheet title="Paste a PGN" submitLabel="Add games" onSubmit={pasteGames} onClose={() => setSheet(null)} />}
      {sheets}
    </main>
  );
}
