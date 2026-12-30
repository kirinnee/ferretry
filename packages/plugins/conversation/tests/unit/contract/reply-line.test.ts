import { describe, expect, test } from 'bun:test';
import { aboutItemText, deliveryText, optionIds, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import { messageWithAttachments, replyHitParts, replyLineOf } from '../../../contract/index.ts';

/** The line a list shows for a reply: what was done, the typed words, the item's title last. Every text below is an invented fixture. */
const ITEM: ReplyItem = {
  id: 'A5',
  title: 'Which bed first',
  questions: [
    {
      question: 'Which bed gets planted first, and with what?',
      choices: [
        { id: 'ferns', label: 'Ferns' },
        { id: 'roses', label: 'Roses' },
      ],
    },
  ],
};
const press = (
  answer: Parameters<typeof deliveryText>[2],
  item: ReplyItem = ITEM,
  label?: string,
  steps?: Parameters<typeof deliveryText>[5],
): string => deliveryText(`^${item.id}`, item.title, answer, 'host', undefined, steps, label, item);

describe('replyLineOf: what a list shows for a reply', () => {
  test('a press alone: the pick, then the title', () => {
    expect(replyLineOf(press({ effect: 'choose', choice: 'ferns' }, ITEM, 'Ferns'))).toBe(
      'Picked "Ferns": Which bed first',
    );
  });

  test('a press and words: the pick and the words, no title', () => {
    expect(
      replyLineOf(press({ effect: 'choose', choice: 'ferns', text: 'but only the front row' }, ITEM, 'Ferns')),
    ).toBe('Ferns: but only the front row');
  });

  test('words alone on an item: just the words', () => {
    expect(replyLineOf(aboutItemText(ITEM, 'hm, let me think'))).toBe('hm, let me think');
  });

  test('approve, reject and good: the button’s own word in the place of the pick', () => {
    const permission: ReplyItem = { ...ITEM, id: 'A8', title: 'Open the door' };
    expect(replyLineOf(press({ effect: 'approve' }, permission))).toBe('Picked "Approve": Open the door');
    expect(replyLineOf(press({ effect: 'reject', text: 'not today' }, permission))).toBe('Reject: not today');
    expect(replyLineOf(press({ effect: 'good' }, permission))).toBe('Picked "Good": Open the door');
  });

  test('a to-do: Done, and Sent while steps are open', () => {
    const todo: ReplyItem = { ...ITEM, id: 'A9', title: 'Paint the door' };
    expect(replyLineOf(press({ effect: 'done' }, todo))).toBe('Done: Paint the door');
    expect(replyLineOf(press({ effect: 'done' }, todo, undefined, { done: ['Sand it'], open: ['Paint it'] }))).toBe(
      'Sent: Paint the door',
    );
  });

  test('a form: Filled in, and with words typed in the box just those words', () => {
    const form = 'The owner answered ^A6 (Plan the planting): done\n1. Bed: Front row\n2. Colour: red';
    expect(replyLineOf(form)).toBe('Filled in: Plan the planting');
    expect(replyLineOf(`${form}\nIn the message box: and mind the dog`)).toBe('and mind the dog');
  });

  test('dismissed and needs more information', () => {
    expect(replyLineOf(press({ effect: 'dismiss' }))).toBe('Dismissed: Which bed first');
    expect(replyLineOf(press({ effect: 'needs-info' }))).toBe('Needs more info: Which bed first');
  });

  test('words that ask something back: the words, with nothing of what the ferret is told to do about them', () => {
    expect(replyLineOf(press({ effect: 'needs-info', text: 'Which bed is sunnier?' }))).toBe('Which bed is sunnier?');
  });

  test('several replies in one turn: the first line, then "and 2 more"', () => {
    const one = press({ effect: 'choose', choice: 'ferns' }, ITEM, 'Ferns');
    const two = press({ effect: 'dismiss' }, { ...ITEM, id: 'A6', title: 'Mulch' });
    const three = aboutItemText({ ...ITEM, id: 'A7', title: 'Water' }, 'daily');
    expect(replyLineOf(`${one}\n\n${two}\n\n${three}`)).toBe('Picked "Ferns": Which bed first and 2 more');
  });

  test('a message that is no reply comes back as it is', () => {
    expect(replyLineOf('Always use metric.')).toBe('Always use metric.');
    expect(replyLineOf('The owner answered the door.')).toBe('The owner answered the door.');
    expect(replyLineOf('')).toBe('');
  });

  test('a file list under a reply is no part of the line', () => {
    const withFile = messageWithAttachments(aboutItemText(ITEM, 'see the picture'), [
      { path: '/state/attachments/one.png', mime: 'image/png' },
    ]);
    expect(replyLineOf(withFile)).toBe('see the picture');
  });

  test('the person’s words that look like our lines stay theirs, whole', () => {
    const words = 'The choices: A | B (picked)\nWhat you asked: nothing';
    const line = replyLineOf(aboutItemText(ITEM, words));
    expect(line).toBe(words);
    expect(replyLineOf(press({ effect: 'choose', choice: 'ferns', text: words }, ITEM, 'Ferns'))).toBe(
      `Ferns: ${words}`,
    );
  });

  test('a long title comes last: the pick stays whole where a list cuts at 120, the title is what is cut', () => {
    const label = 'L'.repeat(60);
    const long: ReplyItem = {
      ...ITEM,
      title: 'T'.repeat(80),
      questions: [{ question: 'Q?', choices: [{ id: optionIds([label])[0] ?? '', label }] }],
    };
    const line = replyLineOf(press({ effect: 'choose', choice: optionIds([label])[0] ?? '' }, long, label));
    const head = `Picked "${label}": `;
    expect(line).toBe(`${head}${'T'.repeat(80)}`);
    expect(line.slice(0, 120)).toBe(`${head}${'T'.repeat(120 - head.length)}`);
  });

  test('a long label is never cut here: a list masks the row from the text as written and cuts after, so a value past the 60th letter is still found', () => {
    const value = `sk-live-${'x'.repeat(90)}`;
    const label = `Use the key ${value} please`;
    const long: ReplyItem = {
      ...ITEM,
      questions: [{ question: 'Q?', choices: [{ id: optionIds([label])[0] ?? '', label }] }],
    };
    const line = replyLineOf(press({ effect: 'choose', choice: optionIds([label])[0] ?? '' }, long, label));
    expect(line).toBe(`Picked "${label}": Which bed first`);
    // the caller masks the whole value first: nothing of it is left, and nothing of its first letters either
    expect(line.split(value).join('[secret:KEY]')).toBe('Picked "Use the key [secret:KEY] please": Which bed first');
  });
});

describe('several replies in one turn', () => {
  const second: ReplyItem = {
    id: 'A6',
    title: 'Mulch',
    questions: [
      {
        question: 'Which mulch?',
        choices: [
          { id: 'bark', label: 'Bark' },
          { id: 'straw', label: 'Straw' },
        ],
      },
    ],
  };

  test('the first reply’s own words are shown, then "and 1 more"', () => {
    const one = press({ effect: 'choose', choice: 'ferns', text: 'but only the front row' }, ITEM, 'Ferns');
    const two = press({ effect: 'choose', choice: 'bark' }, second, 'Bark');
    expect(replyLineOf(`${one}\n\n${two}`)).toBe('Ferns: but only the front row and 1 more');
  });

  test('a hit in the second reply’s question stands behind the SECOND’s title, one in the first behind the first’s', () => {
    const text = `${press({ effect: 'choose', choice: 'ferns' }, ITEM, 'Ferns')}\n\n${press({ effect: 'choose', choice: 'bark' }, second, 'Bark')}`;
    expect(replyHitParts(text, text.lastIndexOf('Straw'))?.title).toBe('Mulch');
    expect(replyHitParts(text, text.indexOf('Roses'))?.title).toBe('Which bed first');
  });
});

describe('replyHitParts: what a search hit in a reply is shown from', () => {
  test('a reply gives the typed words and the title; a plain message gives nothing', () => {
    const typed = aboutItemText(ITEM, 'the roses');
    expect(replyHitParts(typed, typed.indexOf('Roses'))).toEqual({ words: 'the roses', title: 'Which bed first' });
    const pressed = press({ effect: 'choose', choice: 'ferns' }, ITEM, 'Ferns');
    expect(replyHitParts(pressed, pressed.indexOf('Roses'))).toEqual({ words: '', title: 'Which bed first' });
    expect(replyHitParts('the roses', 0)).toBeUndefined();
  });
});
