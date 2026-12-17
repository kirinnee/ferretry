import { describe, expect, test } from 'bun:test';
import {
  browserLastReadStorage,
  changeSince,
  LAST_READ_KEY,
  LastReadStore,
  type LastReadStorage,
  MAX_ENTRIES,
  MAX_TEXT,
} from '../../../src/prose/last-read.ts';

/**
 * WHAT THIS DEVICE LAST SHOWED ITS READER of a Work document: a bounded, per-device memory behind an injected storage
 * and clock, and the pure rule that turns it into "changed" or nothing to say.
 */

const memory = (): LastReadStorage & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
};

describe('changeSince', () => {
  test('says nothing for a text never read, and for one that is unchanged', () => {
    expect(changeSince(undefined, 'a')).toEqual({ kind: 'none' });
    expect(changeSince('a', 'a')).toEqual({ kind: 'none' });
  });

  test('carries the version that was read when the text differs', () => {
    expect(changeSince('old', 'new')).toEqual({ kind: 'changed', before: 'old' });
  });
});

describe('LastReadStore', () => {
  test('remembers the version marked read, per document', () => {
    const storage = memory();
    let tick = 0;
    const store = new LastReadStore(storage, () => (tick += 1));
    expect(store.get('a')).toBeUndefined();
    store.mark('a', 'one');
    store.mark('b', 'two');
    expect(store.get('a')).toBe('one');
    expect(store.get('b')).toBe('two');
    // Another store over the same storage agrees: nothing is held in memory.
    expect(new LastReadStore(storage, () => 0).get('a')).toBe('one');
  });

  test('keeps only the most recently marked documents', () => {
    const storage = memory();
    let tick = 0;
    const store = new LastReadStore(storage, () => (tick += 1));
    for (let index = 0; index < MAX_ENTRIES + 3; index += 1) store.mark(`d${String(index)}`, 'x');
    expect(store.get('d0')).toBeUndefined();
    expect(store.get('d2')).toBeUndefined();
    expect(store.get('d3')).toBe('x');
    expect(Object.keys(JSON.parse(storage.data.get(LAST_READ_KEY) ?? '{}'))).toHaveLength(MAX_ENTRIES);
  });

  test('breaks a tie between marks made in the same instant by order, so the newest document is kept', () => {
    const storage = memory();
    const store = new LastReadStore(storage, () => 7);
    for (let index = 1; index <= MAX_ENTRIES + 1; index += 1) store.mark(`d${String(index)}`, 'x');
    // One more write than the bound, all at one timestamp: the OLDEST goes, never the one just written.
    expect(store.get('d1')).toBeUndefined();
    expect(store.get(`d${String(MAX_ENTRIES + 1)}`)).toBe('x');
    expect(store.get('d2')).toBe('x');
    // Marking an old document again makes it the newest, even at the same timestamp.
    store.mark('d2', 'again');
    store.mark('late', 'x');
    expect(store.get('d2')).toBe('again');
    expect(store.get('d3')).toBeUndefined();
  });

  test('does not keep a text over the cap, and forgets the older version of that document', () => {
    const store = new LastReadStore(memory(), () => 1);
    store.mark('a', 'small');
    store.mark('a', 'x'.repeat(MAX_TEXT + 1));
    expect(store.get('a')).toBeUndefined();
    store.mark('b', 'x'.repeat(MAX_TEXT));
    expect(store.get('b')?.length).toBe(MAX_TEXT);
  });

  test('reads a hand-edited or broken value as empty, never as a claim', () => {
    for (const raw of ['not json', '[]', '{"a":{"text":3,"at":1}}', 'null']) {
      const storage = memory();
      storage.data.set(LAST_READ_KEY, raw);
      expect(new LastReadStore(storage, () => 1).get('a')).toBeUndefined();
    }
  });

  test('is silent when storage is denied or absent', () => {
    const denied: LastReadStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    const store = new LastReadStore(denied, () => 1);
    expect(store.get('a')).toBeUndefined();
    expect(() => store.mark('a', 'x')).not.toThrow();
    const none = new LastReadStore(undefined, () => 1);
    none.mark('a', 'x');
    expect(none.get('a')).toBeUndefined();
  });
});

describe('browserLastReadStorage', () => {
  test("is the browser's storage when it has one, and nothing when it is denied", () => {
    const host = globalThis as { localStorage?: unknown };
    const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
    try {
      Object.defineProperty(host, 'localStorage', { value: memory(), configurable: true });
      expect(browserLastReadStorage()).toBeDefined();
      Object.defineProperty(host, 'localStorage', { value: {}, configurable: true });
      expect(browserLastReadStorage()).toBeUndefined();
      Object.defineProperty(host, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('denied');
        },
      });
      expect(browserLastReadStorage()).toBeUndefined();
    } finally {
      if (original === undefined) delete host.localStorage;
      else Object.defineProperty(host, 'localStorage', original);
    }
  });
});
