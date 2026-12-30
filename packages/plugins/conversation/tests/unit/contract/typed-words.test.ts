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
