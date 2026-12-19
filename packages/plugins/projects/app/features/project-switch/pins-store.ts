/**
 * THE PINNED PROJECTS, KEPT ON THIS DEVICE (never daemon data): how this person likes to reach their projects.
 *
 * A pin is a per-device preference (Projects design: "Pin a project"). The list is one stored record under one key, read
 * back through the app's record reader so a damaged or foreign value reads as "nothing pinned". When the browser refuses
 * storage the pins still hold for this page, they just do not survive a reload. Live across this tab (a change event) and
 * every other tab (the storage event).
 */
import { type KeyValueStore, localKey } from '@ferretry/app';
import { useSyncExternalStore } from 'react';
import { PinsSchema, togglePin } from './switch-model.ts';
import { browserStorage, devicePreference } from './device-preference.ts';

export interface PinsStore {
  readonly subscribe: (onChange: () => void) => () => void;
  /** The pinned keys, in the order they were pinned; the same array until something changes. */
  readonly snapshot: () => readonly string[];
  readonly toggle: (key: string) => void;
}

export const PINS_KEY = localKey('projects', 'pins');
const NO_PINS: readonly string[] = Object.freeze([]);

export const createPinsStore = (
  storage: () => KeyValueStore | null = browserStorage,
  key: string = PINS_KEY,
): PinsStore => {
  const record = devicePreference<readonly string[]>(PinsSchema, NO_PINS, storage, key);
  return {
    subscribe: record.subscribe,
    snapshot: record.snapshot,
    toggle: pinKey => record.update(pins => togglePin(pins, pinKey)),
  };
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
