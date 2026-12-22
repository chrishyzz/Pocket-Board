import type { StudyRecord } from '../db';
import { sparPositions } from '../lib/dailySpar';
import type { OpeningChapter } from '../lib/openingChapters';
import Sheet from './Sheet';

const PUZZLE_COUNTS = [3, 6, 10, 15];

interface SparStudySheetProps {
  studies: StudyRecord[];
  chosenId?: number;
  onChoose: (id: number) => void;
  onOpenLibrary: () => void;
  onClose: () => void;
}

/** Which study the daily sparring position comes from. */
export function SparStudySheet({ studies, chosenId, onChoose, onOpenLibrary, onClose }: SparStudySheetProps) {
  const choices = studies.map((study) => ({ study, count: sparPositions(study).length })).sort((left, right) => Number(right.count > 0) - Number(left.count > 0));
  return (
    <Sheet title="Spar from" onClose={onClose}>
      <div className="stack">
        {choices.length > 0 && <div className="tick-list" role="radiogroup" aria-label="Study">
          {choices.map(({ study, count }) => <label key={study.id} className={count ? '' : 'unavailable'}>
            <input type="radio" name="spar-study" checked={study.id === chosenId} disabled={!count} onChange={() => onChoose(study.id!)} />
            <span>{study.title}</span>
            <small>{count ? `${count} ${count === 1 ? 'position' : 'positions'}` : 'No positions'}</small>
          </label>)}
        </div>}
        <p className="note">You get one position a day, in turn. A study works here if its chapters start from a set position, such as a rook endgame.</p>
        <button type="button" className="secondary-button" onClick={() => { onClose(); onOpenLibrary(); }}>Add a study in Library</button>
      </div>
    </Sheet>
  );
}

export function PuzzleCountSheet({ count, onChoose, onClose }: { count: number; onChoose: (count: number) => void; onClose: () => void }) {
  return (
    <Sheet title="Puzzles a day" onClose={onClose}>
      <div className="stack">
        <div className="choice-row four" role="group" aria-label="Puzzles a day">
          {PUZZLE_COUNTS.map((value) => <button type="button" key={value} className={count === value ? 'active' : ''} aria-pressed={count === value} onClick={() => onChoose(value)}>{value}</button>)}
        </div>
        <p className="note">An even mix of ones you missed, the next ones in your Woodpecker set, and new ones at your rating from the Puzzles tab.</p>
      </div>
    </Sheet>
  );
}

interface OpeningsSheetProps {
  studies: StudyRecord[];
  repertoire?: StudyRecord;
  chapters: OpeningChapter[];
  onChooseStudy: (id: number) => void;
  onChooseChapters: (keys: string[]) => void;
  onClose: () => void;
}

/** Which chapters the daily openings come from, and which study they are in. */
export function OpeningsSheet({ studies, repertoire, chapters, onChooseStudy, onChooseChapters, onClose }: OpeningsSheetProps) {
  const chosen = chapters.filter((chapter) => chapter.chosen).map(({ key }) => key);
  return (
    <Sheet title={repertoire ? 'Openings from' : 'Which is your opening study?'} onClose={onClose}>
      <div className="stack">
        {studies.length > 1 && <div className="tick-list" role="radiogroup" aria-label="Study">
          {studies.map((study) => <label key={study.id}>
            <input type="radio" name="opening-study" checked={study.id === repertoire?.id} onChange={() => onChooseStudy(study.id!)} />
            <span>{study.title}</span>
          </label>)}
        </div>}
        {repertoire && <section className="tick-list" aria-label="Chapters">
          <h2>Chapters</h2>
          {chapters.map(({ key, title, chosen: isChosen }) => <label key={key}>
            <input
              type="checkbox"
              checked={isChosen}
              // At least one has to stay, or there would be nothing to show.
              disabled={isChosen && chosen.length === 1}
              onChange={() => onChooseChapters(isChosen ? chosen.filter((other) => other !== key) : [...chosen, key])}
            />
            <span>{title}</span>
          </label>)}
        </section>}
        <p className="note">Practise your moves has its own chapter choice, and Check a game uses the whole study.</p>
      </div>
    </Sheet>
  );
}
