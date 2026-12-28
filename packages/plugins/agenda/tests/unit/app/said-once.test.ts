import { describe, expect, it } from 'bun:test';
import { aboutOf, repeats, saidOnce } from '../../../app/lib/ask-view.ts';

const TITLE = 'Move the garden photos to the new disk';

describe('repeats (what is said already)', () => {
  const rows: readonly (readonly [string, string, boolean])[] = [
    ['the same words', TITLE, true],
    [
      'the same words in another case, with more spaces and an end mark',
      '  move the GARDEN photos   to the new disk. ',
      true,
    ],
    ['a title cut in the middle of a word with "..."', 'Move the garden photos to the n...', true],
    ['a title cut with "…"', 'Move the garden pho…', true],
    ['a beginning that ends with a whole word', 'Move the garden photos', true],
    ['nothing', '  ', true],
    ['a beginning that stops inside a word, with no mark of a cut', 'Move the garden pho', false],
    ['the same beginning, and MORE', `${TITLE}, because the old one is full.`, false],
    ['similar words', 'Move garden photos to the new disk', false],
    ['the end of it', 'the new disk', false],
  ];
  for (const [name, words, said] of rows)
    it(`${name}: ${said ? 'left out' : 'drawn'}`, () => expect(repeats(words, [undefined, TITLE])).toBe(said));

  it('a number is never taken for the beginning of a longer one', () => {
    expect(repeats('Raise it to 1', ['Raise it to 1.5'])).toBe(false);
    expect(repeats('Raise it to 1', ['Raise it to 10'])).toBe(false);
  });
});

describe('saidOnce (the parts of an open ask)', () => {
  it('leaves out each part whose words stand above it, and says that the title holds them', () => {
    expect(
      saidOnce(TITLE, {
        about: `${TITLE}.`,
        need: 'Pick a day.',
        where: 'pick a day',
        background: 'The disk is full.',
      }),
    ).toEqual({
      about: undefined,
      need: 'Pick a day.',
      where: undefined,
      background: 'The disk is full.',
      inTitle: true,
      needStands: true,
    });
  });

  describe('WHAT I NEED FROM YOU is drawn only with an ask that is not the title again', () => {
    it('need said as the title says it: there is no ask, so no card', () => {
      expect(saidOnce(TITLE, { need: `${TITLE}.`, about: 'The old disk is nearly full.' }).need).toBeUndefined();
    });

    it('a need that begins like the title and says more is drawn whole; a plain repeat or a start of the title is no ask', () => {
      const gate = 'Pick the colour of the new gate';
      const more = 'Pick the colour of the new gate: the green one costs 400 more, so say if that is fine.';
      expect(saidOnce(gate, { need: more }).need).toBe(more);
      expect(saidOnce(gate, { need: gate }).need).toBeUndefined();
      expect(saidOnce(gate, { need: 'Pick the colour' }).need).toBeUndefined();
    });

    it('need said as the about part says it: the ABOUT goes and the need stays', () => {
      const once = saidOnce(TITLE, { about: 'Pick a day.', need: 'Pick a day.' });
      expect([once.about, once.need]).toEqual([undefined, 'Pick a day.']);
      // A need that is only a CUT beginning of the about words says less: the about part stays whole (the whole sentence is not lost), and the need as cut.
      const cut = saidOnce(TITLE, { about: 'Pick a day for the party.', need: 'Pick a day for th...' });
      expect([cut.about, cut.need]).toEqual(['Pick a day for the party.', 'Pick a day for th...']);
    });

    it('a question in the about words with no need of its own: no need is made up from the title', () => {
      const about = 'The party is in May. Where do we go when it rains?';
      expect(saidOnce('Pick a hall', { about })).toMatchObject({ need: undefined, about });
      expect(saidOnce('Pick a hall', { about, need: '  ' }).need).toBeUndefined();
      expect(saidOnce('Pick a hall', { about: undefined, need: undefined }).need).toBeUndefined();
    });

    it('an item about the same words as its title and with no need: no need, and the about part is not drawn twice', () => {
      expect(saidOnce(TITLE, { about: TITLE })).toMatchObject({ need: undefined, about: undefined, inTitle: true });
    });

    it('an item that asks nothing (a notice, a topic: asks false) has no need card, and its other parts are as before', () => {
      expect(saidOnce(TITLE, { asks: false, need: 'Pick a day.', about: 'The disk is full.' })).toMatchObject({
        need: undefined,
        about: 'The disk is full.',
      });
    });
  });

  it('keeps a long part that begins like the title, whole', () => {
    const long = `${TITLE}. ${'The old disk is nearly full and slow. '.repeat(20)}`;
    const once = saidOnce(TITLE, { about: long, need: 'Pick a day.' });
    expect(once.about).toBe(long);
    expect(once.inTitle).toBe(false);
  });

  it('says whether what is needed stands in words of its own; where it does not, the about words may hold the question', () => {
    const about = `The party is in May. ${'Forty neighbours come. '.repeat(20)}Where do we go when it rains?`;
    expect(saidOnce(TITLE, { about, need: 'Pick a hall.' }).needStands).toBe(true);
    expect(saidOnce('Pick a hall', { about, need: 'pick a hall.' }).needStands).toBe(true);
    expect(saidOnce(TITLE, { about }).needStands).toBe(false);
    expect(saidOnce(TITLE, { about, need: ' ' }).needStands).toBe(false);
    // The need is only the beginning of the about words: those are drawn, and then whole.
    expect(saidOnce(TITLE, { about, need: 'The party is in May.' })).toMatchObject({
      about,
      need: 'The party is in May.',
      needStands: false,
    });
  });

  it('never leaves out two parts for each other: the ask stays where the about part has the same words', () => {
    const once = saidOnce(TITLE, { about: 'Pick a day.', need: 'Pick a day.' });
    expect([once.about, once.need]).toEqual([undefined, 'Pick a day.']);
  });
});

it('an ask whose about part opens what is asked of him still says it once', () => {
  expect(aboutOf({ title: 'Photos', why: 'Where to?', howToResolve: 'Where to?\n\nPick one.' })).toBeUndefined();
});
