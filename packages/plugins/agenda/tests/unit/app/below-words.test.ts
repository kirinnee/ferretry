import { expect, it } from 'bun:test';
import { belowWords } from '../../../app/lib/below-words.ts';

it.each([
  [0, 0, undefined],
  [0, 2, undefined],
  [1, 1, 'Answer below'],
  [2, 2, '2 answers below'],
  [1, 2, '1 more below'],
  [2, 5, '2 more below'],
])('%p of %p answers under the screen says %p', (below, all, words) => {
  expect(belowWords(below, all)).toBe(words);
});
