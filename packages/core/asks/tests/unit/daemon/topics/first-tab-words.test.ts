import { describe, expect, test } from 'bun:test';
import { WRITING_GUIDE } from '../../../../cli/lib/guide.ts';
import { FIRST_TAB_WORDS, firstTabProblem, wordsRead } from '../../../../daemon/lib/topics/first-tab-words.ts';

const words = (count: number): string => Array.from({ length: count }, () => 'boat').join(' ');

describe('the first tab of an item is short', () => {
  test('its four parts together, and a few words over are let through', () => {
    const item = { context: words(40), about: words(15), where: words(20), need: words(15) };
    expect(firstTabProblem(item)).toBeUndefined();
    expect(firstTabProblem({ ...item, need: words(16) })).toBe(
      'the first tab has 91 words (context 40, about 15, where 20, need 16) and holds about 80: keep what they need to answer now, put the rest in a tab, and leave out about or where (not-needed) when the question is clear without it',
    );
  });

  test('a part that is left out has no words and is not named', () => {
    const left = { context: undefined, about: 'not-needed', where: words(90), need: 'not-needed' };
    expect(firstTabProblem(left)).toBeUndefined();
    expect(firstTabProblem({ ...left, where: words(95) })).toContain('has 95 words (where 95) and');
  });

  test('counts what is read: not the owner’s quoted words, the address of a link, or a mark that stands alone', () => {
    expect(wordsRead(`> ${words(200)}\n\nBus 12, every 20 minutes.`)).toBe(5);
    expect(wordsRead('The prices are in [the March sheet](https://example.com/a-very-long-one).')).toBe(7);
    expect(wordsRead('- one\n- two — three')).toBe(3);
    // A sign in the middle of a line is no quote.
    expect(wordsRead('it is > 5 now')).toBe(4);
  });

  test('two letters of a script without spaces are about one word', () => {
    expect(wordsRead('船は正午に出ます。')).toBe(4);
    expect(wordsRead('The 船 leaves')).toBe(3);
  });

  test('the guide says the same number', () => {
    expect(WRITING_GUIDE).toContain(`together about ${String(FIRST_TAB_WORDS)} words`);
  });
});
