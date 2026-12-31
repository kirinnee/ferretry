import { expect, test } from 'bun:test';
import { deliveryText } from '../../../../contract/v2/index.ts';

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

const FORM = [
  { id: 'region', type: 'one', label: 'Which region?', name: 'Region', options: [{ label: 'EU' }, { label: 'US' }] },
  {
    id: 'alerts',
    type: 'many',
    label: 'Which alerts?',
    name: 'Alerts',
    options: [{ label: 'Page' }, { label: 'Mail' }],
  },
  { id: 'restart', type: 'yesno', label: 'Restart at night?', name: 'Restart' },
] as never;

test('a form with fields reads as numbered lines and says (skipped) for a field left empty', () => {
  expect(deliveryText('^A5', 'Night', { effect: 'done', values: { region: 'EU', restart: 'No' } }, 'host', FORM)).toBe(
    'The owner answered ^A5 (Night): done\n1. Region: EU\n2. Alerts: (skipped)\n3. Restart: No',
  );
});

test('a pick-many lists its picks and nothing answered at all still names every field', () => {
  expect(
    deliveryText('^A5', 'Night', { effect: 'done', values: { alerts: ['Page', 'Mail'] } }, 'host', FORM),
  ).toContain('2. Alerts: Page, Mail');
  expect(deliveryText('^A5', 'Night', { effect: 'done', values: {} }, 'host', FORM)).toBe(
    'The owner answered ^A5 (Night): done\n1. Region: (skipped)\n2. Alerts: (skipped)\n3. Restart: (skipped)',
  );
});

test('an explicitly blank value is a field left empty, not a line with nothing after it', () => {
  expect(
    deliveryText(
      '^A5',
      'Night',
      { effect: 'done', values: { region: '  ', alerts: [], restart: 'Yes' } },
      'host',
      FORM,
    ),
  ).toBe('The owner answered ^A5 (Night): done\n1. Region: (skipped)\n2. Alerts: (skipped)\n3. Restart: Yes');
});

test('an item with no form, or fields given to a reply with no values, is byte for byte as before', () => {
  expect(deliveryText('^A3', 'Pick', { effect: 'choose', choice: 'Blue' }, 'host', FORM)).toBe(
    deliveryText('^A3', 'Pick', { effect: 'choose', choice: 'Blue' }, 'host'),
  );
  expect(deliveryText('^A3', 'Pick', { effect: 'done', values: { name: 'Ada' } }, 'host')).toBe(
    'The owner answered ^A3 (Pick): done\nname: Ada',
  );
});

test('a to-do answer names what he ticked and what is still open, and says "done" only when nothing is open', () => {
  const partly = deliveryText('^A13', 'Three jobs', { effect: 'done', values: {} }, 'host', undefined, {
    done: ['Check the base', 'Fit the braces'],
    open: ['Paint the boards'],
  });
  expect(partly).toBe(
    'The owner answered ^A13 (Three jobs): sent, not everything is done\ndone: «Check the base», «Fit the braces»\nstill open: «Paint the boards»',
  );
  expect(partly).not.toMatch(/: done\b/u);
  const all = deliveryText('^A13', 'Three jobs', { effect: 'done' }, 'host', undefined, { done: ['A', 'B'], open: [] });
  expect(all).toBe('The owner answered ^A13 (Three jobs): done\ndone: «A», «B»\nstill open: none');
  const none = deliveryText('^A13', 'Three jobs', { effect: 'done' }, 'host', undefined, { done: [], open: ['A'] });
  expect(none).toContain('done: none');
  // an ask with no steps reads exactly as before
  expect(deliveryText('^A13', 'T', { effect: 'done' }, 'host')).toBe('The owner answered ^A13 (T): done');
});

test('a to-do read with the form fields too says the steps once: no "(skipped)" lines, no steps pick said twice', () => {
  const FIELDS = [
    {
      id: 'steps',
      type: 'many',
      label: 'Three jobs on the frame',
      name: 'Steps',
      options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
    },
  ] as never;
  expect(
    deliveryText('^A13', 'Three jobs', { effect: 'done', values: {} }, 'host', FIELDS, {
      done: ['A', 'B'],
      open: ['C'],
    }),
  ).toBe('The owner answered ^A13 (Three jobs): sent, not everything is done\ndone: «A», «B»\nstill open: «C»');
  expect(
    deliveryText('^A13', 'Three jobs', { effect: 'done', values: { steps: ['A', 'B'] } }, 'host', FIELDS, {
      done: ['A', 'B'],
      open: ['C'],
    }),
  ).toBe('The owner answered ^A13 (Three jobs): sent, not everything is done\ndone: «A», «B»\nstill open: «C»');
});

test('a pressed Commit it says whose changes are meant, before what he wrote; no other press does', () => {
  const said = (choice: string, more: object = {}) =>
    deliveryText('^A8', 'Seed labels tidied', { effect: 'choose', choice, ...more } as never, 'host');
  expect(said('commit-it', { text: 'on a branch please' })).toBe(
    'The owner answered ^A8 (Seed labels tidied): chose\ncommit-it\nCommit what you changed for it in your folder, and nothing else there.\non a branch please',
  );
  expect(said('leave-it')).toBe('The owner answered ^A8 (Seed labels tidied): chose\nleave-it');
});

test('a pick with its label says the label first and the id behind it; the order for a press still follows from the id', () => {
  expect(
    deliveryText(
      '^A3',
      'Budget',
      { effect: 'choose', choice: 'option-1' },
      'host',
      undefined,
      undefined,
      '500 dollars',
    ),
  ).toBe('The owner answered ^A3 (Budget): chose\n500 dollars (option-1)');
  const press = deliveryText(
    '^A3',
    'Result',
    { effect: 'choose', choice: 'commit-it' },
    'host',
    undefined,
    undefined,
    'Commit it',
  );
  expect(press).toContain('Commit it (commit-it)');
  expect(press).toContain('Commit what you changed');
  // A label that is the id itself is not said twice.
  expect(deliveryText('^A3', 'Pick', { effect: 'choose', choice: 'Blue' }, 'host', undefined, undefined, 'Blue')).toBe(
    'The owner answered ^A3 (Pick): chose\nBlue',
  );
});

test('one send, two parts: the fields, then the words of the message box, marked and last', () => {
  const both = {
    effect: 'done',
    values: { region: 'EU', restart: 'No' },
    text: 'Not on Fridays.\nAsk me first.',
  } as const;
  expect(deliveryText('^A5', 'Night', both, 'host', FORM)).toBe(
    'The owner answered ^A5 (Night): done\n1. Region: EU\n2. Alerts: (skipped)\n3. Restart: No\nIn the message box: Not on Fridays.\nAsk me first.',
  );
  // a to-do: its steps, then the words
  expect(
    deliveryText('^A13', 'Three jobs', { effect: 'done', text: 'The paint is wet.' }, 'host', undefined, {
      done: ['A'],
      open: ['B'],
    }),
  ).toBe(
    'The owner answered ^A13 (Three jobs): sent, not everything is done\ndone: «A»\nstill open: «B»\nIn the message box: The paint is wet.',
  );
  // words beside a bare Got it are the only words there are: nothing to tell apart
  expect(deliveryText('^A13', 'T', { effect: 'done', text: 'Thanks.' }, 'host')).toBe(
    'The owner answered ^A13 (T): done\nThanks.',
  );
});

test('fields that came from an earlier round and were not touched are named, by their labels', () => {
  expect(
    deliveryText(
      '^A5',
      'Night',
      { effect: 'done', values: { region: 'EU', restart: 'No' }, fromBefore: ['region'], text: 'Soon.' },
      'host',
      FORM,
    ),
  ).toBe(
    'The owner answered ^A5 (Night): done\n1. Region: EU\n2. Alerts: (skipped)\n3. Restart: No\nFrom an earlier round, not touched now: Region\nIn the message box: Soon.',
  );
});

test('a form answered in words alone says so: no field is answered and nothing counts as picked', () => {
  expect(deliveryText('^A5', 'Night', { effect: 'clarify', text: 'Neither, wait.' }, 'host', FORM)).toBe(
    'The owner answered ^A5 (Night): in their own words\nNeither, wait.\n(The form is not filled in: these words are the whole answer.)',
  );
  // words on a choice or a Got it have no form to speak of
  expect(deliveryText('^A5', 'Night', { effect: 'clarify', text: 'Why?' }, 'host')).toBe(
    'The owner answered ^A5 (Night): in their own words\nWhy?',
  );
});
