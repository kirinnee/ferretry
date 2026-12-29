/**
 * SOLE OWNER of the `fy-board-view-v1` browser-storage key: which of the three ways to read the board (the Board's lanes,
 * the List or the Table) this device last chose on the board page.
 *
 * One device-wide choice, not per project and not per machine: it is a property of the reader's screen. A device that has
 * NEVER chosen holds `null`, and the page then starts the List on a phone and the Board on a wide screen (`boardViewIn`).
 * The ferret side panel keeps its own key (`board-side-view.ts`); this one is the board PAGE's.
 *
 * Its shape is `board-side-view.ts`'s: an injected storage, a defensive parse, a denied storage treated as an ordinary
 * browser condition, one identity-stable snapshot.
 */

import { BOARD_VIEWS, type BoardViewId } from './board-view.ts';

/** The sole browser-storage key for the board page's view. */
export const BOARD_VIEW_KEY = 'fy-board-view-v1';

/** The three ways to read the board that the head's switch offers; Tree, Dependencies and Archive are visits, never remembered. */
export const BOARD_BASES = ['kanban', 'list', 'table'] as const;
export type BoardBase = (typeof BOARD_BASES)[number];

/** Anything but the three known words is "never chosen": a stale or hand-edited value resets cleanly. */
export const parseBoardBase = (raw: string | null | undefined): BoardBase | null =>
  BOARD_BASES.find(base => base === raw) ?? null;

/** The view an address names, or null: an unknown `?view=` names nothing, and never decides for the page. */
export const askedBoardView = (value: string | null): BoardViewId | null =>
  BOARD_VIEWS.find(view => view === value) ?? null;

/**
 * The view in force. An address that names one wins and changes nothing that is remembered; else this device's last
 * choice; else the List on a phone and the Board on a wide screen.
 */
export const boardViewIn = (input: {
  readonly asked: BoardViewId | null;
  readonly remembered: BoardBase | null;
  readonly phone: boolean;
}): BoardViewId => input.asked ?? input.remembered ?? (input.phone ? 'list' : 'kanban');

/** The base the switch goes back to while another view is open: what this device chose, else what it would start on. */
export const boardBaseIn = (remembered: BoardBase | null, phone: boolean): BoardBase =>
  remembered ?? (phone ? 'list' : 'kanban');

export interface BoardViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): BoardViewStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: BoardViewStorage }).localStorage;
    return candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
};

/** The device's board view, shaped for `useSyncExternalStore`. */
export class BoardViewMemory {
  readonly #storage: BoardViewStorage | undefined;
  readonly #listeners = new Set<() => void>();
  #base: BoardBase | null | undefined;

  constructor(storage: BoardViewStorage | undefined = browserStorage()) {
    this.#storage = storage;
  }

  /** The choice in force (null: never chosen); the first read hydrates from storage. */
  snapshot = (): BoardBase | null => {
    if (this.#base === undefined) this.#base = this.#load();
    return this.#base;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Every board page on screen follows; a failed write still changes the view for the rest of the tab. */
  set(base: BoardBase): void {
    if (this.snapshot() === base) return;
    this.#base = base;
    try {
      this.#storage?.setItem(BOARD_VIEW_KEY, base);
    } catch {
      // Storage denied (private mode, quota): the in-memory choice still applies.
    }
    for (const listener of this.#listeners) listener();
  }

  #load(): BoardBase | null {
    try {
      return parseBoardBase(this.#storage?.getItem(BOARD_VIEW_KEY));
    } catch {
      return null;
    }
  }
}

/** The one memory a page without an injected one reads. */
export const boardViewMemory = new BoardViewMemory();
