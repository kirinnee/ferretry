import { expect, test } from 'bun:test';
import { deliveryText } from '../../../../daemon/lib/delivery-text.ts';

test('an approval tells the ferret what the owner said, with its reference and title', () => {
  expect(deliveryText('^A12', 'Ship it?', { effect: 'approve' })).toBe('The owner answered ^A12 (Ship it?): approve');
});

test('a choice, a text and a form value each join the message on their own line', () => {
  const text = deliveryText('^A3', 'Pick', {
    effect: 'choose',
    choice: 'Blue',
    text: 'because',
    values: { name: 'Ada' },
  });
  expect(text).toBe('The owner answered ^A3 (Pick): chose\nBlue\nbecause\nname: Ada');
});

test('a dismissal says no answer is needed, and keeps any words', () => {
  expect(deliveryText('^A4', 'Old', { effect: 'dismiss' })).toBe('The owner dismissed ^A4 (Old); no answer is needed.');
  expect(deliveryText('^A4', 'Old', { effect: 'dismiss', text: 'answered in chat' })).toBe(
    'The owner dismissed ^A4 (Old); no answer is needed.\nanswered in chat',
  );
});
