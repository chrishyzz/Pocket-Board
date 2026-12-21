import { useCallback, useEffect, useRef, useState } from 'react';
import { db, toStoredGame, type PgnDatabase, type PgnDatabaseGame, type StoredGame, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { parseMoveTree } from '../lib/moveTree';
import { findEarlierCopy, linesOnlyInLibrary, withEarlierIds } from '../lib/studyImport';
import AnalysisBoardView from './AnalysisBoardView';

const LARGE_PGN_GAME_COUNT = 64;
const DATABASE_IMPORT_BATCH_SIZE = 200;
const DATABASE_PAGE_SIZE = 40;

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

function studyDate(study: StudyRecord) {
  return study.chapters[0]?.date || new Date(study.createdAt).toLocaleDateString();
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

interface StudyViewProps {
  onChooseSparringPosition?: (fen: string, title: string) => void;
}

export default function StudyView({ onChooseSparringPosition }: StudyViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const databaseFileRef = useRef<HTMLInputElement>(null);
  const pgnRef = useRef<HTMLTextAreaElement>(null);
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [pgnDatabases, setPgnDatabases] = useState<PgnDatabase[]>([]);
  const [selectedStudy, setSelectedStudy] = useState<StudyRecord | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [libraryView, setLibraryView] = useState<'studies' | 'databases'>('studies');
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
    const [savedStudies, savedDatabases] = await Promise.all([
      db.studies.orderBy('updatedAt').reverse().toArray(),
      db.pgnDatabases.orderBy('importedAt').reverse().toArray(),
    ]);
    setStudies(savedStudies);
    setPgnDatabases(savedDatabases);
  }, []);

  useEffect(() => {
    void refreshStudies()
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'The study library could not be opened.'))
      .finally(() => setLoading(false));
  }, [refreshStudies]);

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

  const activeChapter = selectedStudy?.chapters.find((chapter) => chapter.id === activeChapterId);
  const selectedDatabase = pgnDatabases.find((database) => database.id === selectedDatabaseId);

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
    setLibraryView('databases');
    setMessage(`Imported ${games.length} games into “${name}”.`);
  }

  async function createStudy(title: string, tags: string[], chapters: StudyChapter[]) {
    const study = makeStudy(title, tags, chapters);
    const id = await db.studies.add(study);
    const saved = { ...study, id };
    setStudies((previous) => [saved, ...previous]);
    setSelectedStudy(saved);
    setActiveChapterId(chapters[0]?.id || null);
    setError('');
    setMessage('');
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
      setMessage(`Imported ${games.length} ${games.length === 1 ? 'game' : 'games'} into “${title}”.`);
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

  async function handleImport(text: string, fileName = '', forceDatabase = false) {
    try {
      const count = await importPgn(text, fileName, forceDatabase);
      if (count && pgnRef.current) pgnRef.current.value = '';
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import PGN.');
    }
  }

  async function handleFile(file?: File, forceDatabase = false) {
    if (!file) return;
    try {
      await handleImport(await file.text(), file.name, forceDatabase);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read the PGN file.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
      if (databaseFileRef.current) databaseFileRef.current.value = '';
    }
  }

  async function appendPgnToStudy(text: string) {
    if (!selectedStudy?.id) return;
    const games = splitPgnGames(text);
    if (!games.length) throw new Error('No PGN games found in that file.');
    const addedChapters = games.map(makeChapter);
    const chapters = [...selectedStudy.chapters, ...addedChapters];
    const updatedStudy = { ...selectedStudy, chapters, updatedAt: Date.now() };
    const updated = await db.studies.update(selectedStudy.id, { chapters, updatedAt: updatedStudy.updatedAt });
    if (!updated) throw new Error('This study no longer exists in the library.');
    setSelectedStudy(updatedStudy);
    setStudies((previous) => previous.map((study) => study.id === updatedStudy.id ? updatedStudy : study));
    setActiveChapterId(addedChapters[0].id);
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
        const updatedAt = Date.now();
        const updatedStudy = { ...study, chapters: [...study.chapters, ...chapters], updatedAt };
        const updated = await db.studies.update(study.id, { chapters: updatedStudy.chapters, updatedAt });
        if (!updated) throw new Error('The selected study is no longer available.');
        setStudies((previous) => previous.map((item) => item.id === study.id ? updatedStudy : item));
        setSelectedStudy(updatedStudy);
        setActiveChapterId(chapters[0]?.id || null);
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

  async function addBlankChapter() {
    if (!selectedStudy?.id) return;
    const headers = { Event: 'Study', White: 'White', Black: 'Black', Result: '*' };
    const pgn = `${Object.entries(headers).map(([name, value]) => `[${name} "${value}"]`).join('\n')}\n\n*`;
    const chapter: StudyChapter = {
      ...makeChapter(toStoredGame(pgn, headers)),
      title: `Chapter ${selectedStudy.chapters.length + 1}`,
    };
    const chapters = [...selectedStudy.chapters, chapter];
    const updatedAt = Date.now();
    const updated = await db.studies.update(selectedStudy.id, { chapters, updatedAt });
    if (!updated) throw new Error('This study no longer exists in the library.');
    const updatedStudy = { ...selectedStudy, chapters, updatedAt };
    setSelectedStudy(updatedStudy);
    setStudies((previous) => previous.map((study) => study.id === updatedStudy.id ? updatedStudy : study));
    setActiveChapterId(chapter.id);
  }

  async function createBlankStudy() {
    const headers = { Event: 'Study', White: 'White', Black: 'Black', Result: '*' };
    const chapter = {
      ...makeChapter(toStoredGame(`${Object.entries(headers).map(([name, value]) => `[${name} "${value}"]`).join('\n')}\n\n*`, headers)),
      title: 'Chapter 1',
    };
    try {
      await createStudy('Untitled study', [], [chapter]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create a study.');
    }
  }

  async function persistChapter(game: StoredGame) {
    if (!selectedStudy?.id || !activeChapterId) throw new Error('This study chapter is no longer available.');
    const chapters = selectedStudy.chapters.map((chapter) => chapter.id === activeChapterId
      ? { ...chapter, ...game, id: chapter.id }
      : chapter);
    const updatedStudy = { ...selectedStudy, chapters, updatedAt: Date.now() };
    const updated = await db.studies.update(selectedStudy.id, { chapters, updatedAt: updatedStudy.updatedAt });
    if (!updated) throw new Error('This study no longer exists in the library.');
    setSelectedStudy(updatedStudy);
    setStudies((previous) => previous.map((study) => study.id === updatedStudy.id ? updatedStudy : study));
  }

  async function updateStudyTitle(title: string) {
    if (!selectedStudy?.id) return;
    const updatedAt = Date.now();
    try {
      const updated = await db.studies.update(selectedStudy.id, { title, updatedAt });
      if (!updated) throw new Error('This study no longer exists in the library.');
      setSelectedStudy((study) => study ? { ...study, title, updatedAt } : study);
      setStudies((previous) => previous.map((study) => study.id === selectedStudy.id ? { ...study, title, updatedAt } : study));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the study title.');
    }
  }

  async function updateChapterTitle(title: string) {
    if (!selectedStudy?.id || !activeChapterId) return;
    const chapters = selectedStudy.chapters.map((chapter) => chapter.id === activeChapterId ? { ...chapter, title } : chapter);
    const updatedAt = Date.now();
    try {
      const updated = await db.studies.update(selectedStudy.id, { chapters, updatedAt });
      if (!updated) throw new Error('This study no longer exists in the library.');
      setSelectedStudy((study) => study ? { ...study, chapters, updatedAt } : study);
      setStudies((previous) => previous.map((study) => study.id === selectedStudy.id ? { ...study, chapters, updatedAt } : study));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the chapter title.');
    }
  }

  async function deleteSelectedStudy() {
    if (!selectedStudy?.id) return;
    if (!window.confirm(`Delete “${selectedStudy.title}” and all its chapters?`)) return;
    try {
      await db.studies.delete(selectedStudy.id);
      setStudies((previous) => previous.filter((study) => study.id !== selectedStudy.id));
      setSelectedStudy(null);
      setActiveChapterId(null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete the study.');
    }
  }

  if (loading) {
    return <main className="screen catalog-loading"><p className="eyebrow">LOCAL STUDY LIBRARY</p><h1>Study</h1><p>Opening studies on this device…</p></main>;
  }

  if (selectedStudy && activeChapter) {
    return (
      <>
        <AnalysisBoardView
          game={gameFromChapter(activeChapter)}
          gameSessionKey={`${selectedStudy.id}-${activeChapter.id}`}
          onChoosePositionForSparring={onChooseSparringPosition
            ? (fen) => onChooseSparringPosition(fen, `${selectedStudy.title} · ${activeChapter.title || activeChapter.event || 'Chapter'}`)
            : undefined}
          onBack={() => { setSelectedStudy(null); setActiveChapterId(null); setError(''); setMessage(''); }}
          onOpenGames={() => { setSelectedStudy(null); setActiveChapterId(null); setError(''); setMessage(''); }}
          onPersist={persistChapter}
          navigationLabel="Study library"
          headingLabel="STUDY"
          studyWorkspace={{
            id: selectedStudy.id!,
            title: selectedStudy.title,
            chapterId: activeChapter.id,
            chapterTitle: activeChapter.title || activeChapter.event || 'Chapter',
            chapters: selectedStudy.chapters.map((chapter, index) => ({
              id: chapter.id,
              title: chapter.title || chapter.event || `Chapter ${index + 1}`,
              white: chapter.white,
              black: chapter.black,
              result: chapter.result,
              date: chapter.date,
              pgn: chapter.pgn,
            })),
            onStudyTitleChange: updateStudyTitle,
            onChapterTitleChange: updateChapterTitle,
            onSelectChapter: setActiveChapterId,
            onDeleteStudy: () => void deleteSelectedStudy(),
            onExportStudy: () => downloadPgn(selectedStudy.chapters.map((chapter) => chapter.pgn.trim()).join('\n\n'), `${fileSlug(selectedStudy.title)}.pgn`),
            onAddNewChapter: addBlankChapter,
            onAddChapters: appendPgnToStudy,
          }}
        />
        {error && <p className="error-message analysis-study-message" role="alert">{error}</p>}
      </>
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

  return (
    <main className="screen games-screen study-screen">
      <header className="screen-heading">
        <div><p className="eyebrow">YOUR CHESS LIBRARY</p><h1>Study</h1><p className="heading-note">{studies.length} {studies.length === 1 ? 'study' : 'studies'} · {pgnDatabases.length} {pgnDatabases.length === 1 ? 'database' : 'databases'}</p></div>
        {libraryView === 'studies'
          ? <button className="primary-button study-new-button" onClick={() => void createBlankStudy()}><span className="button-plus">+</span> New study</button>
          : <><input ref={databaseFileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0], true)} /><button className="primary-button study-new-button" onClick={() => databaseFileRef.current?.click()} disabled={busy}><span className="button-plus">+</span> Import database</button></>}
      </header>

      <div className="study-library-tabs" role="group" aria-label="Study library views">
        <button className={libraryView === 'studies' ? 'active' : ''} aria-pressed={libraryView === 'studies'} onClick={() => { setLibraryView('studies'); setSelectedDatabaseId(null); }}>Studies <span>{studies.length}</span></button>
        <button className={libraryView === 'databases' ? 'active' : ''} aria-pressed={libraryView === 'databases'} onClick={() => { setLibraryView('databases'); setSelectedDatabaseId(null); }}>Databases <span>{pgnDatabases.length}</span></button>
      </div>
      {onChooseSparringPosition && <p className="muted-copy">Choose a study, navigate to the position you want, then select “Choose this position for Sparring” on the board.</p>}

      {libraryView === 'studies' ? <>
        <section className="import-section study-import-section" aria-label="Import games into a study">
          <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0])} />
          <button className="primary-button import-file" onClick={() => fileRef.current?.click()} disabled={busy}><span className="button-plus">+</span> Import PGN</button>
          <details className="paste-panel">
            <summary>Paste PGN instead</summary>
            <textarea ref={pgnRef} rows={6} placeholder={'[Event "Casual game"]\n[White "Player one"]\n[Black "Player two"]\n\n1. e4 e5 ...'} aria-label="Paste PGN text" />
            <button className="secondary-button" onClick={() => void handleImport(pgnRef.current?.value || '')} disabled={busy}>Add to study library</button>
          </details>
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
          {importProgress && <p className="muted-copy" role="status">Saving games: {importProgress.completed.toLocaleString()} of {importProgress.total.toLocaleString()}</p>}
          {error && <p className="error-message" role="alert">{error}</p>}
          {message && <p className="success-message" role="status">{message}</p>}
          <p className="muted-copy study-import-note">PGNs with 64 or more games are saved as databases for browsing.</p>
        </section>

        <div className="list-toolbar"><h2>Saved studies</h2></div>
        {studies.length ? (
          <ul className="study-list">
            {studies.map((study) => {
              const firstGame = study.chapters[0];
              return (
                <li className="study-row" key={study.id}>
                  <button className="study-open" onClick={() => { setSelectedStudy(study); setActiveChapterId(study.chapters[0]?.id || null); setError(''); setMessage(''); }}>
                    <span className="game-result">{resultMark(firstGame?.result || '*')}</span>
                    <span className="game-copy">
                      <span className="study-title">{study.title}</span>
                      <span className="game-players">{firstGame ? <>{firstGame.white} <span>vs</span> {firstGame.black}</> : 'No games yet'}{firstGame && <b>{firstGame.result}</b>}</span>
                      <span className="game-meta">{studyDate(study)}<span className="meta-separator">·</span>{study.chapters.length} {study.chapters.length === 1 ? 'game' : 'games'}</span>
                      {!!study.tags.length && <span className="study-tags">{study.tags.map((tag) => <i key={tag}>{tag}</i>)}</span>}
                    </span>
                    <span className="open-chevron" aria-hidden="true">›</span>
                  </button>
                  <button className="study-row-export" onClick={() => downloadPgn(study.chapters.map((chapter) => chapter.pgn.trim()).join('\n\n'), `${fileSlug(study.title)}.pgn`)} aria-label={`Export ${study.title} as PGN`}>↓</button>
                  <button className="study-row-delete" onClick={() => {
                    if (study.id !== undefined && window.confirm(`Delete “${study.title}” and all its chapters?`)) {
                      void db.studies.delete(study.id).then(() => setStudies((previous) => previous.filter((item) => item.id !== study.id))).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not delete the study.'));
                    }
                  }} aria-label={`Delete ${study.title}`}>×</button>
                </li>
              );
            })}
          </ul>
        ) : <p className="empty-guidance">Import a PGN or create a study to begin your library.</p>}
      </> : selectedDatabase ? <>
        <button className="back-link" onClick={() => setSelectedDatabaseId(null)}>‹ PGN databases</button>
        {message && <p className="success-message" role="status">{message}</p>}
        <header className="database-browser-heading">
          <div><h2>{selectedDatabase.name}</h2><p className="heading-note">{selectedDatabase.gameCount.toLocaleString()} games</p></div>
          <button className="study-row-delete" onClick={() => void deletePgnDatabase(selectedDatabase)} aria-label={`Delete ${selectedDatabase.name}`}>×</button>
        </header>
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
        {error && <p className="error-message" role="alert">{error}</p>}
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
      </> : <>
        <section className="import-section database-import-section" aria-label="Import a PGN database">
          <p className="heading-note">Keep large PGN collections here and browse their games without loading them into a Study.</p>
          {importProgress && <p className="muted-copy" role="status">Saving games: {importProgress.completed.toLocaleString()} of {importProgress.total.toLocaleString()}</p>}
          {error && <p className="error-message" role="alert">{error}</p>}
          {message && <p className="success-message" role="status">{message}</p>}
        </section>
        <div className="list-toolbar"><h2>PGN databases</h2></div>
        {pgnDatabases.length ? <ul className="database-list">{pgnDatabases.map((database) => <li className="database-row" key={database.id}>
          <button onClick={() => { setSelectedDatabaseId(database.id ?? null); setError(''); setMessage(''); }}><span className="database-title">{database.name}</span><span className="game-meta">{database.gameCount.toLocaleString()} games<span className="meta-separator">·</span>Added {new Date(database.importedAt).toLocaleDateString()}</span></button>
          <button className="study-row-delete" onClick={() => void deletePgnDatabase(database)} aria-label={`Delete ${database.name}`}>×</button>
        </li>)}</ul> : <p className="empty-guidance">No PGN databases yet. Import a large PGN from the Studies view or use Import database above.</p>}
      </>}
    </main>
  );
}
