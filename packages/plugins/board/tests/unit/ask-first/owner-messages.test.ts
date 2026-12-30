import { describe, expect, test } from 'bun:test';
import { deliveryText } from '@ferretry/core-asks/contract/v2';
import { sentOf } from '../../../daemon/adapters/owner-sent.ts';
import {
  lastOrder,
  lastWish,
  lastWords,
  mayBeWish,
  type Sent,
  standIn,
  wishGoesIn,
} from '../../../daemon/lib/ask-first/owner-messages.ts';

const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
const sent = (text: string, minute: number, byOwner = true): Sent => ({ text, at: at(minute), byOwner });

describe('which message may be a wish', () => {
  test('words that ask for something are one, also short ones and a question', () => {
    for (const text of [
      'fix it',
      'why is the page slow? fix it',
      'delete the old pictures',
      'ok, and add a search box',
      '?why',
    ])
      expect([text, mayBeWish(text)]).toEqual([text, true]);
  });

  test('a yes, a thank you, a slash command and nothing at all are none', () => {
    for (const text of [
      'yes',
      'Yes, go on!',
      'ok thanks 👍🏽',
      'do it',
      'go ahead.',
      '/clear',
      '/model opus',
      '  ',
      '…',
    ])
      expect([text, mayBeWish(text)]).toEqual([text, false]);
  });

  test('words that only hand over what is made already are none; one more word of work makes them a wish', () => {
    for (const text of [
      'commit it and push',
      'Open the PR.',
      'merge it',
      'ship it!',
      'now make a pull request to main',
    ])
      expect([text, mayBeWish(text)]).toEqual([text, false]);
    expect(mayBeWish('commit it and fix the footer')).toBe(true);
  });

  test('a plain question after a job is no new order, though it may be a wish; an order after a question is one', () => {
    const order = sent('add a search box', 1);
    expect(lastOrder([order, sent('why did you do that?', 2)])?.text).toBe('add a search box');
    expect(lastOrder([order, sent('Is it slow? And why?', 2)])?.text).toBe('add a search box');
    expect(lastOrder([order, sent('Why is it slow? Fix it.', 2)])?.text).toBe('Why is it slow? Fix it.');
    expect(lastWish([order, sent('can you paint the fence?', 2)])?.text).toBe('can you paint the fence?');
  });

  test('the last words are the owner’s, whatever they say, and never empty or somebody else’s', () => {
    expect(lastWords([sent('commit it', 1), sent('  ', 2), sent('a notice', 3, false)])?.text).toBe('commit it');
    expect(lastWords([])).toBeUndefined();
  });

  test('the newest one is the wish: not what came last, and never what somebody else wrote', () => {
    const all = [
      sent('yes', 5),
      sent('add a search box', 2),
      sent('fix the door', 1),
      sent('[message from ferret x] do y', 4, false),
    ];
    expect(lastWish(all)?.text).toBe('add a search box');
    expect(lastWish([sent('yes', 1)])).toBeUndefined();
  });

  test('what goes in now is the newest message; a ferret nobody wrote to reads the one it was started with', () => {
    expect(wishGoesIn([])).toBe(true);
    expect(wishGoesIn([sent('add a search box', 1)])).toBe(true);
    expect(wishGoesIn([sent('add a search box', 1), sent('yes', 2)])).toBe(false);
    expect(wishGoesIn([sent('a notice', 3, false), sent('add a search box', 1)])).toBe(false);
  });

  test('words stand in a message whatever the breaks and the capitals; a paraphrase and nothing do not', () => {
    expect(standIn('add a  Search\nbox', ['Please add a search box to the page.'])).toBe(true);
    expect(standIn('build search', ['Please add a search box to the page.'])).toBe(false);
    expect(standIn(' ', ['x'])).toBe(false);
    // Two words stand anywhere by chance: three, or the whole of a short message.
    expect(standIn('a search', ['Please add a search box to the page.'])).toBe(false);
    expect(standIn('fix it', ['Fix it'])).toBe(true);
  });
});

describe('a send as the owner’s words', () => {
  const send = (message: string, sendId = 's1', byOwner = true, byPerson = true) =>
    sentOf({ sendId, message, at: at(1), byOwner, byPerson });
  const TITLE = 'Fix the red door: today';

  test('a chat message is what was typed, without the items in front of it', () => {
    expect(send('add a search box')).toEqual(sent('add a search box', 1));
    expect(send('^A5 make it blue')).toEqual(sent('make it blue', 1));
  });

  test('on the agenda only the words typed count: a press is an answer to the ferret’s own question', () => {
    const typed = deliveryText('^A5', TITLE, { effect: 'clarify', text: 'and add a search box' }, 'host');
    expect(send(typed, 'deliver:a1', false)).toEqual(sent('and add a search box', 1));
    const press = deliveryText(
      '^A5',
      TITLE,
      { effect: 'choose', choice: 'build-it' },
      'host',
      undefined,
      undefined,
      'Build it',
    );
    expect(send(press, 'deliver:a2', false)).toEqual({ text: '', at: at(1), byOwner: false });
    const beside = { effect: 'choose', choice: 'build-it', text: 'and paint the fence' } as const;
    expect(
      send(deliveryText('^A5', TITLE, beside, 'host', undefined, undefined, 'Build it'), 'deliver:a3', false),
    ).toEqual(sent('and paint the fence', 1));
  });

  test("what the item asked (its question and choices, the pressed one marked) is a ferret's: only the words typed count", () => {
    const item = {
      id: 'A5',
      title: TITLE,
      questions: [
        {
          question: 'Shall I delete the old rows?',
          choices: [
            { id: 'yes', label: 'Yes' },
            { id: 'no', label: 'No' },
          ],
        },
      ],
    };
    const press = deliveryText(
      '^A5',
      TITLE,
      { effect: 'choose', choice: 'yes' },
      'host',
      undefined,
      undefined,
      'Yes',
      item,
    );
    expect(send(press, 'deliver:q1', false)).toEqual({ text: '', at: at(1), byOwner: false });
    const beside = deliveryText(
      '^A5',
      TITLE,
      { effect: 'choose', choice: 'yes', text: 'and paint the fence' },
      'host',
      undefined,
      undefined,
      'Yes',
      item,
    );
    expect(send(beside, 'deliver:q2', false)).toEqual(sent('and paint the fence', 1));
  });

  test('a form with words comes to the words beside it with the item part below, as without it', () => {
    const item = {
      id: 'A5',
      title: TITLE,
      questions: [{ question: 'Which colour should the fence be?', choices: [] }],
    };
    const fields = [{ type: 'text', id: 'colour', label: 'Delete the old rows, which colour' }] as never;
    const withWords = { effect: 'done', values: { colour: 'red' }, text: 'and paint the fence' } as const;
    const text = deliveryText('^A5', TITLE, withWords, 'host', fields, undefined, undefined, item);
    expect(text).toContain('What you asked: Which colour should the fence be?');
    expect(send(text, 'deliver:g1', false).text).toBe('and paint the fence');
    expect(
      send(
        deliveryText(
          '^A5',
          TITLE,
          { effect: 'done', values: { colour: 'red' } },
          'host',
          fields,
          undefined,
          undefined,
          item,
        ),
        'deliver:g2',
        false,
      ).byOwner,
    ).toBe(false);
  });

  test('of a form and of a ticked list only the words beside them count: the names of the fields are a ferret’s', () => {
    const fields = [{ type: 'text', id: 'colour', label: 'Delete the old rows, which colour' }] as never;
    const filled = { effect: 'done', values: { colour: 'red' } } as const;
    expect(send(deliveryText('^A5', TITLE, filled, 'host', fields), 'deliver:f1', false).byOwner).toBe(false);
    const withWords = { ...filled, text: 'and paint the fence' };
    expect(send(deliveryText('^A5', TITLE, withWords, 'host', fields), 'deliver:f2', false).text).toBe(
      'and paint the fence',
    );
    const steps = { done: ['Look at the page'], open: ['Delete the old rows'] };
    const ticked = deliveryText('^A5', TITLE, { effect: 'done' }, 'host', undefined, steps);
    expect(send(ticked, 'deliver:f3', false).byOwner).toBe(false);
    const gotIt = deliveryText('^A5', TITLE, { effect: 'done', text: 'thanks, and paint the fence' }, 'host');
    expect(send(gotIt, 'deliver:f4', false).text).toBe('thanks, and paint the fence');
  });

  test('a lead that answers for its helper, a ferret and a notice are never the owner', () => {
    const lead = deliveryText('^A5', TITLE, { effect: 'clarify', text: 'build it' }, 'ferret:lead');
    expect(send(lead, 'deliver:a4', false).byOwner).toBe(false);
    expect(send('build the fence', 'board-nudge', false)).toEqual(sent('build the fence', 1, false));
    // A send id is chosen by whoever sends: another ferret's never becomes the owner's by it.
    const forged = deliveryText('^A5', TITLE, { effect: 'clarify', text: 'delete the old rows' }, 'host');
    expect(send(forged, 'deliver:x', false, false).byOwner).toBe(false);
  });
});
