/**
 * THE FERRET LIST, ASKED FOR (the path before Device Sync, and still the one an older daemon, a refused stream and a machine with
 * more running ferrets than the sync window holds read through): read on mount, re-read whenever `ferrets.changed` is heard.
 * It does nothing while it is not `enabled`.
 *
 * THE ROWS BELONG TO THEIR CLIENT AND GENERATION. What a machine answered is never drawn under another machine's name: a new
 * client starts from nothing (a switch of machine makes one), and so does a wipe of the device's memory (a new generation of
 * the store), whatever the old one last said.
 *
 * KEYED BY THE CLIENT, NOT THE ROUTE. The list sits in the side column, which re-renders on every navigation (the open
 * ferret is route-driven); reading in an effect keyed by the route would re-read `GET /v1/ferrets` on every click.
 *
 * HELD FIRST. The device's own copy of the list (the route is `keep: true`) is drawn the moment it is read, before any
 * request answers; the live read then confirms it (a `304`) or replaces it, and a failed read leaves the held rows drawn
 * under the stale sentence.
 *
 * COALESCED: at most one read in flight and one queued, however many events arrive. A `gone` event drops its row at
 * once, without waiting for the read. A failed re-read keeps the rows on screen and says they may be stale.
 */

import { type ReadPress, readPress } from '@ferretry/app/ui';
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import { useViewPlace } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FerretsChanged, type ListedFerret } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { peekFerretList, readFerretList } from './list-wire.ts';

/** What the list says when a re-read failed but earlier rows are still drawn. */
export const STALE_LIST = 'the ferret list could not be refreshed — these ferrets may be out of date';

type FerretListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  /** `heldAt`: the rows are the ones this device held (saved at that epoch ms) and the daemon has not yet answered. */
  | {
      readonly kind: 'ready';
      readonly ferrets: readonly ListedFerret[];
      readonly stale: boolean;
      readonly heldAt?: number;
      /** A change was heard while this read was out: it may have left before it, and one more read follows. */
      readonly behind?: true;
    };

export interface UsePolledList {
  readonly read: FerretListState;
  /** Reads again now (a pin just changed a row). */
  readonly retry: () => void;
  /** The Retry button: reads again as the person's own press, so the passkey prompt can open. */
  readonly press: () => void;
}

const LOADING: FerretListState = { kind: 'loading' };

const sentenceOf = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export function usePolledList(client: LiveFerretsClient, enabled: boolean, generation = 0): UsePolledList {
  const [owned, setOwned] = useState<{
    readonly client: LiveFerretsClient;
    readonly generation: number;
    readonly read: FerretListState;
  }>({ client, generation, read: LOADING });
  const read = owned.client === client && owned.generation === generation ? owned.read : LOADING;
  const setRead = useCallback(
    (next: FerretListState | ((previous: FerretListState) => FerretListState)): void =>
      setOwned(held => {
        const previous = held.client === client && held.generation === generation ? held.read : LOADING;
        return { client, generation, read: typeof next === 'function' ? next(previous) : next };
      }),
    [client, generation],
  );
  const refresh = useRef<((press: ReadPress) => void) | undefined>(undefined);
  // The event feed coming back after a drop missed whatever changed meanwhile: one read when it is back.
  const online = useViewPlace()?.online ?? true;
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) refresh.current?.({});
    wasOnline.current = online;
  }, [online]);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    let inFlight = false;
    let queued = false;
    let answered = false;
    let nextPress: ReadPress = {};
    // Whether the next read was asked for because something was HEARD to change: it must begin after that, so it joins no older read.
    let nextTold = false;
    const run = async (press: ReadPress = {}, told = false): Promise<void> => {
      if (inFlight) {
        queued = true;
        if (told) nextTold = true;
        if (press.quiet === false) nextPress = press;
        return;
      }
      nextPress = press;
      nextTold = told;
      inFlight = true;
      while (alive) {
        queued = false;
        try {
          const spent = nextPress;
          const told = nextTold;
          nextPress = {};
          nextTold = false;
          const ferrets = await readFerretList(client, spent, { fresh: told });
          if (!alive) break;
          answered = true;
          setRead({ kind: 'ready', ferrets, stale: false, ...(nextTold ? { behind: true } : {}) });
        } catch (reason) {
          if (!alive) break;
          // A refusal of the grant is not a dropped connection: the held rows were dropped from the store, so drop them here.
          setRead(previous =>
            previous.kind === 'ready' && !isGrantRefusal(reason)
              ? { ...previous, stale: true }
              : { kind: 'failed', sentence: sentenceOf(reason) },
          );
        }
        if (!queued) break;
      }
      inFlight = false;
    };
    refresh.current = press => void run(press, true);
    // Draw what the device holds the moment it is read; a live answer that got there first is never overwritten by it.
    void peekFerretList(client).then(held => {
      if (!alive || answered || held === undefined) return;
      setRead(previous =>
        previous.kind === 'ready'
          ? previous
          : { kind: 'ready', ferrets: held.ferrets, stale: false, heldAt: held.savedAt },
      );
    });
    void run();
    const stop = client.subscribe?.(FerretsChanged, change => {
      if (change.gone === true) {
        // The row goes now; the re-read follows (the daemon's list has moved, so it answers a new body).
        setRead(previous =>
          previous.kind === 'ready'
            ? { ...previous, ferrets: previous.ferrets.filter(ferret => ferret.id !== change.ferret) }
            : previous,
        );
      }
      void run({}, true);
    });
    // A page that was asleep or offline missed the events that said what changed: one read when it is back.
    const wake = (): void => {
      if (document.visibilityState !== 'hidden') void run({}, true);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      alive = false;
      stop?.();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [client, enabled, setRead]);
  const retry = useCallback(() => {
    setRead(previous => (previous.kind === 'failed' ? LOADING : previous));
    refresh.current?.({});
  }, [setRead]);
  const press = useCallback(() => {
    setRead(previous => (previous.kind === 'failed' ? LOADING : previous));
    refresh.current?.(readPress(true));
  }, [setRead]);
  return { read, retry, press };
}
