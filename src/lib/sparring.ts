import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import type { Color } from 'chessops/types';
import { db, type SparringPosition, type StoredGame, type StudyChapter, type StudyRecord } from '../db';
import { splitPgnGames } from '../pgn';
import { parseMoveTree } from './moveTree';

export function normalizeFen(fen: string) {
  const setup = parseFen(fen.trim()).unwrap();
  const position = Chess.fromSetup(setup).unwrap();
  return { fen: makeFen(position.toSetup()), position };
}

function pgnForFen(fen: string, title: string) {
  const headers = { Event: title, White: 'White', Black: 'Black', Result: '*', SetUp: '1', FEN: fen };
  const headerLines = Object.entries(headers).map(([name, value]) => `[${name} "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`).join('\n');
  return `${headerLines}\n\n*`;
}

export function parseSparringPositions(input: string, fileName = ''): Omit<SparringPosition, 'id'>[] {
  const content = input.trim();
  if (!content) throw new Error('Paste a FEN or PGN, or choose a PGN file.');

  if (!content.startsWith('[')) {
    try {
      const { fen } = normalizeFen(content);
      const title = fileName.replace(/\.(pgn|txt)$/i, '') || 'Position';
      return [{ title, fen, pgn: pgnForFen(fen, title), importedAt: Date.now() }];
    } catch (reason) {
      if (!/\[FEN\s+"/i.test(content)) {
        throw new Error(`Invalid FEN: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
    }
  }

  const games = splitPgnGames(content);
  if (!games.length) throw new Error('No PGN games found.');
  return games.map((game, index) => {
    const fenHeader = game.headers.FEN;
    if (!fenHeader) throw new Error(`PGN game ${index + 1} needs a FEN header.`);
    const { fen } = normalizeFen(fenHeader);
    parseMoveTree(game.pgn);
    const title = game.event !== 'Unlabelled game'
      ? game.event
      : games.length === 1
        ? fileName.replace(/\.(pgn|txt)$/i, '') || `Position ${index + 1}`
        : `Position ${index + 1}`;
    return { title, fen, pgn: game.pgn, importedAt: Date.now() };
  });
}

export function makeSparringPgn(
  initialFen: string,
  sanMoves: string[],
  result: string,
  userColor: Color,
  opponent: string,
  level: string,
) {
  const setup = parseFen(initialFen).unwrap();
  const headers: Record<string, string> = {
    Event: 'Sparring',
    White: userColor === 'white' ? 'You' : opponent,
    Black: userColor === 'black' ? 'You' : opponent,
    Result: result,
    Opponent: opponent,
    Level: level,
    SetUp: '1',
    FEN: initialFen,
  };
  const headerLines = Object.entries(headers).map(([name, value]) => `[${name} "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`).join('\n');
  let moveNumber = setup.fullmoves;
  let turn = setup.turn;
  const notation = sanMoves.map((san, index) => {
    const prefix = turn === 'white' ? `${moveNumber}.` : index === 0 && setup.turn === 'black' ? `${moveNumber}...` : '';
    if (turn === 'black') moveNumber += 1;
    turn = turn === 'white' ? 'black' : 'white';
    return prefix ? `${prefix} ${san}` : san;
  });
  return `${headerLines}\n\n${notation.join(' ')} ${result}`;
}

export function studyChapterForSparringGame(game: StoredGame): StudyChapter {
  return {
    id: crypto.randomUUID(),
    title: game.event,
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

export async function saveSparringGameToStudy(
  game: StoredGame,
  studyId: number | null,
  newStudyTitle: string,
) {
  const chapter = studyChapterForSparringGame(game);
  if (!studyId) {
    const title = newStudyTitle.trim();
    if (!title) throw new Error('Enter a title for the new study.');
    const study: StudyRecord = {
      title,
      tags: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      chapters: [chapter],
    };
    const id = await db.studies.add(study);
    return { ...study, id };
  }

  const study = await db.studies.get(studyId);
  if (!study) throw new Error('The selected study is no longer available.');
  const updatedAt = Date.now();
  const chapters = [...study.chapters, chapter];
  const updated = await db.studies.update(studyId, { chapters, updatedAt });
  if (!updated) throw new Error('Could not save this game to the selected study.');
  return { ...study, chapters, updatedAt };
}

export function resultAfterMove(position: Chess): string | undefined {
  const outcome = position.outcome();
  if (!outcome) return undefined;
  if (!outcome.winner) return '1/2-1/2';
  return outcome.winner === 'white' ? '1-0' : '0-1';
}


