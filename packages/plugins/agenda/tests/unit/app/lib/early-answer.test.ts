import { expect, test } from 'bun:test';
import { earlyAnswer } from '../../../../app/lib/early-answer.ts';

const item = { id: 'A12', title: 'Ship it?', from: 'f-lead' };
const round = (rounds: number) =>
  ({
    action: {
      type: 'choice',
      options: [
        { id: 'now', label: 'Ship now' },
        { id: 'monday', label: 'Ship Monday' },
      ],
    },
    agenda: { rounds: Array.from({ length: rounds }, () => ({})) },
  }) as never;

test("a pick on a ferret's item is a card under the id of the real delivery, with the daemon's own words", async () => {
  const card = await earlyAnswer(item, round(3), { type: 'choice', choice: 'now' });
  expect(card?.sendId).toBe('deliver:an_49ad09a06adfc548f00ca6ea');
  expect(card?.ferretId).toBe('f-lead');
  expect(card?.message).toBe('The owner answered ^A12 (Ship it?): chose\nShip now (now)');
});

test('words that go with the pick go into the card', async () => {
  const card = await earlyAnswer(item, round(1), { type: 'choice', choice: 'monday', text: 'after lunch' });
  expect(card?.message).toBe('The owner answered ^A12 (Ship it?): chose\nShip Monday (monday)\nafter lunch');
});

test('no card where none will come: a Got it, words, a form, later; an item no ferret raised; no title', async () => {
  for (const reply of [
    { type: 'got-it' },
    { type: 'got-it', text: 'seen' },
    { type: 'words', text: 'hello' },
    { type: 'later' },
    { type: 'form', values: { a: 'b' } },
  ] as const)
    expect(await earlyAnswer(item, round(1), reply)).toBeUndefined();
  expect(await earlyAnswer({ ...item, from: undefined }, round(1), { type: 'choice', choice: 'now' })).toBeUndefined();
  expect(await earlyAnswer({ id: 'A12', from: 'f-lead' }, round(1), { type: 'choice', choice: 'now' })).toBeUndefined();
});

test('a page without SHA-256 gets no card, and never a guessed one', async () => {
  expect(await earlyAnswer(item, round(1), { type: 'choice', choice: 'now' }, null)).toBeUndefined();
});
