import { describe, expect, test } from 'bun:test';
import { WRITING_GUIDE } from '../../../../cli/lib/guide.ts';
import {
  FIRST_TAB_WORDS,
  firstTabProblem,
  linesProblem,
  wordsRead,
} from '../../../../daemon/lib/topics/first-tab-words.ts';

const words = (count: number): string => Array.from({ length: count }, () => 'boat').join(' ');

describe('the first tab of an item is short', () => {
  test('about 80 words, and a few over are let through', () => {
    expect(firstTabProblem({ now: words(90) })).toBeUndefined();
    expect(firstTabProblem({ now: `${words(80)}\n\n${words(11)}` })).toBe(
      'now has 91 words and holds about 80: keep what they need to answer now, and put the rest in a tab',
    );
  });

  test('counts what is read: not the owner’s quoted words, the address of a link, or a mark that stands alone', () => {
    expect(wordsRead(`> ${words(200)}\n\nBus 12, every 20 minutes.`)).toBe(5);
    expect(wordsRead('The prices are in [the March sheet](https://example.com/a-very-long-one).')).toBe(7);
    expect(wordsRead('- one\n- two — three')).toBe(3);
    // A sign in the middle of a line is no quote.
    expect(wordsRead('it is > 5 now')).toBe(4);
  });

  test('an item says its lines, and none of them holds words no page shows', () => {
    const line = { label: 'Now', text: 'It shuts' };
    expect(linesProblem({ overview: [line] })).toBeUndefined();
    expect(linesProblem({ overview: undefined })).toBe('overview is 1 to 3 lines of {label, text}');
    expect(linesProblem({ overview: [line, { ...line, more: 'shut it' }] })).toContain('no page shows its `more` yet');
  });

  test('a line is as short as the pages of today have room for', () => {
    const says = (label: string, text: string) => linesProblem({ overview: [{ label, text }] });
    expect(says('x'.repeat(16), 'y'.repeat(90))).toBeUndefined();
    expect(says('x'.repeat(17), 'y')).toContain('up to 16 characters');
    expect(says('x', 'y'.repeat(91))).toContain('up to 90');
  });

  test('two letters of a script without spaces are about one word', () => {
    expect(wordsRead('船は正午に出ます。')).toBe(4);
    expect(wordsRead('The 船 leaves')).toBe(3);
  });

  test('the guide says the same number', () => {
    expect(WRITING_GUIDE).toContain(`about ${String(FIRST_TAB_WORDS)} words`);
  });
});
