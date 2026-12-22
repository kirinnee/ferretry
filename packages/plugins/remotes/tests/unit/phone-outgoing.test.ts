import { describe, expect, test } from 'bun:test';
import { checked } from '../../agent/phones/outgoing.ts';
import type { WorkerMessage } from '../../contract/index.ts';

describe('everything the worker sends is checked against the channel’s own table', () => {
  test('a message that fits goes as it is', () => {
    const message: WorkerMessage = { t: 'ended', phone: 'emulator-5554' };
    expect(checked(message)).toEqual({ send: message });
  });

  test('a tree that does not parse is dropped, and its request is still answered', () => {
    const bad = {
      t: 'tree',
      req: 7,
      nodes: [{ ref: 'e1', role: 'x', label: 'a'.repeat(900), bounds: [0, 0, 1, 1] }],
    } as WorkerMessage;
    expect(checked(bad)).toEqual({
      dropped: 'tree',
      send: { t: 'result', req: 7, ok: false, sentence: 'The phone gave an answer that could not be sent.' },
    });
  });

  test('a phones list with a phone that does not fit is dropped whole, naming the kind only', () => {
    const bad = {
      t: 'phones',
      phones: [{ id: 'a', kind: 'android', name: 'x', width: 99_999, height: 10 }],
    } as WorkerMessage;
    expect(checked(bad)).toEqual({ dropped: 'phones' });
  });
});
