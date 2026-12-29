/**
 * THE RECORD OF WHAT THIS DEVICE READ (`app/lib/item-work-read.ts`), through the failures a browser really has: a private window with no
 * storage, a store that refuses or throws, a list or a record somebody left in a shape this build does not know. Each case is something the
 * owner would see in the spec tab: a line that says "first time" when it is not true, a comparison that is lost, or a tab that breaks.
 * Made-up words only.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { browserKeeper, KEPT, noteEnd, noteRead, type ReadKeeper } from '../../../app/lib/item-work-read.ts';

const COPY = 'fy:board:item-work-spec:d1:F1';
const INDEX = 'fy:board:item-work-index';
const A = { version: 1, markdown: 'A round lid.' };
const B = { version: 2, markdown: 'A square lid.' };

const memory = (): ReadKeeper & { readonly map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: key => void map.delete(key),
  };
};

/** The same keeper with one door that throws: `get` and `set` name the key whose read or write is refused, `remove` any removal. */
const refusing = (
  inner: ReadKeeper,
  doors: { readonly get?: string; readonly set?: boolean; readonly remove?: boolean },
): ReadKeeper => ({
  getItem: key => {
    if (key === doors.get) throw new Error('refused');
    return inner.getItem(key);
  },
  setItem: (key, value) => {
    if (doors.set === true) throw new Error('refused');
    inner.setItem(key, value);
  },
  removeItem: key => {
    if (doors.remove === true) throw new Error('refused');
    inner.removeItem(key);
  },
});

describe('the keeper a browser has', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  afterEach(() => {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', original);
  });

  it('is the browser’s own storage when there is one', () => {
    const storage = memory();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    expect(browserKeeper()).toBe(storage);
  });

  it('is none where there is no storage at all, so the tab draws no comparison and nothing breaks', () => {
    Reflect.deleteProperty(globalThis, 'localStorage');
    expect(browserKeeper()).toBeNull();
    expect(noteRead(browserKeeper(), 'd1', 'F1', A)).toEqual({ kind: 'none' });
  });

  it('is none in a private window, where even touching the storage throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      },
    });
    expect(browserKeeper()).toBeNull();
  });
});

describe('a list of kept tasks this build cannot read', () => {
  it('says nothing, never "first time", when the list is refused to be read', () => {
    const inner = memory();
    expect(noteRead(refusing(inner, { get: INDEX }), 'd1', 'F1', A)).toEqual({ kind: 'none' });
  });

  it('says nothing when the list is not a list, or is the word null', () => {
    for (const raw of ['{"list":"F1"}', 'null', '[1,2]', '"text"']) {
      const store = memory();
      store.map.set(INDEX, raw);
      expect(noteRead(store, 'd1', 'F1', A), raw).toEqual({ kind: 'none' });
    }
  });

  it('keeps the tasks it can read and lets go of what is not a task name, and still knows what it knows', () => {
    const store = memory();
    store.map.set(INDEX, JSON.stringify({ list: ['fy:board:item-work-spec:d1:F9', 7, null], dropped: false }));
    expect(noteRead(store, 'd1', 'F1', A)).toEqual({ kind: 'first' });
    expect(JSON.parse(store.map.get(INDEX) ?? '{}')).toEqual({
      list: ['fy:board:item-work-spec:d1:F9', COPY],
      dropped: false,
    });
  });
});

describe('a record of one task this build cannot read', () => {
  it('is no record: no older copy is invented, and the record is made again from what is on screen', () => {
    for (const raw of [
      '5',
      'null',
      '"text"',
      '{}',
      '{"read":{"version":1.5,"markdown":"x"}}',
      '{"read":{"version":1}}',
    ]) {
      const store = memory();
      store.map.set(COPY, raw);
      // Only that no comparison is made up is pinned: whether the tab then says "first time" or nothing is for the program to decide.
      expect(['first', 'none'], raw).toContain(noteRead(store, 'd1', 'F1', A).kind);
      expect(JSON.parse(store.map.get(COPY) ?? '{}')).toEqual({ read: A, before: null });
    }
  });

  it('keeps the copy it read and drops an older one it cannot read, so the same version is "again" with no comparison', () => {
    const store = memory();
    store.map.set(COPY, JSON.stringify({ read: B, before: { version: 'one', markdown: 4 } }));
    expect(noteRead(store, 'd1', 'F1', B)).toEqual({ kind: 'again', before: null });
  });

  it('says nothing when the record cannot even be read from the storage', () => {
    const store = memory();
    expect(noteRead(refusing(store, { get: COPY }), 'd1', 'F1', A)).toEqual({ kind: 'none' });
    expect(store.map.size).toBe(0);
  });
});

describe('the end of a text', () => {
  it('is kept for that very text alone, and a next version begins unread', () => {
    const store = memory();
    // Never opened here: there is nothing its end could belong to.
    noteEnd(store, 'd1', 'F1', A);
    expect(store.map.size).toBe(0);
    noteRead(store, 'd1', 'F1', A);
    noteEnd(store, 'd1', 'F1', B);
    noteEnd(store, 'd1', 'F1', { ...A, markdown: 'Another lid.' });
    noteEnd(store, undefined, 'F1', A);
    noteEnd(null, 'd1', 'F1', A);
    expect(noteRead(store, 'd1', 'F1', A)).toStrictEqual({ kind: 'again', before: null });
    noteEnd(store, 'd1', 'F1', A);
    expect(noteRead(store, 'd1', 'F1', A)).toEqual({ kind: 'again', before: null, end: true });
    expect(noteRead(store, 'd1', 'F1', { ...A, markdown: 'Another lid.' })).toStrictEqual({
      kind: 'again',
      before: null,
    });
    noteRead(store, 'd1', 'F1', B);
    expect(noteRead(store, 'd1', 'F1', B)).toStrictEqual({ kind: 'again', before: A });
  });

  it('that cannot be kept is asked for again, and nothing breaks', () => {
    const store = memory();
    noteRead(store, 'd1', 'F1', A);
    noteEnd(refusing(store, { set: true }), 'd1', 'F1', A);
    expect(noteRead(store, 'd1', 'F1', A)).toStrictEqual({ kind: 'again', before: null });
  });
});

describe('a store that refuses', () => {
  it('still says "again" for a version read before, with its comparison, when the order of the kept tasks cannot be saved', () => {
    const store = memory();
    noteRead(store, 'd1', 'F1', A);
    noteRead(store, 'd1', 'F1', B);
    const refused = refusing(store, { set: true });
    expect(noteRead(refused, 'd1', 'F1', B)).toEqual({ kind: 'again', before: A });
  });

  it('says nothing about a new task when letting go of an old copy is refused, because "first time" is then not known', () => {
    const store = memory();
    for (let task = 0; task < KEPT; task += 1) noteRead(store, 'd1', `T${task}`, A);
    const refused = refusing(store, { remove: true });
    expect(noteRead(refused, 'd1', 'F1', A)).toEqual({ kind: 'none' });
  });
});
