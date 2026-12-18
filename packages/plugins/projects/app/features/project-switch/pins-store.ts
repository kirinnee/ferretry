/**
 * THE PINNED PROJECTS, KEPT ON THIS DEVICE (never daemon data): how this person likes to reach their projects.
 *
 * A pin is a per-device preference (Projects design: "Pin a project"). The list is one stored record under one key, read
 * back through the app's record reader so a damaged or foreign value reads as "nothing pinned". When the browser refuses
 * storage the pins still hold for this page, they just do not survive a reload. Live across this tab (a change event) and
 * every other tab (the storage event).
 */
import { type KeyValueStore, localKey, readRecord, writeRecord } from '@ferretry/app';
import { useSyncExternalStore } from 'react';
import { PinsSchema, togglePin } from './switch-model.ts';

export interface PinsStore {
  readonly subscribe: (onChange: () => void) => () => void;
  /** The pinned keys, in the order they were pinned; the same array until something changes. */
  readonly snapshot: () => readonly string[];
  readonly toggle: (key: string) => void;
}

export const PINS_KEY = localKey('projects', 'pins');
const NO_PINS: readonly string[] = Object.freeze([]);

/** Browser privacy settings may make even touching localStorage throw. */
const browserStorage = (): KeyValueStore | null => {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
};

export const createPinsStore = (
  storage: () => KeyValueStore | null = browserStorage,
  key: string = PINS_KEY,
): PinsStore => {
  const changeEvent = `ferretry:pins-change:${key}`;
  /** Null until read, and again after another tab wrote. */
  let held: readonly string[] | null = null;
  const snapshot = (): readonly string[] => {
    if (held === null) held = readRecord(storage(), key, PinsSchema) ?? NO_PINS;
    return held;
  };
  const subscribe = (onChange: () => void): (() => void) => {
    // A subscription is made by an effect, which runs in a browser only.
    const target = window;
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== key) return;
      held = null;
      onChange();
    };
    target.addEventListener(changeEvent, onChange);
    target.addEventListener('storage', onStorage);
    return () => {
      target.removeEventListener(changeEvent, onChange);
      target.removeEventListener('storage', onStorage);
    };
  };
  const toggle = (pinKey: string): void => {
    held = togglePin(snapshot(), pinKey);
    writeRecord(storage(), key, held);
    window.dispatchEvent(new Event(changeEvent));
  };
  return { subscribe, snapshot, toggle };
};

/** This device's one pins store. */
export const devicePins: PinsStore = createPinsStore();

/** The live pins, and the one act on them. */
export const useProjectPins = (
  store: PinsStore = devicePins,
): { readonly pins: readonly string[]; readonly toggle: (key: string) => void } => ({
  pins: useSyncExternalStore(store.subscribe, store.snapshot),
  toggle: store.toggle,
});
