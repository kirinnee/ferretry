import { describe, expect, it } from 'bun:test';
import { DEFAULT_HOW_TO_RESOLVE } from '@ferretry/core-asks/contract/v2';
import {
  aboutOf,
  backgroundOf,
  ferretSaysOf,
  isLong,
  isLinksTab,
  isWhereTab,
  joinTabs,
  needOf,
  plainTitle,
  quotesPart,
  recommendedOf,
  sectionQuote,
} from '../../../app/lib/ask-view.ts';

it('draws a title as plain words', () => {
  expect(plainTitle('Name for `recipe-book`')).toBe('Name for recipe-book');
});

describe('quotesPart', () => {
  it('reads the ferret\u2019s words of a result card, named after the ferret, and nothing from another text', () => {
    expect(ferretSaysOf('Nova says: The old rows are deleted.')).toEqual({
      name: 'Nova',
      words: 'The old rows are deleted.',
    });
    expect(ferretSaysOf('Nova says:\n\n- One.\n- Two.')).toEqual({ name: 'Nova', words: '- One.\n- Two.' });
    expect(ferretSaysOf('Nova says:')).toBeUndefined();
    expect(ferretSaysOf('A plain background about what Nova says: nothing')).toBeUndefined();
    expect(ferretSaysOf('')).toBeUndefined();
  });

  it('knows a question about a part by the quote Ask writes', () => {
    expect(quotesPart('Hello\n\n> Background: old\n\nwhy?')).toBe(true);
    expect(quotesPart('a > b')).toBe(false);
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

  it('leaves out the stock "answer this item", which says nothing about this ask, and what a notice says to do', () => {
    expect(needOf({ type: 'task', howToResolve: DEFAULT_HOW_TO_RESOLVE })).toBeUndefined();
    expect(needOf({ type: 'task', howToResolve: undefined })).toBeUndefined();
    expect(needOf({ type: 'notice', howToResolve: 'Read it.' })).toBeUndefined();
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
    expect(isLong('x'.repeat(241))).toBe(true);
    expect(isLong('a\n'.repeat(9))).toBe(true);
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
