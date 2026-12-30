import { expect, test } from 'bun:test';
import { isPersonsRow, notThePersonsWords } from '../../../contract/not-the-person.ts';

// The texts Asks writes for a reply, as plain words (a plugin's tests do not import another half's contract).
const ANSWERED =
  'The owner answered ^A12 (Clean up): chose\nyes\nsure\n\nWhat you asked: Delete every old branch today?\nThe choices: Yes (picked)';
const ABOUT =
  'The owner wrote about ^A12 (Clean up):\nthe front row looks dry\n\nWhat you asked: Delete every old branch today?\nThe choices: Yes\nNothing was answered: only a press on the item counts.';

test("an answer and words about an item are Ferretry's relay, never the person's own row, with the ferret's question in them or not", () => {
  for (const text of [ANSWERED, ABOUT, 'The owner wrote about ^A12 (Clean up):\nwords']) {
    expect([text.split('\n')[0], notThePersonsWords(text)]).toEqual([text.split('\n')[0], true]);
    expect(isPersonsRow({ kind: 'user', text })).toBe(false);
  }
  expect(isPersonsRow({ kind: 'user', text: 'Please stop, I am talking' })).toBe(true);
});
