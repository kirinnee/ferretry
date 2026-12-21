import { afterEach, describe, expect, test } from 'bun:test';
import { hintSeen, rememberHint } from '../../../app/lib/voice-mode/talk-hint.ts';

/** The Talk button's one-time hint, on a device that keeps storage and on one that refuses it. */

const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const use = (storage: Pick<Storage, 'getItem' | 'setItem'>): void => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
};
afterEach(() => {
  if (before === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
  else Object.defineProperty(globalThis, 'localStorage', before);
});

describe('the Talk hint', () => {
  test('is not yet seen until it is dismissed', () => {
    const kept = new Map<string, string>();
    use({ getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) });
    expect(hintSeen()).toBe(false);
    rememberHint();
    expect(hintSeen()).toBe(true);
  });

  test('reads a refused storage as not seen, and dismissing does not throw', () => {
    const refuse = (): never => {
      throw new Error('denied');
    };
    use({ getItem: refuse, setItem: refuse });
    expect(hintSeen()).toBe(false);
    expect(() => rememberHint()).not.toThrow();
  });
});
