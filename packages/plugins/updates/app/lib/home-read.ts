/**
 * THE ONE READ OF THE DAEMON'S UPDATE STATE THE FIRST PAGE'S TWO PLACES SHARE (`home.needs` and `home.foot`).
 *
 * One store per client (a `WeakMap`): the first panel drawn reads `GET /v1/daemon/update` once, there is no timer, and it
 * reads again when the daemon says a release is out or an update finished, and once when the computer comes back after a gap
 * (only if the read failed or is older than the gap). A read that fails after a good one keeps the
 * good one; one that never worked is `failed`, never "up to date".
 */
import { staleAfterGap, useComputerBack } from '@ferretry/app';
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
  /** The computer came back after being down since `downSince`: read again if the read failed or is older than the gap. */
  readonly back: (downSince: number) => void;
}

const READING: UpdatesHomeRead = { kind: 'reading' };
const FAILED: UpdatesHomeRead = { kind: 'failed' };

export function createUpdatesHomeStore(client: PluginClient): UpdatesHomeStore {
  const listeners = new Set<() => void>();
  let held: UpdatesHomeRead = READING;
  let stop: (() => void) | undefined;
  let live = false;
  let lastOkAt: number | undefined;
  let inFlight = false;
  const set = (next: UpdatesHomeRead): void => {
    held = next;
    for (const listener of [...listeners]) listener();
  };
  const read = async (): Promise<void> => {
    inFlight = true;
    try {
      const view = DaemonUpdateViewSchema.parse(await client.call('GET /v1/daemon/update'));
      lastOkAt = Date.now();
      if (live) set({ kind: 'ok', view });
    } catch {
      if (live && held.kind !== 'ok') set(FAILED);
    } finally {
      inFlight = false;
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
    back: downSince => {
      // Both of this plugin's places hear the computer come back: the one read is made once, whoever asks first.
      if (live && !inFlight && staleAfterGap(lastOkAt, downSince)) void read();
    },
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
  // Its events are only heard while the feed is live: a release announced while it was down is read when it comes back.
  useComputerBack(downSince => store.back(downSince));
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
