/**
 * THE ONE READ OF THE WARDEN'S STATUS THE FIRST PAGE'S TWO PLACES SHARE (`home.needs` and `home.foot`).
 *
 * One store per client (a `WeakMap`), so two panels of this plugin ask the machine once, not twice. It reads when the first
 * panel is drawn, again each minute while one is shown (and the tab is visible), and stops with the last. A read that fails
 * after a good one keeps the good one (the page says what it last knew); a read that never worked says so: it is `failed`,
 * never an empty "all clear".
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { useSyncExternalStore } from 'react';
import type { WardenStatusView } from '../wire.ts';
import { every as repeatEvery } from './every.ts';
import { wardenClientOf } from './warden-client.ts';

/** `reading`: nothing came back yet. `failed`: the first read did not work. `ok`: the status as last read. */
export type WardenHomeRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ok'; readonly status: WardenStatusView };

export interface WardenHomeStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => WardenHomeRead;
}

export interface WardenHomeOptions {
  readonly pollMs?: number;
  readonly isHidden?: () => boolean;
  readonly every?: (run: () => void, ms: number) => () => void;
}

/** A sweep changes on the warden's own schedule, minutes apart: a minute between reads keeps an idle page quiet. */
export const WARDEN_HOME_POLL_MS = 60_000;

const READING: WardenHomeRead = { kind: 'reading' };
const FAILED: WardenHomeRead = { kind: 'failed' };

const documentHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

export function createWardenHomeStore(
  client: PluginClient,
  { pollMs = WARDEN_HOME_POLL_MS, isHidden = documentHidden, every = repeatEvery }: WardenHomeOptions = {},
): WardenHomeStore {
  const listeners = new Set<() => void>();
  let held: WardenHomeRead = READING;
  let stop: (() => void) | undefined;
  let live = false;

  const set = (next: WardenHomeRead): void => {
    held = next;
    for (const listener of [...listeners]) listener();
  };
  const poll = async (): Promise<void> => {
    if (isHidden()) return;
    try {
      const status = await wardenClientOf(client).status();
      if (live) set({ kind: 'ok', status });
    } catch {
      if (live && held.kind !== 'ok') set(FAILED);
    }
  };

  return {
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) {
        live = true;
        void poll();
        const cancel = every(() => void poll(), pollMs);
        stop = () => {
          live = false;
          cancel();
        };
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
    snapshot: () => held,
  };
}

const stores = new WeakMap<object, WardenHomeStore>();

/** The shared store of one client: every panel of this plugin on that machine reads through it. */
export function wardenHomeStore(client: PluginClient): WardenHomeStore {
  const known = stores.get(client);
  if (known !== undefined) return known;
  const made = createWardenHomeStore(client);
  stores.set(client, made);
  return made;
}

export function useWardenHomeRead(
  client: PluginClient,
  store: WardenHomeStore = wardenHomeStore(client),
): WardenHomeRead {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
