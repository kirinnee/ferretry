import { expect, test } from 'bun:test';
import { parsePeerEnvelope } from '../../../contract/cleanup/plumbing.ts';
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

test('a script’s message, which nobody typed, is not the person’s, and its words are read without the line in front', () => {
  for (const words of [' The build is green.', '\nThe build is green.\nAll 12 parts.']) {
    const text = `[automatic message · from a script of nova · not typed by the owner]${words}`;
    expect(notThePersonsWords(text)).toBe(true);
    expect(parsePeerEnvelope(text)).toEqual({ body: words.slice(1) });
  }
});
