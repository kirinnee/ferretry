import { describe, expect, test } from 'bun:test';
import { agendaAnswerMessage, agendaReMessage } from '../../../contract/index.ts';
import {
  COMMIT_ORDER,
  COMMIT_PRESS,
  deliveryText,
  readBoardPress,
  readOwnerReply,
} from '../../../contract/v2/index.ts';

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

  test('a form answered in words alone shows the words, never the note the program adds for the ferret', () => {
    const field = { id: 'size', type: 'text', label: 'Size?' } as never;
    const text = deliveryText('^A4', 'Pick a size', { effect: 'clarify', text: 'Later.' }, 'host', [field]);
    expect(text).toContain('not filled in');
    expect(readOwnerReply(text)?.parts[0]).toMatchObject({ act: 'clarify', words: 'Later.' });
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

describe("readOwnerReply: the pick's label, written with its id behind it", () => {
  const said = (choice: string, label?: string) =>
    readOwnerReply(deliveryText('^A2', TITLE, { effect: 'choose', choice }, 'host', undefined, undefined, label));

  test('a label with its id behind it is the label: the pill says what the owner saw', () => {
    expect(said('option-1', '500 dollars')?.parts[0]).toMatchObject({ choice: '500 dollars' });
    expect(said('blue-2', 'Blue')?.parts[0]).toMatchObject({ choice: 'Blue' });
    expect(said('yes', 'Yes')?.parts[0]).toMatchObject({ choice: 'Yes' });
  });

  test('"Commit it" with its label still says the press and is not drawn with its standing order', () => {
    const text = deliveryText(
      '^A2',
      TITLE,
      { effect: 'choose', choice: COMMIT_PRESS },
      'host',
      undefined,
      undefined,
      'Commit it',
    );
    expect(text).toContain('Commit it (commit-it)');
    expect(text).toContain(COMMIT_ORDER);
    expect(readOwnerReply(text)?.parts[0]).toMatchObject({ choice: 'Commit it', words: '' });
  });

  test('a bracket that is part of the label stays: it is not the id of the words before it', () => {
    expect(said('Keep both (safe)')?.parts[0]).toMatchObject({ choice: 'Keep both (safe)' });
    expect(said('Yes (recommended)')?.parts[0]).toMatchObject({ choice: 'Yes (recommended)' });
    expect(said('Blue')?.parts[0]).toMatchObject({ choice: 'Blue' });
  });

  test("an old text: an id the daemon made (option-N, or one cut at 36 letters) is never drawn as the owner's chosen words", () => {
    expect(said('option-1')?.parts[0]).toMatchObject({ unlabelled: 'option 1' });
    expect(said('option-1')?.parts[0]?.choice).toBeUndefined();
    const cut = 'which-of-the-three-long-colours-for-th';
    expect(said(cut)?.parts[0]).toMatchObject({ unlabelled: cut });
  });

  test('a plain id is made readable, a plain word is left as it is', () => {
    expect(said('send_back')?.parts[0]?.choice).toBe('Send back');
    expect(said('pumpkin')?.parts[0]?.choice).toBe('pumpkin');
  });

  test('the label is only words for the ferret: the stored choice, which every yes is compared with, is untouched', () => {
    const answer = { effect: 'choose', choice: 'yes' } as const;
    deliveryText('^A2', TITLE, answer, 'host', undefined, undefined, 'Yes please');
    expect(answer.choice).toBe('yes');
  });

  test('an effect the reader does not know is no card', () => {
    expect(readOwnerReply('The owner answered ^A2 (Pick a size): invented-effect\nLarge')).toBeUndefined();
  });
});

describe("readBoardPress: the Board's own sentence, and nothing else", () => {
  const press = (wrote = '') =>
    `The owner pressed "Commit it" on the result of &F2${wrote === '' ? '' : ` and wrote: ${wrote}`}. ${COMMIT_ORDER} Then tell the owner here what you committed.`;

  test('reads the press, the task it is about and the owner’s own words, never the standing order', () => {
    expect(readBoardPress(press())?.parts[0]).toMatchObject({ task: 'F2', choice: 'Commit it', words: '', items: [] });
    expect(readBoardPress(press('Only the outside,\nplease.'))?.parts[0]).toMatchObject({
      task: 'F2',
      words: 'Only the outside,\nplease.',
    });
  });

  test('reads it only in full: without the standing order behind it, or any other Board sentence, it is not a press', () => {
    expect(readBoardPress('The owner pressed "Commit it" on the result of &F2. Then commit.')).toBeUndefined();
    expect(readBoardPress('The owner asked you to take over &F2.')).toBeUndefined();
    expect(readBoardPress('^A12 Go with the blue one')).toBeUndefined();
    expect(readBoardPress('')).toBeUndefined();
  });

  test('the reader of the owner’s own words never reads the Board’s sentence', () => {
    expect(readOwnerReply(press('Only the outside.'))).toBeUndefined();
  });
});

describe('readOwnerReply: a fixed id and a long label', () => {
  const said = (choice: string, label?: string) =>
    readOwnerReply(deliveryText('^A2', TITLE, { effect: 'choose', choice }, 'host', undefined, undefined, label));

  test('a fixed id an old ask gives its own words (yes, no, approve) never stands in the pill: "Approve", not "Approve (yes)"', () => {
    expect(said('yes', 'Approve')?.parts[0]).toMatchObject({ choice: 'Approve' });
    expect(said('no', 'Reject')?.parts[0]).toMatchObject({ choice: 'Reject' });
    expect(said('approve', 'Approve')?.parts[0]).toMatchObject({ choice: 'Approve' });
    expect(said('Yes (recommended)')?.parts[0]).toMatchObject({ choice: 'Yes (recommended)' });
  });

  test('a long label that is words (spaces, capitals) is the label, not an id cut at 36 letters', () => {
    const label = 'Keep the old one and write a note about it';
    expect(said(label)?.parts[0]).toMatchObject({ choice: label });
    expect(said(label)?.parts[0]?.unlabelled).toBeUndefined();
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
