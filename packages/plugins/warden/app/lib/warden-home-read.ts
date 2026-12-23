/**
 * THE ONE READ OF THE WARDEN'S STATUS THE FIRST PAGE'S TWO PLACES SHARE (`home.needs` and `home.foot`).
 *
 * One store per client (a `WeakMap`), so two panels of this plugin ask the machine once, not twice. It reads when the first
 * panel is drawn, again each minute while one is shown (and the tab is visible), and stops with the last. A read that fails
 * after a good one keeps the good one for its lines, but once {@link WARDEN_HOME_FAILED_AFTER} polls in a row have failed (two
 * minutes) it says so (`newestFailed`) so the page can not say "nothing" on an old answer; one failed poll alone changes nothing
 * (no flicker). A read that never worked is `failed`, never an empty "all clear".
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { answeredNow, staleAfterGap, useComputerBack } from '@ferretry/app';
import { whenBackOnScreen } from '@ferretry/app/ui';
import { useSyncExternalStore } from 'react';
import type { WardenStatusView } from '../wire.ts';
import { every as repeatEvery } from './every.ts';
import { wardenClientOf } from './warden-client.ts';

/** `reading`: nothing came back yet. `failed`: the first read did not work. `ok`: the status as last read. */
export type WardenHomeRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  /** `checking`: from before the page was left or hidden, and its fresh poll is still out. */
  | { readonly kind: 'ok'; readonly status: WardenStatusView; readonly newestFailed?: true; readonly checking?: true };

export interface WardenHomeStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => WardenHomeRead;
  /** The computer came back after being down since `before`: poll now if the answer failed or is older than the gap. */
  readonly back: (before: number) => void;
  /** The person changed what the status says: poll now. */
  readonly again: () => void;
}

export interface WardenHomeOptions {
  readonly pollMs?: number;
  readonly isHidden?: () => boolean;
  readonly every?: (run: () => void, ms: number) => () => void;
  /** Tells when the tab is looked at again. */
  readonly whenShown?: (listener: () => void) => () => void;
}

/** A sweep changes on the warden's own schedule, minutes apart: a minute between reads keeps an idle page quiet. */
const WARDEN_HOME_POLL_MS = 60_000;

/** Failed polls in a row before the page says it could not check: two, so 2 × 60 s = two minutes (one is a blip, not a flicker). */
export const WARDEN_HOME_FAILED_AFTER = 2;

const READING: WardenHomeRead = { kind: 'reading' };
const FAILED: WardenHomeRead = { kind: 'failed' };

const documentShown = (listener: () => void): (() => void) =>
  typeof document === 'undefined' ? () => undefined : whenBackOnScreen(document)(listener);
const documentHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

export function createWardenHomeStore(
  client: PluginClient,
  {
    pollMs = WARDEN_HOME_POLL_MS,
    isHidden = documentHidden,
    every = repeatEvery,
    whenShown = documentShown,
  }: WardenHomeOptions = {},
): WardenHomeStore {
  const listeners = new Set<() => void>();
  let held: WardenHomeRead = READING;
  let stop: (() => void) | undefined;
  let live = false;
  let failures = 0;
  let lastOkAt: number | undefined;
  let inFlight = false;
  /** Only the newest read counts: an older one that lands late says what was so before. */
  let newest = 0;
  /** The computer came back while a poll was out: one more is made after it. */
  let again = false;
  let returning = false;

  const set = (next: WardenHomeRead): void => {
    held = next;
    for (const listener of [...listeners]) listener();
  };
  const poll = async (): Promise<void> => {
    if (isHidden()) return;
    inFlight = true;
    newest += 1;
    const turn = newest;
    try {
      const status = await wardenClientOf(client).status();
      if (turn !== newest) return;
      failures = 0;
      lastOkAt = Date.now();
      // One more read follows when the link came back meanwhile: this answer left before that, so it is not sure yet.
      if (live) set({ kind: 'ok', status, ...(again ? { checking: true } : {}) });
    } catch {
      if (turn !== newest) return;
      failures += 1;
      if (live && held.kind !== 'ok') set(FAILED);
      // An answer already in doubt needs no second failure.
      else if (live && held.kind === 'ok' && (held.checking === true || failures >= WARDEN_HOME_FAILED_AFTER))
        set({ kind: 'ok', status: held.status, newestFailed: true });
    } finally {
      if (turn === newest) {
        inFlight = false;
        if (again && live) {
          again = false;
          void poll();
        }
      }
    }
  };

  return {
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) {
        live = true;
        void poll();
        const cancel = every(() => void poll(), pollMs);
        // No poll is made while the tab is hidden, so the moment it is shown again is when the next one is due.
        const offShown = whenShown(() => {
          // A poll that was due while the tab was hidden was skipped, so an answer in doubt is read again however new it is.
          const inDoubt = held.kind === 'ok' && held.checking === true;
          if (answeredNow(lastOkAt, Date.now()) && !inDoubt) return;
          if (held.kind === 'ok') set({ ...held, checking: true });
          void poll();
        });
        stop = () => {
          live = false;
          cancel();
          offShown();
          // Nobody listens from here on: the next to draw this waits for a fresh poll before it may say "nothing".
          if (held.kind === 'ok') held = { ...held, checking: true };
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
    again: () => {
      if (inFlight) again = true;
      else void poll();
    },
    back: before => {
      if (!live || returning) return;
      returning = true;
      queueMicrotask(() => {
        returning = false;
        if (!live) return;
        if (!inFlight && !staleAfterGap(lastOkAt, before)) return;
        // What is held was read before the link came back: its lines may stand, "nothing" may not, until the new poll is in.
        if (held.kind === 'ok') set({ ...held, checking: true });
        if (inFlight) again = true;
        else void poll();
      });
    },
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
  // The computer comes back: one poll now, not at the next minute (only if it failed or is older than the gap).
  useComputerBack(before => store.back(before));
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
