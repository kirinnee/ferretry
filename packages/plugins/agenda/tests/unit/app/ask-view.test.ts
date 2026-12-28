import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_HOW_TO_RESOLVE,
  NOTICE_OLD_OPEN_CLEARS,
  NOTICE_ONLY_TO_READ,
  NOTICE_READ_THEN_GOT_IT,
} from '@ferretry/core-asks/contract/v2';
import { sourcedQuote } from '@ferretry/app';
import {
  aboutOf,
  backgroundOf,
  isLong,
  isLinksTab,
  isWhereTab,
  joinTabs,
  needOf,
  plainTitle,
  quotesPart,
  saidOnce,
  recommendedOf,
  sectionQuote,
} from '../../../app/lib/ask-view.ts';

it('draws a title as plain words', () => {
  expect(plainTitle('Name for `recipe-book`')).toBe('Name for recipe-book');
});

describe('quotesPart', () => {
  it('knows a question about a part by the quote Ask writes', () => {
    expect(quotesPart('Hello\n\n> Background: old\n\nwhy?')).toBe(true);
    expect(quotesPart('a > b')).toBe(false);
  });

  it('knows marked words by the quote the Quote button writes, also when every line starts with spaces or a tab', () => {
    for (const marked of [
      'the bench',
      '    const a = 1;',
      '\tconst a = 1;',
      '  if (a) {\n    b();\n  }',
      '\n    after an empty line',
    ])
      expect(quotesPart(`${sourcedQuote(marked, { token: '^A1' })}\n\nWhy is this 1?`)).toBe(true);
    for (const own of ['Use 1.', '>5 people', '> ', '>', 'a >  b']) expect(quotesPart(own)).toBe(false);
  });
});

describe('the tabs of an ask', () => {
  it('joins the rows of one long tab, keeps the order and leaves out an empty one', () => {
    expect(
      joinTabs([
        { tab: 'Where we are', body: 'one ', offset: 0 },
        { tab: 'Where we are', body: 'two', offset: 4 },
        { tab: 'Empty', body: '  ' },
        { tab: 'Numbers', body: '3' },
      ]),
    ).toEqual([
      { name: 'Where we are', body: 'one two' },
      { name: 'Numbers', body: '3' },
    ]);
  });

  it('knows the tab that says where things stand, by both of its names', () => {
    const names = ['Where we are', 'where we are now', 'Full picture'];
    expect(names.map(name => isWhereTab({ name, body: 'x' }))).toEqual([true, true, false]);
  });

  it('knows the tab of the links the text does not hold', () => {
    expect(['Links', ' links ', 'Links we had'].map(name => isLinksTab({ name, body: 'x' }))).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('the words of an ask', () => {
  it('says what it is about only when that is not the title again', () => {
    expect(aboutOf({ title: 'Pick a place', why: 'pick  a place ' })).toBeUndefined();
    expect(aboutOf({ title: 'Pick a place', why: '' })).toBeUndefined();
    expect(aboutOf({ title: 'Photos', why: 'Where to?', howToResolve: 'Where to?\n\nPick one.' })).toBeUndefined();
    expect(aboutOf({ title: 'Pick a place', why: 'The disk is full.' })).toBe('The disk is full.');
  });

  it('never draws another plugin’s data as background', () => {
    expect(backgroundOf('{"server":"notes"}')).toBeUndefined();
    expect(backgroundOf('[1,2]')).toBeUndefined();
    expect(backgroundOf('[draft] still open')).toBe('[draft] still open');
    expect(backgroundOf('  ')).toBeUndefined();
    expect(backgroundOf(undefined)).toBeUndefined();
  });

  it('leaves out the stock sentences, which say nothing about this ask; a notice that says what to do keeps its words', () => {
    expect(needOf({ type: 'task', howToResolve: DEFAULT_HOW_TO_RESOLVE })).toBeUndefined();
    expect(needOf({ type: 'task', howToResolve: undefined })).toBeUndefined();
    expect(needOf({ type: 'notice', howToResolve: NOTICE_READ_THEN_GOT_IT })).toBeUndefined();
    expect(needOf({ type: 'notice', howToResolve: NOTICE_ONLY_TO_READ })).toBeUndefined();
    expect(needOf({ type: 'notice', howToResolve: NOTICE_OLD_OPEN_CLEARS })).toBeUndefined();
    expect(needOf({ type: 'notice', howToResolve: 'Sign in again on Settings, then press Got it.' })).toBe(
      'Sign in again on Settings, then press Got it.',
    );
    expect(needOf({ type: 'task', howToResolve: ' Pick one. ' })).toBe('Pick one.');
  });

  it('marks the answer the writer names, and never invents a recommendation', () => {
    expect(recommendedOf('Home server — it is free', ['Cloud', 'Home server'])).toEqual({
      label: 'Home server',
      why: 'it is free',
    });
    expect(recommendedOf('Home server', ['Home server'])).toEqual({ label: 'Home server' });
    expect(recommendedOf('Keep both for a week', ['Home server'])).toEqual({ why: 'Keep both for a week' });
    expect(recommendedOf(undefined, ['Home server'])).toEqual({});
  });

  it('knows a long part by its length or its lines', () => {
    expect(isLong('short')).toBe(false);
    expect(isLong('x'.repeat(240))).toBe(false);
    expect(isLong('a\n'.repeat(9))).toBe(false);
    expect(isLong('x'.repeat(641))).toBe(true);
    expect(isLong('a\n'.repeat(17))).toBe(true);
  });

  it('quotes a part with its label, and a long one cut at a word', () => {
    expect(sectionQuote('Where we are', ' All counted. ')).toBe('Where we are: All counted.');
    const long = sectionQuote('Background', 'word '.repeat(100));
    expect(long.endsWith('word…')).toBe(true);
    expect(long.length).toBeLessThan(110);
    // The marks of a list are not words of the quote.
    expect(sectionQuote('Where we are', '- **One**\n- two')).toBe('Where we are: One; two');
  });
});

describe('the ferret’s own idea', () => {
  it('keeps its part even when the words only repeat the title, the one place that says nobody asked for it', () => {
    const kept = saidOnce('Move the bench', { about: 'Move the bench', idea: true });
    expect(kept.about).toBe('Move the bench');
    expect(saidOnce('Move the bench', { about: 'Move the bench' }).about).toBeUndefined();
  });
});
