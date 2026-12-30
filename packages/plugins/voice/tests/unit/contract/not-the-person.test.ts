import { expect, test } from 'bun:test';
import { aboutItemText, deliveryText } from '@ferretry/core-asks/contract/v2';
import { isPersonsRow, notThePersonsWords } from '../../../contract/not-the-person.ts';

const item = {
  id: 'A12',
  title: 'Clean up',
  questions: [{ question: 'Delete every old branch today?', choices: [{ id: 'yes', label: 'Yes' }] }],
};

test('an answer and words about an item are Ferretry\'s relay, never the person\'s own row, with the ferret\'s question in them or not', () => {
  const answered = deliveryText('^A12', 'Clean up', { effect: 'choose', choice: 'yes', text: 'sure' }, 'host', undefined, undefined, undefined, item);
  const about = aboutItemText(item, 'the front row looks dry', { needsPress: true });
  for (const text of [answered, about, 'The owner wrote about ^A12 (Clean up):\nwords'])
    expect([text.split('\n')[0], notThePersonsWords(text)]).toEqual([text.split('\n')[0], true]);
  expect(isPersonsRow({ kind: 'user', text: about })).toBe(false);
  expect(isPersonsRow({ kind: 'user', text: 'Please stop, I am talking' })).toBe(true);
});
