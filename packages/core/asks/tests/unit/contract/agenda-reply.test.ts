import { describe, expect, test } from 'bun:test';
import { agendaAnswerMessage, agendaReMessage } from '../../../contract/index.ts';
import { COMMIT_ORDER, COMMIT_PRESS, deliveryText, readOwnerReply } from '../../../contract/v2/index.ts';

/**
 * The owner's reply on an item, read back from the chat: ONE reader for the four shapes a reply stands in. Every shape is made here
 * by the WRITER of it (never typed out by hand), with invented words only.
 */

const TITLE = 'Which colour for the teapot lid?';

describe('readOwnerReply: the composer\'s plain form ("^A6 words")', () => {
  test('one reference at the front, then the words', () => {
    const read = readOwnerReply('^A6 Go with the blue one, please.');
    expect(read?.parts).toEqual([{ kind: 're', items: [{ id: 'A6' }], words: 'Go with the blue one, please.' }]);
  });

  test("several references at the front are all the card's items", () => {
    const read = readOwnerReply('^A6, ^A7: both fine by me');
    expect(read?.parts[0]?.items).toEqual([{ id: 'A6' }, { id: 'A7' }]);
    expect(read?.parts[0]?.words).toBe('both fine by me');
  });

  test('a reference in the middle of a sentence is no card', () => {
    expect(readOwnerReply('I think ^A6 was fine')).toBeUndefined();
    expect(readOwnerReply('Hello there')).toBeUndefined();
  });

  test('an id that is only the start of a longer word is no reference', () => {
    expect(readOwnerReply('^A6x is a typo')).toBeUndefined();
  });
});

describe("readOwnerReply: the ask's own delivery", () => {
  test('a chosen option, with the words typed after it', () => {
    const text = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'Blue', text: 'Matches the spout.' }, 'host');
    expect(readOwnerReply(text)?.parts).toEqual([
      { kind: 'answer', items: [{ id: 'A2', title: TITLE }], choice: 'Blue', words: 'Matches the spout.' },
    ]);
  });

  test('a chosen option alone', () => {
    const text = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'Blue' }, 'host');
    expect(readOwnerReply(text)?.parts[0]).toEqual({
      kind: 'answer',
      items: [{ id: 'A2', title: TITLE }],
      choice: 'Blue',
      words: '',
    });
  });

  test('the press "Commit it" says the press, not the standing order the ferret is told', () => {
    const text = deliveryText('^A2', TITLE, { effect: 'choose', choice: COMMIT_PRESS }, 'host');
    expect(text).toContain(COMMIT_ORDER);
    expect(readOwnerReply(text)?.parts[0]).toEqual({
      kind: 'answer',
      items: [{ id: 'A2', title: TITLE }],
      choice: 'Commit it',
      words: '',
    });
  });

  test('a title that holds a bracket and a colon is still read whole', () => {
    const title = 'Rename (the lid): yes or no?';
    const text = deliveryText('^A9', title, { effect: 'choose', choice: 'Yes' }, 'host');
    expect(readOwnerReply(text)?.parts[0]?.items).toEqual([{ id: 'A9', title }]);
  });

  test('an approval and a rejection name the act', () => {
    const approved = deliveryText('^A2', TITLE, { effect: 'approve', text: 'Fine.' }, 'host');
    expect(readOwnerReply(approved)?.parts[0]).toMatchObject({ kind: 'answer', act: 'approve', words: 'Fine.' });
    const rejected = deliveryText('^A2', TITLE, { effect: 'reject' }, 'host');
    expect(readOwnerReply(rejected)?.parts[0]).toMatchObject({ kind: 'answer', act: 'reject', words: '' });
  });

  test('a done press and a needs-more-information press are their own kinds', () => {
    expect(readOwnerReply(deliveryText('^A2', TITLE, { effect: 'done' }, 'host'))?.parts[0]?.kind).toBe('done');
    const info = deliveryText('^A2', TITLE, { effect: 'needs-info', text: 'Which teapot?' }, 'host');
    expect(readOwnerReply(info)?.parts[0]).toMatchObject({ kind: 'needs-info', words: 'Which teapot?' });
  });

  test('typed words on an item are an answer with the act clarify, the words whole under it', () => {
    // The exact text the typed-reply path writes (invented words): the first line, then the words, which may run over several lines.
    const text =
      'The owner answered ^A6 (Colour for the garden door): clarify\nGreen, but only the outside.\nNot the frame.';
    expect(readOwnerReply(text)?.parts).toEqual([
      {
        kind: 'answer',
        items: [{ id: 'A6', title: 'Colour for the garden door' }],
        act: 'clarify',
        words: 'Green, but only the outside.\nNot the frame.',
      },
    ]);
  });

  test('on a to-do the ticked and the open steps follow the words, and stay with them', () => {
    const text =
      'The owner answered ^A6 (Paint the door): clarify\nStart tomorrow.\ndone: «Buy the paint»\nstill open: «Wash the door»';
    expect(readOwnerReply(text)?.parts[0]?.words).toBe(
      'Start tomorrow.\ndone: «Buy the paint»\nstill open: «Wash the door»',
    );
  });

  test('a dismissal', () => {
    const text = deliveryText('^A2', TITLE, { effect: 'dismiss', text: 'Not needed any more.' }, 'host');
    expect(readOwnerReply(text)?.parts[0]).toEqual({
      kind: 'dismissed',
      items: [{ id: 'A2', title: TITLE }],
      words: 'Not needed any more.',
    });
  });

  test('a form answer keeps every line of it as the words', () => {
    const text = deliveryText(
      '^A4',
      'Pick a size',
      { effect: 'clarify', values: { size: 'Large', note: 'By Friday' } },
      'host',
    );
    expect(readOwnerReply(text)?.parts[0]).toMatchObject({ act: 'clarify', words: 'size: Large\nnote: By Friday' });
  });

  test('a burst of several replies is one card each, in order', () => {
    const first = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'Blue' }, 'host');
    const second = deliveryText('^A3', 'Ship it?', { effect: 'choose', choice: 'Yes', text: 'Monday.' }, 'host');
    const read = readOwnerReply(`${first}\n\n${second}`);
    expect(read?.parts.map(part => part.items[0]?.id)).toEqual(['A2', 'A3']);
    expect(read?.parts[1]).toMatchObject({ choice: 'Yes', words: 'Monday.' });
  });

  test("a lead's act is never the owner's reply", () => {
    const text = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'Blue' }, 'lead-1');
    expect(readOwnerReply(text)).toBeUndefined();
  });

  test("words that follow a blank line after the owner's own stay with them, whole", () => {
    const first = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'Blue' }, 'host');
    expect(readOwnerReply(`${first}\n\nand then some other words`)?.parts[0]).toMatchObject({
      choice: 'Blue',
      words: 'and then some other words',
    });
  });
});

describe("readOwnerReply: the Board's own result item (a press about a TASK)", () => {
  // Word for word from a real ferret's record (the Board writes it; Asks may not import the Board), with invented names.
  const ORDER = `${COMMIT_ORDER} Then tell the owner here what you committed.`;

  test('"Commit it" names the task, the press as the choice, and not the ferret\'s standing order', () => {
    const read = readOwnerReply(`The owner pressed "Commit it" on the result of &F2. ${ORDER}`);
    expect(read?.parts).toEqual([{ kind: 'answer', items: [], task: 'F2', choice: 'Commit it', words: '' }]);
  });

  test("the owner's own words, which may hold full stops, are kept whole and stop before the order", () => {
    const read = readOwnerReply(
      `The owner pressed "Commit it" on the result of &F12 and wrote: Only the docs. Leave the lid alone.. ${ORDER}`,
    );
    expect(read?.parts[0]).toMatchObject({
      task: 'F12',
      choice: 'Commit it',
      words: 'Only the docs. Leave the lid alone.',
    });
  });

  test("another sentence of the Board's is not read", () => {
    expect(readOwnerReply('The owner approved the plan of &F2: the board starts it.')).toBeUndefined();
    expect(readOwnerReply('The owner wrote about &F2, which you finished: looks fine')).toBeUndefined();
  });
});

describe("readOwnerReply: an option's id with no label is made readable", () => {
  test('commit-it style ids, but never a plain word', () => {
    const id = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'send_back' }, 'host');
    expect(readOwnerReply(id)?.parts[0]?.choice).toBe('Send back');
    const word = deliveryText('^A2', TITLE, { effect: 'choose', choice: 'pumpkin' }, 'host');
    expect(readOwnerReply(word)?.parts[0]?.choice).toBe('pumpkin');
  });
});

describe("readOwnerReply: the board's forms", () => {
  test('an answer with its note, and a reply naming two items', () => {
    const answer = readOwnerReply(agendaAnswerMessage({ id: 'A5', quote: TITLE }, 'Blue', 'Matches the spout.'));
    expect(answer?.parts[0]).toEqual({
      kind: 'answer',
      items: [{ id: 'A5', title: TITLE }],
      words: 'Blue',
      note: 'Matches the spout.',
    });
    const re = readOwnerReply(
      agendaReMessage(
        [
          { id: 'A5', quote: TITLE },
          { id: 'A7', quote: 'Ship it?' },
        ],
        'Both are fine.',
      ),
    );
    expect(re?.parts[0]?.items.map(item => item.id)).toEqual(['A5', 'A7']);
    expect(re?.parts[0]?.words).toBe('Both are fine.');
  });
});

describe('readOwnerReply: anything else is the words it is', () => {
  test.each(['', 'Thanks!', 'The owner answered it already', '[unknown ^A1 «x»] y'])('%j', text => {
    expect(readOwnerReply(text)).toBeUndefined();
  });
});
