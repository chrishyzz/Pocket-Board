import { useCallback, useEffect, useRef, useState } from 'react';
import { db, toStoredGame, type StoredGame, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { parseMoveTree } from '../lib/moveTree';
import AnalysisBoardView from './AnalysisBoardView';

function makeChapter(game: StoredGame): StudyChapter {
  return {
    id: crypto.randomUUID(),
    title: game.event === 'Unlabelled game' ? `${game.white} vs ${game.black}` : game.event,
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

export default function StudyView() {
  const fileRef = useRef<HTMLInputElement>(null);
  const pgnRef = useRef<HTMLTextAreaElement>(null);
  const [studies, setStudies] = useState<StudyRecord[]>([]);
  const [selectedStudy, setSelectedStudy] = useState<StudyRecord | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refreshStudies = useCallback(async () => {
    const saved = await db.studies.orderBy('updatedAt').reverse().toArray();
    setStudies(saved);
  }, []);

  useEffect(() => {
    void refreshStudies()
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'The study library could not be opened.'))
      .finally(() => setLoading(false));
  }, [refreshStudies]);

  const activeChapter = selectedStudy?.chapters.find((chapter) => chapter.id === activeChapterId);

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

  async function importPgn(text: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const games = splitPgnGames(text);
      if (!games.length) throw new Error('No PGN games found in that file.');
      games.forEach((game) => parseMoveTree(game.pgn));
      const defaultTitle = games[0].event === 'Unlabelled game'
        ? `${games[0].white} vs ${games[0].black}`
        : games[0].event;
      const title = defaultTitle;
      await createStudy(title, [], games.map(makeChapter));
      setMessage(`Imported ${games.length} ${games.length === 1 ? 'game' : 'games'} into “${title}”.`);
      return games.length;
    } finally {
      setBusy(false);
    }
  }

  async function handleImport(text: string) {
    try {
      const count = await importPgn(text);
      if (count && pgnRef.current) pgnRef.current.value = '';
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import PGN.');
    }
  }

  async function handleFile(file?: File) {
    if (!file) return;
    try {
      await handleImport(await file.text());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read the PGN file.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function appendPgnToStudy(text: string) {
    if (!selectedStudy?.id) return;
    const games = splitPgnGames(text);
    if (!games.length) throw new Error('No PGN games found in that file.');
    games.forEach((game) => parseMoveTree(game.pgn));
    const addedChapters = games.map(makeChapter);
    const chapters = [...selectedStudy.chapters, ...addedChapters];
    const updatedStudy = { ...selectedStudy, chapters, updatedAt: Date.now() };
    const updated = await db.studies.update(selectedStudy.id, { chapters, updatedAt: updatedStudy.updatedAt });
    if (!updated) throw new Error('This study no longer exists in the library.');
    setSelectedStudy(updatedStudy);
    setStudies((previous) => previous.map((study) => study.id === updatedStudy.id ? updatedStudy : study));
    setActiveChapterId(addedChapters[0].id);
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

  return (
    <main className="screen games-screen study-screen">
      <header className="screen-heading">
        <div><p className="eyebrow">YOUR CHESS LIBRARY</p><h1>Study</h1><p className="heading-note">{studies.length} {studies.length === 1 ? 'study' : 'studies'} saved on this device</p></div>
        <button className="primary-button study-new-button" onClick={() => void createBlankStudy()}><span className="button-plus">+</span> New study</button>
      </header>

      <section className="import-section study-import-section" aria-label="Import games into a study">
        <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={(event) => void handleFile(event.target.files?.[0])} />
        <button className="primary-button import-file" onClick={() => fileRef.current?.click()} disabled={busy}><span className="button-plus">+</span> Import PGN</button>
        <details className="paste-panel">
          <summary>Paste PGN instead</summary>
          <textarea ref={pgnRef} rows={6} placeholder={'[Event "Casual game"]\n[White "Player one"]\n[Black "Player two"]\n\n1. e4 e5 ...'} aria-label="Paste PGN text" />
          <button className="secondary-button" onClick={() => void handleImport(pgnRef.current?.value || '')} disabled={busy}>Add to study library</button>
        </details>
        {error && <p className="error-message" role="alert">{error}</p>}
        {message && <p className="success-message" role="status">{message}</p>}
      </section>

      <div className="list-toolbar"><h2>Saved studies</h2></div>
      {studies.length ? (
        <ul className="study-list">
          {studies.map((study) => {
            const firstGame = study.chapters[0];
            return (
              <li className="study-row" key={study.id}>
                <button className="study-open" onClick={() => { setSelectedStudy(study); setActiveChapterId(study.chapters[0]?.id || null); setError(''); setMessage(''); }}>
                  <span className="game-result">{firstGame?.result === '1-0' ? '1' : firstGame?.result === '0-1' ? '0' : '½'}</span>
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
    </main>
  );
}
