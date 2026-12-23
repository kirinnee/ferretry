/**
 * THE ONE READ OF THE DAEMON'S UPDATE STATE THE FIRST PAGE'S TWO PLACES SHARE (`home.needs` and `home.foot`).
 *
 * One store per client (a `WeakMap`): the first panel drawn reads `GET /v1/daemon/update` once, there is no timer, and it
 * reads again only when the daemon says a release is out or an update finished. A read that fails after a good one keeps the
 * good one; one that never worked is `failed`, never "up to date".
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useSyncExternalStore } from 'react';
import {
  type DaemonUpdateView,
  DaemonUpdateViewSchema,
  UpdateAvailable,
  UpdateFinished,
} from '../../contract/index.ts';

export type UpdatesHomeRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ok'; readonly view: DaemonUpdateView };

export interface UpdatesHomeStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => UpdatesHomeRead;
}

const READING: UpdatesHomeRead = { kind: 'reading' };
const FAILED: UpdatesHomeRead = { kind: 'failed' };

export function createUpdatesHomeStore(client: PluginClient): UpdatesHomeStore {
  const listeners = new Set<() => void>();
  let held: UpdatesHomeRead = READING;
  let stop: (() => void) | undefined;
  let live = false;
  const set = (next: UpdatesHomeRead): void => {
    held = next;
    for (const listener of [...listeners]) listener();
  };
  const read = async (): Promise<void> => {
    try {
      const view = DaemonUpdateViewSchema.parse(await client.call('GET /v1/daemon/update'));
      if (live) set({ kind: 'ok', view });
    } catch {
      if (live && held.kind !== 'ok') set(FAILED);
    }
  };
  return {
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) {
        live = true;
        void read();
        const offAvailable = client.subscribe(UpdateAvailable, () => void read());
        const offFinished = client.subscribe(UpdateFinished, () => void read());
        stop = () => {
          live = false;
          offAvailable();
          offFinished();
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

const stores = new WeakMap<object, UpdatesHomeStore>();

export function updatesHomeStore(client: PluginClient): UpdatesHomeStore {
  const known = stores.get(client);
  if (known !== undefined) return known;
  const made = createUpdatesHomeStore(client);
  stores.set(client, made);
  return made;
}

export function useUpdatesHomeRead(
  client: PluginClient,
  store: UpdatesHomeStore = updatesHomeStore(client),
): UpdatesHomeRead {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
