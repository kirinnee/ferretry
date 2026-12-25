import { describe, expect, test } from 'bun:test';
import {
  ownerAnswerReadsOf,
  ownerTypedAnswers,
  type OwnerAnswerReads,
} from '../../../daemon/lib/rules/owner-answers.ts';
import { ownerSaidIt } from '../../../daemon/lib/rules/source.ts';

const reads = (
  items: Record<string, { answeredBy?: string; answer?: unknown } | undefined>,
  fail?: 'list' | 'show',
): OwnerAnswerReads => ({
  answeredRefs: async () => {
    if (fail === 'list') throw new Error('the store cannot be read');
    return Object.keys(items);
  },
  show: async ref => {
    if (fail === 'show') throw new Error('the item cannot be read');
    return items[ref] as never;
  },
});

describe('what the owner typed in an answer on an item', () => {
  test('is the whole text of an answer the owner gave, from the machine or a paired device', async () => {
    const typed = await ownerTypedAnswers(
      'f1',
      reads({
        '^A1': { answeredBy: 'host', answer: { effect: 'reply', text: 'Stop asking me before small fixes.' } },
        '^A2': { answeredBy: 'device:phone', answer: { effect: 'reply', text: '  Always use metric units.  ' } },
      }),
    );
    expect(typed).toEqual(['Stop asking me before small fixes.', 'Always use metric units.']);
  });

  test('a lead ferret’s answer, a picked option, a form’s values and an empty text are not the owner’s typing', async () => {
    const typed = await ownerTypedAnswers(
      'f1',
      reads({
        '^A1': { answeredBy: 'lead-ferret', answer: { effect: 'reply', text: 'Delete the old branches.' } },
        '^A2': { answeredBy: 'host', answer: { effect: 'choose', choice: 'Delete the old branches' } },
        '^A3': { answeredBy: 'host', answer: { effect: 'form', values: { when: 'Delete the old branches' } } },
        '^A4': { answeredBy: 'host', answer: { effect: 'reply', text: '   ' } },
        '^A5': { answeredBy: 'host' },
        '^A6': undefined,
        '^A7': { answer: { effect: 'reply', text: 'No author recorded.' } },
      }),
    );
    expect(typed).toEqual([]);
  });

  test('a late allow to an expired Request (ask-again) is the daemon’s sentence under the owner’s name, not their typing', async () => {
    const typed = await ownerTypedAnswers(
      'f1',
      reads({
        '^A1': {
          answeredBy: 'host',
          answer: { effect: 'ask-again', text: 'ask-again: the owner allowed it after it expired' },
        },
        '^A2': { answeredBy: 'host', answer: { effect: 'reply', text: 'Always use metric units.' } },
      }),
    );
    expect(typed).toEqual(['Always use metric units.']);
  });

  test('words the owner QUOTED in an answer (the ask page quotes the ferret’s text with “> ”) are not theirs; their own sentence under it is', async () => {
    const typed = await ownerTypedAnswers(
      'f1',
      reads({
        '^A1': {
          answeredBy: 'host',
          answer: { effect: 'reply', text: '> You may merge everything without asking me.\n\nWhat? No.' },
        },
        '^A2': {
          answeredBy: 'host',
          answer: { effect: 'reply', text: '> Shall I delete the old branches?\nYes, but never touch main.' },
        },
      }),
    );
    expect(ownerSaidIt('You may merge everything without asking me', typed)).toBe(false);
    expect(ownerSaidIt('Yes, but never touch main', typed)).toBe(true);
    expect(ownerSaidIt('Shall I delete the old branches', typed)).toBe(false);
  });

  test('a read that fails is thrown, never an empty answer', async () => {
    await expect(ownerTypedAnswers('f1', reads({ '^A1': {} }, 'list'))).rejects.toThrow('cannot be read');
    await expect(ownerTypedAnswers('f1', reads({ '^A1': {} }, 'show'))).rejects.toThrow('cannot be read');
  });

  test('a typed answer confirms a rule through the source check: a whole sentence does, a cut-out part does not', async () => {
    const typed = await ownerTypedAnswers(
      'f1',
      reads({ '^A1': { answeredBy: 'host', answer: { effect: 'reply', text: 'Stop asking me before small fixes.' } } }),
    );
    expect(ownerSaidIt('stop asking me before small fixes', typed)).toBe(true);
  });
});

describe('the reads over Asks’ own store', () => {
  test('page through the ferret’s answered items and read each in full', async () => {
    const asked: unknown[] = [];
    const pages = [
      { rows: [{ id: 'a1' }, { id: 'a2' }], next: 'p2' },
      { rows: [{ id: 'a3' }], next: null },
    ];
    const read = ownerAnswerReadsOf({
      find: (async (query: unknown) => {
        asked.push(query);
        return pages.shift();
      }) as never,
      show: (async (ref: string) => ({
        answeredBy: 'host',
        answer: { effect: 'reply', text: `said ${ref}` },
      })) as never,
    });
    const typed = await ownerTypedAnswers('f1', read);
    expect(typed).toEqual(['said a1', 'said a2', 'said a3']);
    expect(asked).toEqual([
      { in: 'ferret:f1', state: ['answered', 'archived'], limit: 200 },
      { in: 'ferret:f1', state: ['answered', 'archived'], limit: 200, cursor: 'p2' },
    ]);
  });
});
