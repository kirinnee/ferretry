import { describe, expect, test } from 'bun:test';
import { ownerSaidIt } from '../../../daemon/lib/rules/source.ts';

describe('ownerSaidIt: the words stand whole, in a row, in one message the owner sent', () => {
  const said = ['Please stop asking me before small fixes, thanks.', 'Always use “metric” units, not imperial.'];

  test('a sentence word for word, with other case, spaces, quote marks and edge punctuation, is found', () => {
    expect(ownerSaidIt('stop asking me before small fixes', said)).toBe(true);
    expect(ownerSaidIt('  STOP   asking me  before small FIXES! ', said)).toBe(true);
    expect(ownerSaidIt('always use metric units', said)).toBe(true);
    expect(ownerSaidIt("Always use 'metric' units", said)).toBe(true);
  });

  test('a paraphrase, a reordering, fewer than three words, a cut with dots, a join of two messages, and no messages are not', () => {
    expect(ownerSaidIt('do not ask me before small fixes', said)).toBe(false);
    expect(ownerSaidIt('small fixes before asking me stop', said)).toBe(false);
    expect(ownerSaidIt('stop asking', said)).toBe(false);
    expect(ownerSaidIt('stop asking me ... small fixes', said)).toBe(false);
    expect(ownerSaidIt('stop asking me before small fixes / always use metric units', said)).toBe(false);
    expect(ownerSaidIt('stop asking me before small fixes', [])).toBe(false);
  });

  test('whole words only: a word that merely contains the rule does not match', () => {
    expect(ownerSaidIt('stop asking me', ['nonstop asking mechanism'])).toBe(false);
  });
});
