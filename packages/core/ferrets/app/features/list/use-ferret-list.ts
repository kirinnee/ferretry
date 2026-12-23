/**
 * THE FERRET LIST, FROM WHERE IT CAN BE READ BEST. One choice, made here and nowhere else:
 *
 * - SYNC. The machine's `fleet:rows` over Device Sync: the list opens from the sealed copy on this device with its "as of"
 *   time, then follows every change. No request is made for the rows.
 * - POLLED. Today's reads (`use-polled-list.ts`): an older daemon, a stream the machine refuses (a limited device), a
 *   screen that waited too long for the stream with nothing to draw, and a machine that runs more ferrets than the sync window
 *   holds (a running ferret may never be missing from the list, so that list is asked for whole until the window has had
 *   room for a stopped one for a minute).
 *
 * Whether the machine serves the stream is `DeviceSync.mode`, decided once by the shell; this hook only reads it.
 */

import { useDeviceSync } from '@ferretry/app';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { DeviceSync } from '@ferretry/app';
import type { LiveFerretsClient } from '../../lib/client.ts';
import type { ListedFerret } from '../../../contract/index.ts';
import { useFleetGeneration, useFleetRows, useLinkState } from './use-fleet-rows.ts';
import { usePolledList } from './use-polled-list.ts';
import { useListDaemon } from './use-list-daemon.ts';
import { type Timers, useAfter, useLatched } from './use-timed.ts';

export { STALE_LIST } from './use-polled-list.ts';

/** How long the running ferrets must have fitted the window, without a break, before the list trusts the window again. */
export const OVERFLOW_CALM_MS = 60_000;

/** How long the list waits for the stream with nothing to draw before it asks the old way. */
export const SYNC_SLOW_MS = 8_000;

/** How long a live link's full read may take before the list says that older or other ferrets may be missing. */
const PENDING_LINE_MS = 1_000;

export type FerretListRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | {
      readonly kind: 'ready';
      readonly ferrets: readonly ListedFerret[];
      readonly stale: boolean;
      /** The rows are a copy the machine has not confirmed since: when this device last saw it say they were current. */
      readonly heldAt?: number;
      /** A change was heard while this read was out (asked for only): it may have left before it, and one more read follows. */
      readonly behind?: true;
      readonly via: 'sync' | 'polled';
      /** Which generation of the device's memory the rows are (a wipe starts another); 0 for rows that were asked for. */
      readonly generation: number;
      /** The rows are a saved window the machine could not be asked to complete: older or other ferrets may be missing. */
      readonly partial?: boolean;
      /** The window left ferrets out (sync only): the stopped ones it ranks last. */
      readonly more: boolean;
      readonly link: 'live' | 'lost' | 'locked';
    };

export interface UseFerretList {
  readonly read: FerretListRead;
  /** The Retry button: reads again, from the stream or the old way. */
  readonly retry: () => void;
  /** The machine wants its unlock first: said whatever the list shows (rows, a wait or a failed read). */
  readonly locked: boolean;
  /** The Unlock button beside a locked list: the shell's own passkey step for this machine; the stream dials again by itself. */
  readonly unlock: () => void;
  /** The Retry button as the person's own press, so the passkey prompt can open. */
  readonly press: () => void;
  /** A row just changed by a person's act: the old way reads again now; a stream brings the change itself. */
  readonly reread: () => void;
}

const noMode = (): (() => void) => () => undefined;
const useMode = (sync: DeviceSync | undefined): 'sync' | 'polled' =>
  useSyncExternalStore(
    sync?.subscribeMode ?? noMode,
    () => sync?.mode() ?? 'polled',
    () => 'polled',
  );

/**
 * `wanted`: ferrets the list must show whether or not the window holds them (the open one, the ones that wait on the owner).
 * `timers`: a test turns time by hand.
 */
export function useFerretList(
  client: LiveFerretsClient,
  wanted: readonly string[] = [],
  timers?: Timers,
): UseFerretList {
  const daemon = useListDaemon();
  const sync = useDeviceSync(daemon);
  const mode = useMode(sync);
  const locked = useLinkState(sync) === 'locked';
  const syncOn = sync !== undefined && mode === 'sync';
  const fleet = useFleetRows(sync, syncOn, wanted);
  const overflow = syncOn && fleet.kind === 'ready' && !fleet.holdsLive;
  const gated = useLatched(overflow, OVERFLOW_CALM_MS, timers);
  const slow = useAfter(syncOn && fleet.kind === 'loading', SYNC_SLOW_MS, timers);
  const fromSync = syncOn && !gated;
  const generation = useFleetGeneration(sync);
  const polled = usePolledList(client, !fromSync || slow, generation);
  // The full read of a window that cannot be trusted is pending: the window's rows are drawn at once, and the line that some may
  // be missing comes with them, at once when the link is not live and after a second when it is (no flicker).
  const pending = syncOn && gated && polled.read.kind === 'loading';
  const pendingSlow = useAfter(pending, PENDING_LINE_MS, timers);
  // Retry goes to the source whose failure is on screen: the stream's link while the list is read from it; the old read when the
  // list is read that way (and, if the stream was only set aside for good — a refusal, a gone object — also to the stream, so a
  // restored grant or a restarted machine brings it back).
  const readOld = !fromSync || (slow && fleet.kind === 'loading');
  const stickyPolled = sync !== undefined && mode === 'polled';
  const retry = useCallback(() => {
    if (!readOld) sync?.retry();
    else {
      polled.retry();
      if (stickyPolled) sync?.retry();
    }
  }, [readOld, stickyPolled, sync, polled.retry]);
  const unlock = useCallback(() => void sync?.unlock(), [sync]);
  const press = useCallback(() => {
    if (!readOld) sync?.retry();
    else {
      polled.press();
      if (stickyPolled) sync?.retry();
    }
  }, [readOld, stickyPolled, sync, polled.press]);
  // One function for the life of the list (a row keeps the one it was given): it does what is right when it is called.
  const rereadNow = useRef<() => void>(() => undefined);
  rereadNow.current = () => {
    if (!fromSync) polled.retry();
  };
  const reread = useCallback(() => rereadNow.current(), []);
  // What was drawn last stays while the next source is read (a window that stops holding every running ferret, a stream set
  // aside): the list is never replaced by a wait.
  const shown = useRef<
    | {
        readonly daemon: string | undefined;
        readonly client: LiveFerretsClient;
        readonly sync: object | undefined;
        readonly generation: number;
        readonly read: FerretListRead;
      }
    | undefined
  >(undefined);
  const answer = (read: FerretListRead): UseFerretList => {
    if (read.kind === 'ready') shown.current = { daemon, client, sync, generation, read };
    const kept = shown.current;
    return {
      read:
        read.kind === 'loading' &&
        kept !== undefined &&
        kept.daemon === daemon &&
        kept.client === client &&
        kept.sync === sync &&
        kept.generation === generation
          ? kept.read
          : read,
      retry,
      locked,
      unlock,
      press,
      reread,
    };
  };
  if (fromSync && fleet.kind === 'ready')
    return answer({
      kind: 'ready',
      ferrets: fleet.ferrets,
      stale: false,
      ...(fleet.heldAt === undefined ? {} : { heldAt: fleet.heldAt }),
      via: 'sync',
      generation: fleet.generation,
      more: fleet.more,
      link: fleet.link,
    });
  if (fromSync && !slow) return answer({ kind: 'loading' });
  const read = polled.read;
  // A saved window that cannot be completed (the machine cannot be asked for the rest) is still drawn, with its time and the
  // line that some may be missing: a failed read never replaces rows by an error.
  if (syncOn && gated && (read.kind === 'failed' || pending) && fleet.kind === 'ready') {
    const live = fleet.link === 'live';
    const said = !pending || !live || pendingSlow;
    return answer({
      kind: 'ready',
      ferrets: fleet.ferrets,
      stale: false,
      ...(fleet.heldAt === undefined ? {} : { heldAt: fleet.heldAt }),
      via: 'sync',
      generation: fleet.generation,
      more: said,
      ...(said ? { partial: true } : {}),
      link: fleet.link === 'live' && !pending ? 'lost' : fleet.link,
    });
  }
  return answer(read.kind === 'ready' ? { ...read, via: 'polled', generation: 0, more: false, link: 'live' } : read);
}
