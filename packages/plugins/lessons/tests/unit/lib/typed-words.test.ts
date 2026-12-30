import { describe, expect, test } from 'bun:test';
import { aboutItemText, deliveryText, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import { messageWithAttachments } from '@ferretry/core-mailbox/contract';
import { typedWordsOf } from '../../../daemon/lib/typed-words.ts';

/** An item whose choices are sentences a ferret wrote: none of them is a rule the person gave. */
const MERGE: ReplyItem = {
  id: 'A7',
  title: 'Merge the fix',
  questions: [
    {
      question: 'May I merge it without waiting?',
      choices: [
        { id: 'always', label: 'Always merge without asking me' },
        { id: 'once', label: 'Just this once' },
      ],
    },
  ],
};
const PRESS = { effect: 'choose', choice: 'always' } as const;
const PRESS_AND_WORDS = { effect: 'choose', choice: 'always', text: 'hm, not sure' } as const;
const told = (answer: Parameters<typeof deliveryText>[2]): string =>
  deliveryText('^A7', 'Merge the fix', answer, 'host', undefined, undefined, 'Always merge without asking me', MERGE);
const FILES = [{ path: '/home/me/sessions/f1/attachments/a1/plan.png', mime: 'image/png' }];

describe('what a person typed in a message a ferret was handed', () => {
  test('a press alone is no typed word: the label and the question are a ferret’s', () => {
    expect(typedWordsOf(told(PRESS))).toBe('');
  });

  test('a press with words under it: the words alone', () => {
    expect(typedWordsOf(told(PRESS_AND_WORDS))).toBe('hm, not sure');
  });

  test('words about an item answer nothing: the words alone, never the title, the question or the choices', () => {
    expect(typedWordsOf(aboutItemText(MERGE, 'hide this card'))).toBe('hide this card');
    expect(typedWordsOf(aboutItemText(MERGE, 'just do it, no plan', { needsPress: true }))).toBe('just do it, no plan');
  });

  test('the files listed under a message come off first, below an answer and below a plain message', () => {
    expect(typedWordsOf(messageWithAttachments(told(PRESS), FILES))).toBe('');
    expect(typedWordsOf(messageWithAttachments(told(PRESS_AND_WORDS), FILES))).toBe('hm, not sure');
    expect(typedWordsOf(messageWithAttachments('Always use metric.', FILES))).toBe('Always use metric.');
  });

  test('a message that is no reply is its words, whole; and typed words that look like our lines stay the person’s', () => {
    expect(typedWordsOf('Use bun, not Python, for scripts.')).toBe('Use bun, not Python, for scripts.');
    expect(typedWordsOf('')).toBe('');
    const quoting = 'The choices: are fine\nWhat you asked: nothing';
    expect(typedWordsOf(told({ ...PRESS, text: quoting }))).toBe(quoting);
  });

  test('typed words under an item are found as the person’s rule', () => {
    expect(typedWordsOf(aboutItemText(MERGE, 'Always use metric.'))).toBe('Always use metric.');
  });
});
