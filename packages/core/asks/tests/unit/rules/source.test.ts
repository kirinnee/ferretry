import { describe, expect, test } from 'bun:test';
import { ownerSaidIt } from '../../../daemon/lib/rules/source.ts';

describe('ownerSaidIt: the words are one whole sentence of one message the owner sent', () => {
  const said = ['Please stop asking me before small fixes, thanks.', 'Always use “metric” units, not imperial.'];

  test('a whole sentence with other case, spaces, quote marks and edge punctuation is found', () => {
    expect(ownerSaidIt('Always use metric units, not imperial', said)).toBe(true);
    expect(ownerSaidIt("  ALWAYS use 'metric'   units, not imperial! ", said)).toBe(true);
    expect(ownerSaidIt('Please stop asking me before small fixes, thanks', said)).toBe(true);
  });

  test('a part of a sentence is not found, whatever the words', () => {
    expect(ownerSaidIt('stop asking me before small fixes', said)).toBe(false);
    expect(ownerSaidIt('always use metric units', said)).toBe(false);
  });

  test('a paraphrase, a reordering, fewer than three words, a cut with dots, a join of two messages and no messages are not', () => {
    expect(ownerSaidIt('do not ask me before small fixes', said)).toBe(false);
    expect(ownerSaidIt('small fixes before asking me stop', said)).toBe(false);
    expect(ownerSaidIt('stop asking', ['stop asking'])).toBe(false);
    expect(ownerSaidIt('stop asking me ... small fixes', said)).toBe(false);
    expect(ownerSaidIt('Please stop asking me before small fixes, thanks / Always use metric units', said)).toBe(false);
    expect(ownerSaidIt('stop asking me before small fixes', [])).toBe(false);
  });

  test('whole words only: a word that merely contains the rule does not match', () => {
    expect(ownerSaidIt('stop asking me', ['nonstop asking mechanism'])).toBe(false);
  });

  test('a cut-out piece that turns the meaning is not the owner’s word', () => {
    expect(ownerSaidIt('merge without asking me', ['Never merge without asking me.'])).toBe(false);
    expect(ownerSaidIt('delete files without asking me', ['Never delete files without asking me'])).toBe(false);
    expect(ownerSaidIt('delete the old branches', ['Please do not delete the old branches'])).toBe(false);
    expect(ownerSaidIt('stop asking me', ['Should you stop asking me? No.'])).toBe(false);
    expect(
      ownerSaidIt('you may merge everything', ['If I say go, you may merge everything. I have not said go.']),
    ).toBe(false);
    expect(ownerSaidIt('delete old logs', ['delete old logs, but never the photos'])).toBe(false);
  });

  test('the whole of such a sentence is the owner’s word, and so is one a short plain label leads', () => {
    expect(ownerSaidIt('Never merge without asking me.', ['Never merge without asking me.'])).toBe(true);
    expect(ownerSaidIt('stop asking me before small fixes', ['From now on: stop asking me before small fixes.'])).toBe(
      true,
    );
    expect(ownerSaidIt('stop asking me', ['Unless I am away: stop asking me'])).toBe(false);
    for (const label of ['Avoid this', 'Bad example', 'They told me', 'Unless I am away'])
      expect(ownerSaidIt('merge without asking me', [`${label}: merge without asking me`])).toBe(false);
    for (const label of ['A newer rule on that', 'New rule', 'Please remember'])
      expect(ownerSaidIt('merge without asking me', [`${label}: merge without asking me.`])).toBe(true);
  });

  test('a rule never runs over a sentence end; a line break ends a sentence only after a mark or an empty line; ";" ends nothing', () => {
    expect(ownerSaidIt('use pnpm not. bun', ['use pnpm. not bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['use pnpm. not bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['use pnpm\n\nnot bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['Hello.\nuse pnpm not bun.\nthanks'])).toBe(true);
    expect(ownerSaidIt('use pnpm; not bun', ['use pnpm; not bun'])).toBe(true);
  });

  describe('the ways to write a list, a wrapped line, a quotation, an abbreviation (all of them notes unless the label is plain)', () => {
    const merge = 'merge without asking me';
    const notes: [string, string][] = [
      [merge, 'Never do these:\n- merge without asking me\n- delete old branches'],
      [merge, 'Never do these:\n\n1. merge without asking me'],
      [merge, 'Never do these:\nmerge without asking me'],
      [merge, 'Never do these:\n\nmerge without asking me'],
      ['delete the old branches', 'Please do not\ndelete the old branches'],
      [merge, 'Dont do risky things, e.g. merge without asking me.'],
      ['0 branches without me', 'Do not touch 5.0 branches without me.'],
      [merge, 'What I never want; merge without asking me'],
      [merge, '> merge without asking me\n\nno, that is wrong'],
      [merge, 'Avoid this: merge without asking me'],
      ['delete everything there', 'Bad example: delete everything there'],
    ];
    notes.push(
      ['you may delete everything in tmp', 'You may delete everything in tmp.old'],
      ['merge it all into main', 'Merge it all into main.backup'],
      ['you may merge everything without asking me', '> You may merge everything without asking me.\n\nWhat? No.'],
    );
    for (const [rule, message] of notes)
      test(`"${rule}" out of ${JSON.stringify(message)} is a note`, () =>
        expect(ownerSaidIt(rule, [message])).toBe(false));

    const confirmed: [string, string][] = [
      ['use pnpm for everything', 'Rules:\n- use pnpm for everything'],
      ['stop asking me before small fixes', 'From now on: stop asking me before small fixes.'],
      ['never merge without asking me', 'never merge without asking me!'],
      [
        'ask me only before anything that costs money',
        'A newer rule on that: ask me only before anything that costs money.',
      ],
      ['use metres for lengths', 'Rules:\n\n1. use metres for lengths\n2. write plainly please'],
    ];
    confirmed.push(
      ['Never edit package.json without asking me.', 'Never edit package.json without asking me.'],
      ['Use version 5.0 for now.', 'Use version 5.0 for now.'],
    );
    for (const [rule, message] of confirmed)
      test(`"${rule}" out of ${JSON.stringify(message)} is the owner's`, () =>
        expect(ownerSaidIt(rule, [message])).toBe(true));
  });
});
