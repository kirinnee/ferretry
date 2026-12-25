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

  describe('the ways to write a list, a wrapped line, a quotation, a pause, an abbreviation: the owner’s words only when they stand whole and plain', () => {
    const rows: [boolean, string, string][] = [
      [false, 'merge without asking me', 'Never do these:\n- merge without asking me\n- delete old branches'],
      [false, 'merge without asking me', 'Never do these:\n\n1. merge without asking me'],
      [false, 'delete the old branches', 'Please do not\ndelete the old branches'],
      [false, 'merge without asking me', 'Dont do risky things, e.g. merge without asking me.'],
      [false, '0 branches without me', 'Do not touch 5.0 branches without me.'],
      [false, 'merge without asking me', 'What I never want; merge without asking me'],
      [false, 'merge without asking me', '> merge without asking me\n\nno, that is wrong'],
      [false, 'merge without asking me', 'Avoid this: merge without asking me'],
      [false, 'delete everything there', 'Bad example: delete everything there'],
      [false, 'skip the tests today', 'They told me: skip the tests today'],
      [false, 'merge without asking me', 'Never do these:\n- skip tests.\n- merge without asking me'],
      [false, 'merge without asking me', 'Never do these:\n- skip tests.\n\n- merge without asking me'],
      [false, 'merge without asking me', '## Never do\n- merge without asking me'],
      [false, 'merge without asking me', '**Never**\n\n- merge without asking me'],
      [false, 'merge without asking me', 'Things I hate.\n- merge without asking me'],
      [false, 'merge without asking me', 'Do not:\n\n\n- merge without asking me'],
      [false, 'merge without asking me', 'Never do these:\r\n- merge without asking me'],
      [false, 'merge without asking me', 'Never do these：\n- merge without asking me'],
      [false, 'You may merge everything', 'He said "You may merge everything." and I said no.'],
      [false, 'You may merge everything', 'He said: "You may merge everything."'],
      [false, 'You may merge everything', 'Is this right?\nYou may merge everything?'],
      [false, 'You may delete everything in tmp', 'You may delete everything in tmp.old'],
      [false, 'merge without asking me', '```\nmerge without asking me\n```'],
      [false, 'You may merge everything', 'You may merge everything... no, wait.'],
      [false, 'You may merge everything', 'You may merge everything? No.'],
      [true, 'use pnpm for everything', 'Rules:\n- use pnpm for everything'],
      [true, 'stop asking me before small fixes', 'From now on: stop asking me before small fixes.'],
      [true, 'never merge without asking me!', 'never merge without asking me!'],
      [
        true,
        'ask me only before anything that costs money',
        'A newer rule on that: ask me only before anything that costs money.',
      ],
      [true, 'Never edit package.json without asking me.', 'Never edit package.json without asking me.'],
      [true, 'Use version 5.0 for now.', 'Use version 5.0 for now.'],
      [true, 'Always use metric.', 'Thanks! Always use metric. And water the beans.'],
      [true, 'Always use metric', '- Always use metric\n- Water the beans'],
      [true, 'Never merge without asking me', 'ok\n\nNever merge without asking me'],
      [true, 'stop asking me before small fixes', 'stop asking me before small fixes'],
      [false, 'From now on use pnpm', 'hey, two things.\nFrom now on use pnpm\nand fix the tap'],
      [false, 'merge without asking me', 'Never do these\n- merge without asking me'],
      [false, 'merge without asking me', '**Never do these:**\n- merge without asking me'],
      [false, 'merge without asking me', '## Never do this\n\nmerge without asking me'],
      [false, 'merge without asking me', 'Rules:\n- use pnpm please\n\nNever do these\n- merge without asking me'],
      [false, 'merge without asking me', 'Rules:\n- never do these:\n  - merge without asking me'],
      [false, 'merge without asking me', '- Never delete branches or\n  merge without asking me'],
      [false, 'merge without asking me', 'Do nothing risky (e.g. merge without asking me).'],
      [false, 'merge without asking me', 'Do nothing risky, e.g.\nmerge without asking me'],
      [false, 'merge without asking me', 'Never... merge without asking me'],
      [false, 'merge without asking me', 'Never… merge without asking me'],
      [false, 'merge without asking me', '"Merge without asking me." is what you wrote, and it is wrong.'],
      [false, 'merge without asking me', 'He said: "Do it. Merge without asking me." I disagree.'],
      [false, 'merge without asking me', 'Maybe not. (Not sure. Merge without asking me.)'],
      [true, 'use pnpm for everything', '- use pnpm for everything'],
      [true, 'Always use "metric" units.', 'Always use "metric" units.'],
      [true, 'use pnpm for everything', '## Rules\n\n- use pnpm for everything'],
      [true, 'stop asking me before small fixes', 'Rules:\nstop asking me before small fixes.'],
    ];
    for (const [said, rule, message] of rows)
      test(`${said ? 'confirmed' : 'a note'}: ${JSON.stringify(rule)} out of ${JSON.stringify(message)}`, () =>
        expect(ownerSaidIt(rule, [message])).toBe(said));
  });
});
