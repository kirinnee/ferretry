import { describe, expect, test } from 'bun:test';
import {
  browserHeightStorage,
  type HeightStorage,
  MAX_ENTRIES,
  MAX_HEIGHT,
  RENDERED_HEIGHT_KEY,
  RenderedHeights,
  textKey,
} from '../../../src/prose/rendered-height.ts';

/**
 * WHAT HEIGHT A WORK DOCUMENT WAS LAST DRAWN AT on this device: held in memory and in browser storage, bounded, and never
 * trusted when storage holds something that is not a height.
 */

const memory = (): HeightStorage & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};
const stored = (storage: { data: Map<string, string> }): Record<string, number> =>
  JSON.parse(storage.data.get(RENDERED_HEIGHT_KEY) ?? '{}');

describe('RenderedHeights', () => {
  test('remembers a height, to a hundredth of a pixel, and gives it back; an unknown key has none', () => {
    const storage = memory();
    const heights = new RenderedHeights(storage);
    expect(heights.get('a')).toBeUndefined();
    heights.remember('a', 120.2549);
    expect(heights.get('a')).toBe(120.25);
    expect(stored(storage)).toEqual({ a: 120.25 });
  });

  test('a height drawn again at the same value is still the most recent: it outlives older ones when the store is full', () => {
    const heights = new RenderedHeights(memory());
    for (let index = 0; index < MAX_ENTRIES; index++) heights.remember(`doc${String(index)}`, 100);
    heights.remember('doc0', 100);
    heights.remember(`doc${String(MAX_ENTRIES)}`, 100);
    expect(heights.get('doc0')).toBe(100);
    expect(heights.get('doc1')).toBeUndefined();
  });

  test('forgets everything on reset, in memory and in storage, and still works where storage is denied', () => {
    const storage = memory();
    const heights = new RenderedHeights(storage);
    heights.remember('a', 100);
    heights.reset();
    expect(heights.get('a')).toBeUndefined();
    expect(stored(storage)).toEqual({});
    expect(new RenderedHeights(storage).get('a')).toBeUndefined();
    const denied = new RenderedHeights({
      getItem: () => null,
      setItem: () => {
        throw new Error('denied');
      },
    });
    denied.remember('b', 50);
    denied.reset();
    expect(denied.get('b')).toBeUndefined();
    expect(new RenderedHeights(undefined).reset()).toBeUndefined();
  });

  test('a new store over the same storage (the next visit) finds what the last one drew', () => {
    const storage = memory();
    new RenderedHeights(storage).remember('a', 300);
    expect(new RenderedHeights(storage).get('a')).toBe(300);
  });

  test('keeps nothing that is not a sane height', () => {
    const storage = memory();
    const heights = new RenderedHeights(storage);
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, MAX_HEIGHT + 1]) heights.remember('a', bad);
    expect(heights.get('a')).toBeUndefined();
    expect(storage.data.size).toBe(0);
    heights.remember('a', MAX_HEIGHT);
    expect(heights.get('a')).toBe(MAX_HEIGHT);
  });

  test('writes nothing when the height did not change', () => {
    let writes = 0;
    const storage = {
      ...memory(),
      setItem: () => {
        writes += 1;
      },
    };
    const heights = new RenderedHeights(storage);
    heights.remember('a', 100);
    heights.remember('a', 100.001);
    expect(writes).toBe(1);
  });

  test('is bounded: only the most recently drawn documents are kept, and a redrawn one counts as recent', () => {
    const storage = memory();
    const heights = new RenderedHeights(storage);
    for (let index = 0; index < MAX_ENTRIES; index++) heights.remember(`doc${String(index)}`, 100 + index);
    heights.remember('doc0', 500);
    heights.remember('newest', 100);
    expect(heights.get('doc0')).toBe(500);
    expect(heights.get('doc1')).toBeUndefined();
    expect(Object.keys(stored(storage))).toHaveLength(MAX_ENTRIES);
  });

  test('reads at most the bound from what storage holds', () => {
    const storage = memory();
    const many = Object.fromEntries(Array.from({ length: MAX_ENTRIES + 5 }, (_, index) => [`k${String(index)}`, 10]));
    storage.data.set(RENDERED_HEIGHT_KEY, JSON.stringify(many));
    const heights = new RenderedHeights(storage);
    expect(heights.get('k0')).toBeUndefined();
    expect(heights.get(`k${String(MAX_ENTRIES + 4)}`)).toBe(10);
  });

  test('treats storage that holds junk, the wrong shape or an insane height as empty', () => {
    for (const junk of ['not json', '[1,2]', '{"a":"tall"}', '{"a":-3}', `{"a":${String(MAX_HEIGHT + 1)}}`]) {
      const storage = memory();
      storage.data.set(RENDERED_HEIGHT_KEY, junk);
      expect(new RenderedHeights(storage).get('a')).toBeUndefined();
    }
  });

  test('works from memory alone where storage is denied, throws on read, or is full on write', () => {
    expect(new RenderedHeights(undefined).get('a')).toBeUndefined();
    const none = new RenderedHeights(undefined);
    none.remember('a', 50);
    expect(none.get('a')).toBe(50);
    const unreadable = new RenderedHeights({
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => undefined,
    });
    expect(unreadable.get('a')).toBeUndefined();
    const full = new RenderedHeights({
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    });
    full.remember('a', 70);
    expect(full.get('a')).toBe(70);
  });
});

describe('textKey', () => {
  test('is the same for the same words and different for other words, whatever the length, and never a document key', () => {
    expect(textKey('a spec')).toBe(textKey('a spec'));
    expect(textKey('a spec')).not.toBe(textKey('a spic'));
    expect(textKey('')).toMatch(/^~[0-9a-z]+\.0$/u);
    expect(textKey('x'.repeat(5_000))).toMatch(/\.5000$/u);
  });
});

describe('browserHeightStorage', () => {
  const host = globalThis as { localStorage?: unknown };
  const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
  const restore = (): void => {
    if (original === undefined) delete host.localStorage;
    else Object.defineProperty(host, 'localStorage', original);
  };
  const set = (value: unknown): void => {
    Object.defineProperty(host, 'localStorage', { configurable: true, value });
  };

  test('is the browser’s own storage, or nothing where it is missing, incomplete or refuses to be read', () => {
    try {
      const own = memory();
      set(own);
      expect(browserHeightStorage()).toBe(own);
      set(undefined);
      expect(browserHeightStorage()).toBeUndefined();
      set({ getItem: () => null });
      expect(browserHeightStorage()).toBeUndefined();
      Object.defineProperty(host, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('denied');
        },
      });
      expect(browserHeightStorage()).toBeUndefined();
    } finally {
      restore();
    }
  });
});
