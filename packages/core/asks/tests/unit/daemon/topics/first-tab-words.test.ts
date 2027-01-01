import { describe, expect, test } from 'bun:test';
import { WRITING_GUIDE } from '../../../../cli/lib/guide.ts';
import { FIRST_TAB_WORDS, firstTabProblem, wordsRead } from '../../../../daemon/lib/topics/first-tab-words.ts';

const words = (count: number): string => Array.from({ length: count }, () => 'boat').join(' ');

describe('the first tab of an item is short', () => {
  test('about 80 words, and a few over are let through', () => {
    expect(firstTabProblem({ now: words(90) })).toBeUndefined();
    expect(firstTabProblem({ now: `${words(80)}\n\n${words(11)}` })).toBe(
      'now has 91 words: about 80 are read well. Keep what they need to answer now, and put the rest in a tab',
    );
  });

  test('counts what is read: not the owner’s quoted words, the address of a link, or a mark that stands alone', () => {
    expect(wordsRead(`> ${words(200)}\n\nBus 12, every 20 minutes.`)).toBe(5);
    expect(wordsRead('The prices are in [the March sheet](https://example.com/a-very-long-one).')).toBe(7);
    expect(wordsRead('- one\n- two — three')).toBe(3);
    // A sign in the middle of a line is no quote.
    expect(wordsRead('it is > 5 now')).toBe(4);
  });

  test('the line that says what was asked is not counted while it is short; a long one counts whole', () => {
    expect(wordsRead('Bus 12, every 20 minutes.\n\nYou asked ^A3: how does the bus go?')).toBe(5);
    const long = `You asked: ${words(15)}`;
    expect(wordsRead(`Bus 12.\n\n${long}`)).toBe(2 + 17);
    expect(wordsRead('Bus 12.\n\nYou asked for a price. Pick one.')).toBe(2 + 7);
  });

  test('two letters of a script without spaces are about one word', () => {
    expect(wordsRead('船は正午に出ます。')).toBe(4);
    expect(wordsRead('The 船 leaves')).toBe(3);
  });

  test('the guide says the same number', () => {
    expect(WRITING_GUIDE).toContain(`about ${String(FIRST_TAB_WORDS)} words`);
  });
});
