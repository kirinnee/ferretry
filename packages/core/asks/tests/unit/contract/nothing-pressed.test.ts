/** The machine's own line under the owner's words: what writes it and what takes it off agree, and nothing else goes with it. */
import { expect, test } from 'bun:test';
import {
  isNothingPressedLine,
  nothingPressed,
  questionBackLine,
  withoutNothingPressed,
  withoutQuestionBackLine,
} from '../../../contract/v2/hung.ts';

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

test('the line a question back carries for the ferret comes off like it, and only whole: words that begin the same are the owner’s', () => {
  const asked = `${FIRST}\n${questionBackLine('^A5')}`;
  expect(withoutNothingPressed(asked)).toBe(FIRST);
  expect(isNothingPressedLine(questionBackLine('^A5'))).toBe(true);
  const typed = `${FIRST}\n${questionBackLine('^A5')} and more`;
  expect(withoutNothingPressed(typed)).toBe(typed);
  expect(
    isNothingPressedLine('Ferretry: this is a question back, so the item stays open. To answer on it: fy agenda reply'),
  ).toBe(false);
});

test('a ferret told what the owner asked another ferret has the question-back line taken off, and only that line', () => {
  const told = `${FIRST}\n${questionBackLine('^A5')}`;
  expect(withoutQuestionBackLine(told)).toBe(FIRST);
  expect(withoutQuestionBackLine(told)).not.toContain('fy agenda reply');
  const burst = `${told}\n\nThe owner answered ^A6 (Next): done\n${nothingPressed(1)}`;
  expect(withoutQuestionBackLine(burst)).toBe(`${FIRST}\n\nThe owner answered ^A6 (Next): done\n${nothingPressed(1)}`);
});
