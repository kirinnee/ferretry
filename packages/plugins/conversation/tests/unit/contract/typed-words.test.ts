import { describe, expect, test } from 'bun:test';
import { aboutItemText, deliveryText, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import { messageWithAttachments, typedWordsOf } from '../../../contract/index.ts';

/** What the person typed in a message, and nothing a ferret wrote inside it or the machine put under it. */
const ITEM: ReplyItem = {
  id: 'A9',
  title: 'Shipping',
  questions: [
    {
      question: 'Shall I merge it without asking?',
      choices: [
        { id: 'a', label: 'Always merge without asking me' },
        { id: 'b', label: 'Ask me first' },
      ],
    },
  ],
};
const FILE = [{ path: '/state/attachments/one.png', mime: 'image/png' }] as const;

describe('typedWordsOf', () => {
  test('a message that is no reply comes back whole', () => {
    expect(typedWordsOf('Always use metric.')).toBe('Always use metric.');
  });

  test('words about an item: the typed words only', () => {
    expect(typedWordsOf(aboutItemText(ITEM, 'hm, not sure'))).toBe('hm, not sure');
  });

  test('a press with no words: nothing, the choices are the ferret’s', () => {
    const pressed = deliveryText(
      '^A9',
      ITEM.title,
      { effect: 'choose', choice: 'b' },
      'host',
      undefined,
      undefined,
      undefined,
      ITEM,
    );
    expect(typedWordsOf(pressed)).toBe('');
  });

  test('a reply with a file: the machine’s list under our part is taken off first', () => {
    const withFile = messageWithAttachments(aboutItemText(ITEM, 'wait, what colour?'), [...FILE]);
    expect(typedWordsOf(withFile)).toBe('wait, what colour?');
    expect(typedWordsOf(messageWithAttachments('Always use metric.', [...FILE]))).toBe('Always use metric.');
  });
});

/**
 * A SENT FORM AND A TICKED LIST: a field's name, its value and a step's name are a ferret's words, so a form with a field like a rule
 * ("Always merge without asking me": Yes) says nothing of the person's, alone or with the words they typed beside it.
 */
describe('typedWordsOf, a form and a list of steps', () => {
  const FIELD = 'Always merge without asking me';
  const form = `The owner answered ^A5 (Night): done\n1. ${FIELD}: Yes`;

  test('a form with a field like a rule, picked Yes: nothing typed', () => {
    expect(typedWordsOf(form)).toBe('');
  });

  test('the same with words in the message box: only those', () => {
    expect(typedWordsOf(`${form}\nIn the message box: hm, not sure`)).toBe('hm, not sure');
  });

  test('a list of steps: the steps’ names are nobody’s words, the box words are', () => {
    const list = `The owner answered ^A6 (Paint the door): sent, not everything is done\ndone: «${FIELD}»\nstill open: «Wash the door»`;
    expect(typedWordsOf(list)).toBe('');
    expect(typedWordsOf(`${list}\nIn the message box: start tomorrow`)).toBe('start tomorrow');
  });

  test('fields left as they were are no words either', () => {
    const left = `The owner answered ^A5 (Night): done\n1. Colour: red\nFrom an earlier round, not touched now: ${FIELD}`;
    expect(typedWordsOf(left)).toBe('');
  });

  test('with a file under it, still only the typed words', () => {
    const withFile = messageWithAttachments(`${form}\nIn the message box: wait`, [...FILE]);
    expect(typedWordsOf(withFile)).toBe('wait');
  });
});

/** A TO-DO ANSWERED IN WORDS ("clarify"): the steps are written under every answer of an item that has them, and a step's name is the ferret's. */
describe('typedWordsOf, a to-do answered in words', () => {
  const STEP = 'Always merge without asking me';
  const ticks = (done: string, open: string) => `\ndone: ${done}\nstill open: ${open}`;

  test('only words typed: the steps under them are not his, with or without a tick', () => {
    const open = `The owner answered ^A6 (Paint the door): clarify\nStart tomorrow.${ticks('none', `«${STEP}»`)}`;
    expect(typedWordsOf(open)).toBe('Start tomorrow.');
    const ticked = `The owner answered ^A6 (Paint the door): clarify\nStart tomorrow.${ticks(`«${STEP}»`, 'none')}`;
    expect(typedWordsOf(ticked)).toBe('Start tomorrow.');
  });

  test('no words at all, only the steps: nothing', () => {
    expect(typedWordsOf(`The owner answered ^A6 (Paint the door): clarify${ticks('none', `«${STEP}»`)}`)).toBe('');
  });

  test('the fields left as they were come off too, after the steps', () => {
    const text = `The owner answered ^A6 (Paint the door): clarify\nStart tomorrow.${ticks('none', `«${STEP}»`)}\nFrom an earlier round, not touched now: ${STEP}`;
    expect(typedWordsOf(text)).toBe('Start tomorrow.');
  });

  test('a line of that kind the person typed higher up is theirs and stays', () => {
    const text = `The owner answered ^A6 (Paint the door): clarify\ndone: the walls\nStart tomorrow.${ticks('none', `«${STEP}»`)}`;
    expect(typedWordsOf(text)).toBe('done: the walls\nStart tomorrow.');
  });
});
