import { describe, expect, it } from 'bun:test';

import {
  DEFAULT_SORT_PREFERENCES,
  laterUntil,
  parseSortPreferences,
  resetSortPreferencesStore,
  SORT_PREFERENCES_SLOT,
  SortPreferencesStore,
  sortPreferencesStore,
} from '../../../app/lib/sort-preferences.ts';

const memory = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('parseSortPreferences', () => {
  it('has the owner defaults: left skip, right later, tomorrow 9, swipe', () => {
    expect(parseSortPreferences(null)).toEqual({ left: 'skip', right: 'later', later: 'tomorrow-9', show: 'swipe' });
  });

  it('falls back on garbage, on an old version and per field', () => {
    expect(parseSortPreferences('{nope')).toEqual(DEFAULT_SORT_PREFERENCES);
    expect(parseSortPreferences('{"version":0,"left":"nothing"}')).toEqual(DEFAULT_SORT_PREFERENCES);
    const got = parseSortPreferences(
      '{"version":1,"left":"nothing","right":"bogus","later":{"minute":99999,"days":1},"show":"menu"}',
    );
    expect(got).toEqual({ left: 'nothing', right: 'later', later: 'tomorrow-9', show: 'menu' });
  });

  it('keeps a good custom time', () => {
    const got = parseSortPreferences('{"version":1,"later":{"minute":480,"days":2}}');
    expect(got.later).toEqual({ minute: 480, days: 2 });
  });
});

describe('laterUntil', () => {
  const now = new Date(2026, 11, 23, 14, 30);
  it('adds hours', () => {
    expect(laterUntil('1h', now).getTime() - now.getTime()).toBe(3_600_000);
    expect(laterUntil('4h', now).getTime() - now.getTime()).toBe(4 * 3_600_000);
  });
  it('tomorrow 9 is the next local 9:00', () => {
    expect(laterUntil('tomorrow-9', now)).toEqual(new Date(2026, 11, 24, 9, 0));
  });
  it('a time today that has passed rolls to tomorrow', () => {
    expect(laterUntil({ minute: 9 * 60, days: 0 }, now)).toEqual(new Date(2026, 11, 24, 9, 0));
    expect(laterUntil({ minute: 18 * 60, days: 0 }, now)).toEqual(new Date(2026, 11, 23, 18, 0));
    expect(laterUntil({ minute: 480, days: 3 }, now)).toEqual(new Date(2026, 11, 26, 8, 0));
  });
});

describe('SortPreferencesStore', () => {
  it('persists a change, tells listeners and keeps the snapshot stable until then', () => {
    const storage = memory();
    const store = new SortPreferencesStore(storage);
    const before = store.get();
    expect(store.get()).toBe(before);
    let heard = 0;
    store.subscribe(() => heard++);
    store.set({ left: 'later', show: 'buttons' });
    expect(heard).toBe(1);
    expect(store.get()).toMatchObject({ left: 'later', right: 'later', show: 'buttons' });
    expect(new SortPreferencesStore(storage).get()).toEqual(store.get());
    expect(storage.data.has(SORT_PREFERENCES_SLOT)).toBe(true);
  });

  it('works where the browser refuses its storage: the choice holds for this visit, and a listener that left hears nothing', () => {
    const refused = (): never => {
      throw new Error('The browser refuses its storage.');
    };
    const store = new SortPreferencesStore({ getItem: refused, setItem: refused });
    expect(store.get()).toEqual(DEFAULT_SORT_PREFERENCES);
    let heard = 0;
    const leave = store.subscribe(() => heard++);
    expect(store.set({ show: 'menu' }).show).toBe('menu');
    leave();
    store.set({ show: 'buttons' });
    expect(store.get().show).toBe('buttons');
    expect(heard).toBe(1);
  });

  it('is made even where asking for the storage throws', () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('The browser refuses its storage.');
      },
    });
    try {
      resetSortPreferencesStore();
      expect(sortPreferencesStore().get()).toEqual(DEFAULT_SORT_PREFERENCES);
    } finally {
      if (before === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
      else Object.defineProperty(globalThis, 'localStorage', before);
      resetSortPreferencesStore();
    }
  });

  it('works with no storage', () => {
    const store = new SortPreferencesStore(null);
    expect(store.set({ right: 'nothing' }).right).toBe('nothing');
  });
});
