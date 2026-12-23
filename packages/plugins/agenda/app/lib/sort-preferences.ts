/**
 * HOW THIS DEVICE SORTS THE AGENDA: what a swipe left and a swipe right do, what "Later" means when no time is picked, and
 * whether Skip and Later are swiped, in a menu or shown as buttons. Kept on THIS device only (one key in the browser's
 * storage, like `notification-filter.ts`); nothing here reaches a daemon. A broken or old value falls back to the default.
 *
 * Pure parts first (parse, merge, the moment a Later means), then the store and the one hook the deck and the item page read.
 */
import { useSyncExternalStore } from 'react';
import { LATER_CHOICES } from '../features/deck/later-times.ts';

export const SWIPE_ACTIONS = ['skip', 'later', 'nothing'] as const;
export type SwipeAction = (typeof SWIPE_ACTIONS)[number];

export const SHOW_MODES = ['swipe', 'menu', 'buttons'] as const;
export type ShowMode = (typeof SHOW_MODES)[number];

/** A time of day (minutes after midnight, local) a number of days ahead (0 = today). */
export interface LaterAt {
  readonly minute: number;
  readonly days: number;
}
export type LaterDefault = '1h' | '4h' | 'tomorrow-9' | LaterAt;

export interface SortPreferences {
  readonly left: SwipeAction;
  readonly right: SwipeAction;
  readonly later: LaterDefault;
  readonly show: ShowMode;
}

export const DEFAULT_SORT_PREFERENCES: SortPreferences = Object.freeze({
  left: 'skip',
  right: 'later',
  later: 'tomorrow-9',
  show: 'swipe',
});

export const SORT_PREFERENCES_KEY = 'fy-pwa-agenda-sort-v1';

const MINUTES_PER_DAY = 1_440;
const MAX_DAYS_AHEAD = 365;
const HOUR_MS = 3_600_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(all: readonly T[], value: unknown, fallback: T): T =>
  typeof value === 'string' && (all as readonly string[]).includes(value) ? (value as T) : fallback;

const parseLater = (value: unknown): LaterDefault => {
  if (value === '1h' || value === '4h' || value === 'tomorrow-9') return value;
  if (isRecord(value)) {
    const { minute, days } = value;
    if (
      typeof minute === 'number' &&
      Number.isInteger(minute) &&
      minute >= 0 &&
      minute < MINUTES_PER_DAY &&
      typeof days === 'number' &&
      Number.isInteger(days) &&
      days >= 0 &&
      days <= MAX_DAYS_AHEAD
    ) {
      return { minute, days };
    }
  }
  return DEFAULT_SORT_PREFERENCES.later;
};

/** Decode a stored record; each field falls back on its own. Never throws. */
export const parseSortPreferences = (raw: string | null): SortPreferences => {
  if (raw === null) return DEFAULT_SORT_PREFERENCES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_SORT_PREFERENCES;
  }
  if (!isRecord(parsed) || parsed.version !== 1) return DEFAULT_SORT_PREFERENCES;
  return {
    left: oneOf(SWIPE_ACTIONS, parsed.left, DEFAULT_SORT_PREFERENCES.left),
    right: oneOf(SWIPE_ACTIONS, parsed.right, DEFAULT_SORT_PREFERENCES.right),
    later: parseLater(parsed.later),
    show: oneOf(SHOW_MODES, parsed.show, DEFAULT_SORT_PREFERENCES.show),
  };
};

const PRESET_KEY = { '1h': 'hour', '4h': 'four-hours', 'tomorrow-9': 'tomorrow' } as const;

/** The moment a "Later" means, counted from `now` (local time). The three presets are the deck's own times (`later-times.ts`). */
export const laterUntil = (later: LaterDefault, now: Date): Date => {
  if (typeof later === 'string') {
    const choice = LATER_CHOICES.find(each => each.key === PRESET_KEY[later]);
    return choice === undefined ? new Date(now.getTime() + HOUR_MS * 24) : choice.at(now);
  }
  const at = later;
  const moment = new Date(now);
  moment.setDate(moment.getDate() + at.days);
  moment.setHours(Math.floor(at.minute / 60), at.minute % 60, 0, 0);
  // A time today that has passed means the next one: tomorrow at the same time.
  if (moment.getTime() <= now.getTime()) moment.setDate(moment.getDate() + 1);
  return moment;
};

export interface SortStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** One synchronously readable store; its snapshot is identity-stable between real changes (`useSyncExternalStore`). */
export class SortPreferencesStore {
  readonly #storage: SortStorage | null;
  readonly #listeners = new Set<() => void>();
  #snapshot: SortPreferences;

  constructor(storage: SortStorage | null = null) {
    this.#storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(SORT_PREFERENCES_KEY) ?? null;
    } catch {
      // Denied storage is an ordinary browser mode; memory state still works.
    }
    this.#snapshot = parseSortPreferences(raw);
  }

  readonly get = (): SortPreferences => this.#snapshot;

  set(patch: Partial<SortPreferences>): SortPreferences {
    const next = parseSortPreferences(JSON.stringify({ version: 1, ...this.#snapshot, ...patch }));
    this.#snapshot = next;
    try {
      this.#storage?.setItem(SORT_PREFERENCES_KEY, JSON.stringify({ version: 1, ...next }));
    } catch {
      // Private mode and exhausted quota must not break the live store.
    }
    for (const listener of [...this.#listeners]) listener();
    return next;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
}

const browserStorage = (): SortStorage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

let made: SortPreferencesStore | undefined;

/** The one store of this device, made on first use. */
export const sortPreferencesStore = (): SortPreferencesStore => {
  made ??= new SortPreferencesStore(browserStorage());
  return made;
};

/** Forget the made store (the unit tier runs many pages in one process). */
export const resetSortPreferencesStore = (): void => {
  made = undefined;
};

/** Live: the deck and the item page read it here; a change in Settings shows with no reload. */
export const useSortPreferences = (): SortPreferences => {
  const store = sortPreferencesStore();
  return useSyncExternalStore(store.subscribe, store.get, store.get);
};
