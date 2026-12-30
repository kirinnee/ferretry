import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { fixtureTexts } from '../../../support/fixtures.ts';
import {
  bindQuestionForm,
  bindReviewPage,
  bindTabStrip,
  boundQuestionIndex,
  formHeaderShows,
  numberedFormShown,
  questionScreen,
  readOpenForm,
  reviewShowsAnswer,
  formScrollsInside,
  showsOnlyKnownRows,
  standingWords,
  surfaceOf,
  surfaceStillShown,
  type RenderedQuestion,
} from '../../../../daemon/questions/lib/rendered-form.ts';

/**
 * Claude Code 2.1.358's own question form, read from whole panes (visible screen and scrollback of one instant) taken
 * with made-up words. It is drawn differently from 2.1.281's (`rendered-form.test.ts` still reads that one): `Ask · <header>`
 * over the question, a strip that begins with `Ask` and ticks a tab after its name, `Type something else`, `Next` or
 * `Submit` under the rows of a tab with several answers, and a last page that has no title.
 */
const text = await fixtureTexts(join(import.meta.dir, '../../../fixtures/question-forms/claude-2.1.358'));
const pane = (name: string) => questionScreen(text(`${name}.visible.txt`), text(`${name}.history.txt`));

const colour: RenderedQuestion = {
  header: 'Part 1',
  question: 'Which colour shall the garden gate have after the winter?',
  options: [
    { label: 'Green', description: 'The green way' },
    { label: 'Blue', description: 'The blue way' },
    { label: 'Leave it as it is', description: 'The leave it as it is way' },
  ],
};
const tools: RenderedQuestion = {
  header: 'Part 2',
  question: 'Which tools shall go into the shed?',
  multiSelect: true,
  options: [{ label: 'Rake' }, { label: 'Spade' }, { label: 'Watering can' }],
};
const day: RenderedQuestion = {
  header: 'Part 3',
  question: 'Which day suits you?',
  options: [{ label: 'Monday' }, { label: 'Friday' }],
};
/** The same question asked alone: its header is the one `Ask · Part 1` names. */
const toolsAlone: RenderedQuestion = { ...tools, header: 'Part 1' };
const three = [colour, tools, day];

describe('Claude Code 2.1.358: one question', () => {
  it('binds the form under `Ask · <header>`, its rows, the cursor and the free-form row `Type something else`', () => {
    const form = bindQuestionForm(pane('one-single-80x24-00-asked'), colour);
    expect(form?.labels).toEqual(['Green', 'Blue', 'Leave it as it is', 'Other']);
    expect(form?.cursor).toBe(0);
    expect(form?.freeForm).toEqual({ index: 3, entry: 'inline' });
    expect(form?.submit).toBeUndefined();
    expect(bindQuestionForm(pane('one-single-80x24-01-Down'), colour)?.cursor).toBe(1);
    expect(bindQuestionForm(pane('one-single-160x45-00-asked'), colour)?.labels.length).toBe(4);
  });

  it('is exactly this question: another header or another text binds nothing', () => {
    const screen = pane('one-single-80x24-00-asked');
    expect(bindQuestionForm(screen, { ...colour, header: 'Part 2' })).toBeUndefined();
    expect(bindQuestionForm(screen, { ...colour, header: undefined })).toBeUndefined();
    expect(bindQuestionForm(screen, { ...colour, question: 'Which colour shall the gate have?' })).toBeUndefined();
    expect(bindQuestionForm(screen, { ...colour, options: colour.options?.slice(0, 2) })).toBeUndefined();
    expect(formHeaderShows(screen, colour)).toBe(true);
    expect(formHeaderShows(screen, tools)).toBe(false);
  });

  it('reads the form off the screen alone, with its header', () => {
    expect(readOpenForm(pane('one-single-80x24-00-asked'))).toEqual({
      header: 'Part 1',
      question: colour.question,
      options: [
        { label: 'Green', description: 'The green way' },
        { label: 'Blue', description: 'The blue way' },
        { label: 'Leave it as it is', description: 'The leave it as it is way' },
      ],
      multiple: false,
    });
    expect(numberedFormShown(pane('one-single-80x24-00-asked'))).toBe(true);
  });

  it('draws the words typed on the free-form row in its place, and still binds the same surface', () => {
    const screen = pane('one-other-80x24-04-ladarkre');
    const words = 'a dark red, like the old barn';
    const form = bindQuestionForm(pane('one-other-80x24-03-Down'), colour);
    expect(form?.cursor).toBe(3);
    const surface = surfaceOf(form ?? (undefined as never));
    expect(surfaceStillShown(screen, colour, surface, { index: 3, text: words })).toBe(true);
    expect(surfaceStillShown(screen, colour, surface, { index: 3, text: 'another colour' })).toBe(false);
    expect(bindQuestionForm(screen, colour, 3)?.labels[3]).toBe(words);
  });
});

describe('Claude Code 2.1.358: one question with several answers', () => {
  it('binds its rows with their boxes, the free-form row and the Submit row under them', () => {
    const form = bindQuestionForm(pane('one-multi-80x24-00-asked'), toolsAlone);
    expect(form?.labels).toEqual(['Rake', 'Spade', 'Watering can', 'Other']);
    expect(form?.checked).toEqual([false, false, false, false]);
    expect(form?.freeForm).toEqual({ index: 3, entry: 'inline' });
    expect(form?.submit).toBe(4);
    expect(form?.cursor).toBe(0);
  });

  it('shows a ticked row ticked, and the cursor on the Submit row', () => {
    expect(bindQuestionForm(pane('one-multi-80x24-01-Enter'), toolsAlone)?.checked).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(bindQuestionForm(pane('one-multi-80x24-04-Enter'), toolsAlone)?.checked).toEqual([true, false, true, false]);
    const onSubmit = bindQuestionForm(pane('one-multi-80x24-06-Down'), toolsAlone);
    expect(onSubmit?.cursor).toBe(4);
    expect(onSubmit?.checked).toEqual([true, false, true, false]);
  });

  it('knows its rows', () => {
    expect(showsOnlyKnownRows(pane('one-multi-80x24-00-asked'), toolsAlone)).toBe(true);
    expect(readOpenForm(pane('one-multi-80x24-00-asked'))?.multiple).toBe(true);
  });
});

describe('Claude Code 2.1.358: several questions', () => {
  it('binds the strip that begins with `Ask`, one tab for each question in order and then `Submit`', () => {
    expect(bindTabStrip(pane('three-review-80x24-00-asked'), three)).toEqual({ answered: [false, false, false] });
    expect(bindTabStrip(pane('three-review-160x45-00-asked'), three)).toEqual({ answered: [false, false, false] });
  });

  it('reads a ticked tab as ticked, which is no proof that the question was answered (the first tick marks a tab)', () => {
    expect(bindTabStrip(pane('three-review-80x24-02-Enter'), three)).toEqual({ answered: [true, false, false] });
    // Rake is ticked and Enter did not leave the tab: the strip already says `Part 2 ✔`, and it asks for `Next`.
    expect(bindTabStrip(pane('three-review-80x24-03-Enter'), three)).toEqual({ answered: [true, true, false] });
    expect(bindQuestionForm(pane('three-review-80x24-03-Enter'), tools)?.submit).toBe(4);
  });

  it('is not bound to another set of questions', () => {
    const screen = pane('three-review-80x24-00-asked');
    expect(bindTabStrip(screen, [colour, tools])).toBeUndefined();
    expect(bindTabStrip(screen, [colour, { ...tools, header: 'Extras' }, day])).toBeUndefined();
  });

  it('binds the visible tab by its own question, whichever tab is open', () => {
    expect(boundQuestionIndex(pane('three-review-80x24-00-asked'), three)).toBe(0);
    expect(boundQuestionIndex(pane('three-review-80x24-03-Enter'), three)).toBe(1);
    expect(boundQuestionIndex(pane('three-review-80x24-09-Enter'), three)).toBe(2);
  });

  it('reads the open form with no header, as the strip does not say which tab is open', () => {
    const form = readOpenForm(pane('three-review-80x24-03-Enter'));
    expect(form?.header).toBeUndefined();
    expect(form?.question).toBe(tools.question);
    expect(form?.multiple).toBe(true);
  });
});

describe('Claude Code 2.1.358: the last page', () => {
  it('has no title and is known by its own lines: each part and the answer it was given', () => {
    const page = bindReviewPage(pane('three-review-80x24-10-Enter'), three);
    expect(page).toEqual({ cursor: 0, submit: 0, shown: ['Blue', 'Rake, Spade', 'Monday'] });
    expect(bindReviewPage(pane('three-review-160x45-10-Enter'), three)?.shown).toEqual([
      'Blue',
      'Rake, Spade',
      'Monday',
    ]);
  });

  it('lists exactly what was answered: a wrong listing is shown as it is, never taken for the right one', () => {
    const page = bindReviewPage(pane('three-review-80x24-10-Enter'), three);
    expect(reviewShowsAnswer(page?.shown[0], colour, { kind: 'selection', labels: ['Blue'] })).toBe(true);
    expect(reviewShowsAnswer(page?.shown[0], colour, { kind: 'selection', labels: ['Green'] })).toBe(false);
    expect(reviewShowsAnswer(page?.shown[1], tools, { kind: 'selection', labels: ['Rake', 'Spade'] })).toBe(true);
    expect(reviewShowsAnswer(page?.shown[1], tools, { kind: 'selection', labels: ['Rake'] })).toBe(false);
  });

  it('is never read from what it lacks: a tab of the form, a page of other parts, other questions', () => {
    expect(bindReviewPage(pane('three-review-80x24-09-Enter'), three)).toBeUndefined();
    expect(bindReviewPage(pane('three-review-80x24-03-Enter'), three)).toBeUndefined();
    expect(bindReviewPage(pane('three-review-80x24-10-Enter'), [colour, tools])).toBeUndefined();
    expect(
      bindReviewPage(pane('three-review-80x24-10-Enter'), [colour, { ...tools, header: 'Extras' }, day]),
    ).toBeUndefined();
    expect(bindReviewPage(pane('one-single-80x24-00-asked'), three)).toBeUndefined();
  });
});

describe('Claude Code 2.1.358: a pane too low for the form', () => {
  it('refuses a form that scrolls inside itself: an arrow where the cursor stands, `+1 more option`, and hidden rows', () => {
    const top = pane('multi-own-words-80x14-00-asked');
    const bottom = pane('multi-own-words-80x14-05-lasmalll');
    for (const screen of [top, bottom, pane('three-back-80x14-00-asked')]) expect(formScrollsInside(screen)).toBe(true);
    expect(formScrollsInside(pane('one-multi-80x24-00-asked'))).toBe(false);
    expect(formScrollsInside(pane('three-review-80x24-03-Enter'))).toBe(false);
    expect(bindQuestionForm(top, toolsAlone)).toBeUndefined();
    expect(bindQuestionForm(bottom, toolsAlone, 3)).toBeUndefined();
    expect(readOpenForm(top)).toBeUndefined();
    expect(bindTabStrip(pane('three-back-80x14-00-asked'), three)).toBeUndefined();
  });

  it('is refused even where the rows it does show would be the whole stored question', () => {
    // Two options and a free-form row that scrolled out of sight: the two shown rows alone would have matched.
    const two = { ...colour, options: colour.options?.slice(0, 2) };
    expect(bindQuestionForm(pane('three-back-80x14-00-asked'), { ...two, header: undefined })).toBeUndefined();
    expect(bindQuestionForm(pane('three-back-80x14-00-asked'), two)).toBeUndefined();
  });
});

describe('Claude Code 2.1.358: the last page with a part left empty', () => {
  const listing = (name: string) => text(`${name}.visible.txt`);
  const withLines = (name: string, change: (visible: string) => string) => {
    const visible = change(listing(name));
    return questionScreen(visible, visible);
  };

  it('lists a part that holds nothing as `Not answered`, and reads it as no answer', () => {
    const page = bindReviewPage(pane('three-unanswered-80x24-04-Right'), three);
    expect(page).toEqual({ cursor: 0, submit: 0, shown: ['Blue', undefined, undefined] });
  });

  it('reads `Not answered` on a part whose tab is ticked as the answer typed there, not as an empty part', () => {
    const typed = withLines('three-review-80x24-10-Enter', visible =>
      visible.replace('Part 2:  Rake, Spade', 'Part 2:  Not answered'),
    );
    expect(bindReviewPage(typed, three)?.shown).toEqual(['Blue', 'Not answered', 'Monday']);
  });

  it('is not read when the listing and the strip disagree about a part', () => {
    const answered = withLines('three-unanswered-80x24-04-Right', visible =>
      visible.replace('Part 2:  Not answered', 'Part 2:  Rake'),
    );
    expect(bindReviewPage(answered, three)).toBeUndefined();
    const empty = withLines('three-review-80x24-10-Enter', visible => visible.replace('Part 3:  Monday\n', ''));
    expect(bindReviewPage(empty, three)).toBeUndefined();
    const foreign = withLines('three-review-80x24-10-Enter', visible =>
      visible.replace('Part 3:  Monday', 'Part 4:  Monday'),
    );
    expect(bindReviewPage(foreign, three)).toBeUndefined();
  });
});

describe('Claude Code 2.1.358: own words, and a tab gone back to', () => {
  it('draws own words beside ticks on the free-form row, ticked, in its place', () => {
    const screen = pane('multi-own-words-80x24-05-lasmalll');
    const form = bindQuestionForm(screen, toolsAlone, 3);
    expect(form?.labels).toEqual(['Rake', 'Spade', 'Watering can', 'a small ladder']);
    expect(form?.checked).toEqual([true, false, false, true]);
    expect(form?.cursor).toBe(3);
    expect(form?.submit).toBe(4);
    // Nobody pasted there: a row the question never listed is a foreign row.
    expect(bindQuestionForm(screen, toolsAlone)).toBeUndefined();
    const surface = surfaceOf(
      bindQuestionForm(pane('multi-own-words-80x24-06-Down'), toolsAlone, 3) ?? (undefined as never),
    );
    expect(surfaceStillShown(screen, toolsAlone, surface, { index: 3, text: 'a small ladder' })).toBe(true);
    expect(bindQuestionForm(pane('multi-own-words-80x24-06-Down'), toolsAlone, 3)?.cursor).toBe(4);
  });

  it('reads words left on the free-form row by an earlier try: the row that draws exactly them, and no other', () => {
    const screen = pane('one-other-80x24-04-ladarkre');
    expect(standingWords(screen, colour, 'a dark red, like the old barn')).toEqual({
      index: 3,
      text: 'a dark red, like the old barn',
    });
    expect(standingWords(screen, colour, 'a dark red')).toBeUndefined();
    expect(standingWords(pane('one-single-80x24-00-asked'), colour, 'a dark red')).toBeUndefined();
    expect(standingWords(pane('multi-own-words-80x24-05-lasmalll'), toolsAlone, 'a small ladder')?.index).toBe(3);
  });

  it('marks the answered row `✔` on a tab gone back to, the cursor on it', () => {
    const blue = bindQuestionForm(pane('three-back-80x24-03-Left'), colour);
    expect(blue?.chosen).toBe(1);
    expect(blue?.cursor).toBe(1);
    expect(blue?.labels).toEqual(['Green', 'Blue', 'Leave it as it is', 'Other']);
    expect(bindQuestionForm(pane('three-back-80x24-08-Left'), colour)?.chosen).toBe(2);
    expect(bindTabStrip(pane('three-back-80x24-03-Left'), three)).toEqual({ answered: [true, false, false] });
  });

  it('draws own words given on a tab gone back to in place of the free-form row, known only to a drive that typed them', () => {
    const screen = pane('three-own-back-80x24-06-Left');
    expect(bindQuestionForm(screen, colour)).toBeUndefined();
    const held = bindQuestionForm(screen, colour, undefined, ['a dark red']);
    expect(held?.heldRow).toBe(3);
    expect(held?.chosen).toBe(3);
    expect(held?.labels[3]).toBe('a dark red');
    expect(boundQuestionIndex(screen, three, [['a dark red'], [], []])).toBe(0);
    // The cursor stands on row 1, never on the words: where it is is read off the pane, not counted.
    expect(held?.cursor).toBe(0);
  });
});
