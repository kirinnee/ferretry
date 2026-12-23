import { expect, test } from 'bun:test';
import { deliveryText } from '../../../../daemon/lib/delivery-text.ts';

test('an approval tells the ferret what the owner said, with its reference and title', () => {
  expect(deliveryText('^A12', 'Ship it?', { effect: 'approve' }, 'host')).toBe(
    'The owner answered ^A12 (Ship it?): approve',
  );
  expect(deliveryText('^A12', 'Ship it?', { effect: 'approve' }, 'device:phone')).toBe(
    'The owner answered ^A12 (Ship it?): approve',
  );
});

test('a lead’s answer says it was the lead, by name, never the owner', () => {
  expect(deliveryText('^A12', 'Ship it?', { effect: 'approve' }, 'lead-7')).toBe(
    'Your lead lead-7 answered ^A12 (Ship it?): approve',
  );
  expect(deliveryText('^A4', 'Old', { effect: 'dismiss' }, 'lead-7')).toBe(
    'Your lead lead-7 dismissed ^A4 (Old); no answer is needed.',
  );
});

test('a choice, a text and a form value each join the message on their own line', () => {
  const text = deliveryText(
    '^A3',
    'Pick',
    { effect: 'choose', choice: 'Blue', text: 'because', values: { name: 'Ada' } },
    'host',
  );
  expect(text).toBe('The owner answered ^A3 (Pick): chose\nBlue\nbecause\nname: Ada');
});

test('a dismissal says no answer is needed, and keeps any words', () => {
  expect(deliveryText('^A4', 'Old', { effect: 'dismiss' }, 'host')).toBe(
    'The owner dismissed ^A4 (Old); no answer is needed.',
  );
  expect(deliveryText('^A4', 'Old', { effect: 'dismiss', text: 'answered in chat' }, 'host')).toBe(
    'The owner dismissed ^A4 (Old); no answer is needed.\nanswered in chat',
  );
});

test('a to-do answer names what he ticked and what is still open, and says "done" only when nothing is open', () => {
  const partly = deliveryText('^A13', 'Three jobs', { effect: 'done', values: {} }, 'host', {
    done: ['Check the base', 'Fit the braces'],
    open: ['Paint the boards'],
  });
  expect(partly).toBe(
    'The owner answered ^A13 (Three jobs): sent, not everything is done\ndone: «Check the base», «Fit the braces»\nstill open: «Paint the boards»',
  );
  expect(partly).not.toMatch(/: done\b/u);
  const all = deliveryText('^A13', 'Three jobs', { effect: 'done' }, 'host', { done: ['A', 'B'], open: [] });
  expect(all).toBe('The owner answered ^A13 (Three jobs): done\ndone: «A», «B»\nstill open: none');
  const none = deliveryText('^A13', 'Three jobs', { effect: 'done' }, 'host', { done: [], open: ['A'] });
  expect(none).toContain('done: none');
  // an ask with no steps reads exactly as before
  expect(deliveryText('^A13', 'T', { effect: 'done' }, 'host')).toBe('The owner answered ^A13 (T): done');
});
