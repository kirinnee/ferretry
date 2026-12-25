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
  });

  test('a rule never runs over a sentence end, a line break or a semicolon', () => {
    expect(ownerSaidIt('use pnpm not. bun', ['use pnpm. not bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['use pnpm. not bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['use pnpm\nnot bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm; not bun', ['use pnpm; not bun'])).toBe(false);
    expect(ownerSaidIt('use pnpm not bun', ['Hello.\nuse pnpm not bun\nthanks'])).toBe(true);
  });
});
