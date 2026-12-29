/** The one function every reader gets an item's words from: an item of today as it was written, one of before with every word it had. */
import { describe, expect, test } from 'bun:test';
import { itemWords, MAX_OVERVIEW_TEXT, needOf, paragraphs } from '../../../contract/v2/index.ts';

describe('the words of an item', () => {
  test('one of today: its lines, its text, and the last paragraph as what is needed', () => {
    const overview = [{ label: 'You wanted', text: 'A gate' }];
    const page = { overview, leftOut: ['tabs'] };
    expect(itemWords({ premise: 'A gate', whereWeAre: 'It is bare.\n\nPick one.', page })).toEqual({
      overview,
      now: 'It is bare.\n\nPick one.',
      need: 'Pick one.',
    });
  });

  test('one of before: every part stands in Now, in one order, and what is needed is its own', () => {
    const page = { leftOut: ['tabs'], need: 'Pick a colour.', basis: 'It was measured.', around: 'The fence is new.' };
    expect(itemWords({ premise: 'A calm gate.', whereWeAre: 'It is bare.', page })).toEqual({
      overview: [{ label: 'You wanted', text: 'A calm gate.' }],
      now: 'The fence is new.\n\nIt is bare.\n\nBased on: It was measured.\n\nPick a colour.',
      need: 'Pick a colour.',
    });
    expect(itemWords({ premise: 'x', whereWeAre: 'y', page: { ...page, idea: true } }).overview[0]?.label).toBe(
      'My idea',
    );
  });

  test('a need written with a blank at its end is the words that stand in Now, so nobody says it twice', () => {
    const { now, need } = itemWords({
      premise: 'x',
      whereWeAre: 'It is bare.',
      page: { leftOut: [], need: 'Pick one.\n' },
    });
    expect(need).toBe('Pick one.');
    expect(now).toEndWith(need ?? 'none');
    expect(itemWords({ premise: 'x', whereWeAre: 'y', page: { leftOut: [], need: ' ' } })).not.toHaveProperty('need');
  });

  test('a need that was left out is none, whatever the last paragraph says', () => {
    const page = { leftOut: ['need', 'tabs'], basis: 'It was measured.' };
    const words = itemWords({ premise: 'A gate.', whereWeAre: 'It is bare.', page });
    expect(words.now).toBe('It is bare.\n\nBased on: It was measured.');
    expect(words.need).toBeUndefined();
  });

  test('the stand-in words of a part that was left out are not said', () => {
    const page = { leftOut: ['about', 'where', 'tabs'], need: 'Open the shed.' };
    expect(itemWords({ premise: 'Open the shed.', whereWeAre: 'Open the shed.', page })).toEqual({
      overview: [],
      now: 'Open the shed.',
      need: 'Open the shed.',
    });
  });

  test('a long wish is one line over the tabs and stands whole in Now', () => {
    const premise = `${'The gate keeps the dog in. '.repeat(12)}End.`;
    const { overview, now } = itemWords({ premise, whereWeAre: 'Bare.', page: { leftOut: [] } });
    expect(overview[0]?.text.length).toBeLessThanOrEqual(MAX_OVERVIEW_TEXT);
    expect(overview[0]?.text).toEndWith('…');
    expect(now).toBe(`${premise}\n\nBare.`);
  });

  test('one with no page (a part of the program raised it): what it is about, and all its words', () => {
    expect(itemWords({ premise: 'A login is full.', whereWeAre: 'It waits.', context: 'Until nine.' })).toEqual({
      overview: [{ label: 'About', text: 'A login is full.' }],
      now: 'It waits.\n\nUntil nine.',
    });
  });

  test('a fence is one paragraph, and no list, table, quote or drawing says what is needed', () => {
    const fence = '```\none\n\ntwo\n```';
    expect(paragraphs(`a\n\n\n${fence}\n\nb`)).toEqual(['a', fence, 'b']);
    for (const last of [fence, '- a\n- b', '1. a', '> a', '| a |', '# a'])
      expect(needOf(`x\n\n${last}`)).toBeUndefined();
    expect(needOf('x\n\nPick one.')).toBe('Pick one.');
    expect(needOf('')).toBeUndefined();
  });
});
