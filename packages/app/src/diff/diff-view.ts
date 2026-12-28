import { type RefCallback, useCallback, useSyncExternalStore, useState } from 'react';
import { z } from 'zod';
import { APP_STORAGE } from '../storage/names.ts';
import { type KeyValueStore, readRecord, removeRecord, writeRecord } from '../storage/records.ts';

/**
 * HOW THIS DEVICE READS A DIFF: ONE choice for every diff in the app (a pull request's files, a ferret's changes), kept here and never on a
 * daemon. Nothing chosen: split where there is room, long lines wrapped, files as code.
 */
export interface DiffView {
  /** The old and the new text beside each other. Only WANTED: a box too narrow for it draws one column and leaves the choice alone. */
  readonly split: boolean;
  /** A long line goes on in the next one; off, it runs on and the file scrolls sideways. */
  readonly wrap: boolean;
  /** A file that can be drawn (Markdown, a picture) is drawn, before and after; off, its lines are shown as any file's. */
  readonly drawn: boolean;
}

const USUAL: DiffView = { split: true, wrap: true, drawn: false };

const StoredSchema = z.strictObject({
  split: z.boolean().optional(),
  wrap: z.boolean().optional(),
  drawn: z.boolean().optional(),
});

function deviceStorage(): KeyValueStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

class DiffViewState {
  readonly #listeners = new Set<() => void>();
  #view: DiffView | undefined;

  readonly get = (): DiffView => {
    if (this.#view === undefined) {
      const kept = readRecord(deviceStorage(), APP_STORAGE.diffView, StoredSchema);
      this.#view = {
        split: kept?.split ?? USUAL.split,
        wrap: kept?.wrap ?? USUAL.wrap,
        drawn: kept?.drawn ?? USUAL.drawn,
      };
    }
    return this.#view;
  };

  readonly set = (change: Partial<DiffView>): void => {
    this.#view = { ...this.get(), ...change };
    writeRecord(deviceStorage(), APP_STORAGE.diffView, this.#view);
    for (const listener of this.#listeners) listener();
  };

  /** As if nobody had chosen (a test starts clean). */
  forget(): void {
    this.#view = undefined;
    removeRecord(deviceStorage(), APP_STORAGE.diffView);
    for (const listener of this.#listeners) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    // Another tab of this device chose: take it on.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== APP_STORAGE.diffView) return;
      this.#view = undefined;
      listener();
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      this.#listeners.delete(listener);
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  };
}

/** The one every diff shares. */
export const diffView = new DiffViewState();

/** This device's choice, read again when it changes. */
export const useDiffView = (): DiffView => useSyncExternalStore(diffView.subscribe, diffView.get, () => USUAL);

/** Two halves of a diff need this much width to be read: about 28 letters of code each. The pull request page leaves its files a little more. */
export const SPLIT_FROM = 560;
/** Once split, it stays split until this much is gone: a scroll bar that comes and goes never makes it jump. */
const SPLIT_SLACK = 24;

/**
 * Whether a box is wide enough for two halves: the BOX, not the window, because a diff also stands in a side panel of any width.
 * `guess` answers until the box has been measured (and where nothing can be).
 */
export function useSplitRoom(guess: boolean): { readonly box: RefCallback<HTMLElement>; readonly room: boolean } {
  const [measured, setMeasured] = useState<boolean | undefined>(undefined);
  const box = useCallback((node: HTMLElement | null) => {
    if (node === null) return undefined;
    const read = (): void => {
      const width = node.getBoundingClientRect().width;
      // A box that is not drawn (a hidden tab) says nothing about the room it will have.
      if (width > 0) setMeasured(was => width >= (was === true ? SPLIT_FROM - SPLIT_SLACK : SPLIT_FROM));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { box, room: measured ?? guess };
}
