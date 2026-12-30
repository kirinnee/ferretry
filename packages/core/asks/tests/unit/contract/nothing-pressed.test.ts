/** The machine's own line under the owner's words: what writes it and what takes it off agree, and nothing else goes with it. */
import { expect, test } from 'bun:test';
import { nothingPressed, withoutNothingPressed } from '../../../contract/v2/hung.ts';

const FIRST = 'The owner answered ^A5 (Which bed first): chose\nFerns (ferns)\nthe front row';

test('it comes off the end of a text, for one yes that waits and for several', () => {
  for (const waiting of [1, 3]) expect(withoutNothingPressed(`${FIRST}\n${nothingPressed(waiting)}`)).toBe(FIRST);
});

test('it comes off as it was written before its end changed: a chat keeps such lines', () => {
  const before =
    'Ferretry: these words pressed no button. One yes still waits on this item, and rests until you write the item again: say there whether it still counts ("Please press Approve"), or take that tab off. After a day without a word from you it stands on the agenda by itself.';
  expect(withoutNothingPressed(`${FIRST}\n${before}`)).toBe(FIRST);
});

test('it comes off every reply of a burst, and the blank line between two stays', () => {
  const next = 'The owner answered ^A6 (Next): done';
  const burst = `${FIRST}\n${nothingPressed(1)}\n\n${next}\n${nothingPressed(2)}`;
  expect(withoutNothingPressed(burst)).toBe(`${FIRST}\n\n${next}`);
});

test('a text without it, and the words when they are the first line themselves, stay as they are', () => {
  expect(withoutNothingPressed(FIRST)).toBe(FIRST);
  expect(withoutNothingPressed(nothingPressed(1))).toBe(nothingPressed(1));
});

test('the same words typed by the owner in the middle of their own stay theirs', () => {
  const typed = `The owner answered ^A5 (Which bed first): clarify\nwhat does this mean?\n${nothingPressed(1)}\nand why?`;
  expect(withoutNothingPressed(typed)).toBe(typed);
  expect(withoutNothingPressed(`${typed}\n${nothingPressed(2)}`)).toBe(typed);
});
