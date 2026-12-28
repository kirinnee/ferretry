/**
 * SOLE OWNER of the `fy-board-list-folds-v1` browser-storage key: which groups of the List this device folded or opened, kept
 * per board (the board page's project, or every project). A group nobody touched stands as it starts: Done folded, the rest
 * open. Its shape is `board-view-memory.ts`'s: an injected storage, a defensive parse, a denied storage is no harm.
 */

const BOARD_LIST_FOLDS_KEY = 'fy-board-list-folds-v1';

/** Group id → folded, for one board. */
type FoldChoices = Readonly<Record<string, boolean>>;
type AllFolds = Readonly<Record<string, FoldChoices>>;

export interface FoldStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const NONE: AllFolds = Object.freeze({});

/** This browser's storage; undefined where there is none or it is denied. */
export const browserStorage = (): FoldStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: FoldStorage }).localStorage;
    return candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
};

/** Anything that is not an object of objects of booleans reads as "nothing chosen". */
const parseFolds = (raw: string | null | undefined): AllFolds => {
  if (raw === null || raw === undefined) return NONE;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return NONE;
    const out: Record<string, FoldChoices> = {};
    for (const [board, choices] of Object.entries(parsed)) {
      if (typeof choices !== 'object' || choices === null || Array.isArray(choices)) continue;
      const kept: Record<string, boolean> = {};
      for (const [group, folded] of Object.entries(choices)) if (typeof folded === 'boolean') kept[group] = folded;
      out[board] = kept;
    }
    return out;
  } catch {
    return NONE;
  }
};

export class BoardListFolds {
  readonly #storage: FoldStorage | undefined;
  readonly #listeners = new Set<() => void>();
  #all: AllFolds | undefined;

  constructor(storage: FoldStorage | undefined = browserStorage()) {
    this.#storage = storage;
  }

  /** Everything this device chose; identity-stable until a fold changes. */
  snapshot = (): AllFolds => {
    if (this.#all === undefined) {
      try {
        this.#all = parseFolds(this.#storage?.getItem(BOARD_LIST_FOLDS_KEY));
      } catch {
        this.#all = NONE;
      }
    }
    return this.#all;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Folds or opens one group of one board; a failed write still holds for the rest of the tab. */
  set(board: string, group: string, folded: boolean): void {
    const all = this.snapshot();
    if (all[board]?.[group] === folded) return;
    this.#all = { ...all, [board]: { ...(all[board] ?? {}), [group]: folded } };
    try {
      this.#storage?.setItem(BOARD_LIST_FOLDS_KEY, JSON.stringify(this.#all));
    } catch {
      // Storage denied (private mode, quota): the choice still applies in this tab.
    }
    for (const listener of this.#listeners) listener();
  }
}

/** The one memory a page without an injected one reads. */
export const boardListFolds = new BoardListFolds();
