/**
 * THE FERRET LIST, FOLLOWED: `fleet:rows` over Device Sync (`@ferretry/app` `useDeviceSync`). The screen opens from the sealed
 * copy this device holds (its "as of" time says how old it is) and every change the machine makes arrives as a patch; no
 * request is made for any of it.
 *
 * NEVER BLANK. A document this page cannot read keeps the rows last drawn and loses the link (it is redialled on the
 * backoff). A row that does not parse is skipped. A machine that says the object is not there hands the list back to the
 * way it always asked (`DeviceSync.fallBack`).
 *
 * THE WINDOW. `fleet:rows` holds the live ferrets first, then as many stopped ones as fit; `more` says some were left out.
 * A ferret the list must show that the window left out (the open one, one that waits on the owner) is followed on its own
 * object (`ferret:<id>`), at most {@link MAX_EXTRA}.
 */

import type { DeviceSync, ObjectView } from '@ferretry/app';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { FerretSummarySchema, type ListedFerret, listedOf } from '../../../contract/index.ts';
import { type FleetRead, holdsEveryLive, readFleet, stableRows } from './fleet-rows.ts';

const FLEET_OBJECT = 'fleet:rows';

/** The most ferrets outside the window the list follows one by one. */
export const MAX_EXTRA = 8;

/** What the list reads of the synced document. */
export type FleetState =
  | { readonly kind: 'loading'; readonly generation: number }
  | {
      readonly kind: 'ready';
      /** Which generation of the store's memory these rows belong to (a wipe starts another). */
      readonly generation: number;
      readonly ferrets: readonly ListedFerret[];
      /** The window leaves ferrets out: the stopped ones it ranks last. */
      readonly more: boolean;
      /** The window holds every running ferret (so counts of live ferrets and the list itself are whole). */
      readonly holdsLive: boolean;
      /** The machine has not said this is current since the link last went down: when this device last saw it say so. */
      readonly heldAt?: number;
      /** Why the link is not carrying changes right now, for the one quiet line under the list. */
      readonly link: 'live' | 'lost' | 'locked';
    };

const none = (): (() => void) => () => undefined;

/** The store's own subscribe, the same function while the sync is the same (`useSyncExternalStore` resubscribes on a new one). */
const useSubscribe = (sync: DeviceSync | undefined): ((listener: () => void) => () => void) =>
  useMemo(() => (sync === undefined ? none : (listener: () => void) => sync.store.subscribe(listener)), [sync]);

/** The views of these objects, the same array while none moved (a snapshot `useSyncExternalStore` may compare by identity). */
function useViews(sync: DeviceSync | undefined, ids: readonly string[]): readonly (ObjectView | undefined)[] {
  const last = useRef<readonly (ObjectView | undefined)[]>([]);
  const read = (): readonly (ObjectView | undefined)[] => {
    const next = ids.map(id => sync?.store.get(id));
    const same = next.length === last.current.length && next.every((view, at) => view === last.current[at]);
    if (!same) last.current = next;
    return last.current;
  };
  return useSyncExternalStore(useSubscribe(sync), read, read);
}

/** The ferrets outside the window, from their own objects. */
function extrasOf(views: readonly (ObjectView | undefined)[]): readonly ListedFerret[] {
  return views.flatMap(view => {
    const parsed = view?.value === undefined ? undefined : FerretSummarySchema.safeParse(view.value);
    return parsed?.success === true ? [listedOf(parsed.data)] : [];
  });
}

type LinkState = ReturnType<DeviceSync['store']['link']>;

/** Where the machine's stream stands (`locked`: it wants its unlock first), for the lines a list draws whatever it shows. */
export function useLinkState(sync: DeviceSync | undefined): LinkState {
  const subscribe = useSubscribe(sync);
  return useSyncExternalStore(
    subscribe,
    () => sync?.store.link() ?? 'stopped',
    () => 'stopped',
  );
}

/** Which generation of the device's memory the fleet object is in, whatever source the list reads from (a wipe starts another). */
export function useFleetGeneration(sync: DeviceSync | undefined): number {
  const subscribe = useSubscribe(sync);
  return useSyncExternalStore(
    subscribe,
    () => sync?.store.get(FLEET_OBJECT)?.generation ?? 0,
    () => 0,
  );
}

export function useFleetRows(sync: DeviceSync | undefined, enabled: boolean, wanted: readonly string[]): FleetState {
  const wantedKey = wanted.join('\n');
  const [fleet] = useViews(enabled ? sync : undefined, [FLEET_OBJECT]);
  const drawn = useRef<readonly ListedFerret[]>([]);
  const parsed = useMemo<FleetRead | undefined>(() => {
    const read = fleet?.value === undefined ? undefined : readFleet(fleet.value);
    if (read === undefined) return undefined;
    drawn.current = stableRows(drawn.current, read.ferrets);
    return { ...read, ferrets: drawn.current };
  }, [fleet?.value]);
  // What was last drawn: a document that cannot be read leaves it on screen. It belongs to ONE store and ONE generation of it:
  // another store, a wipe (the generation moves) or a value the store no longer holds takes it away with them.
  const good = useRef<
    { readonly read: FleetRead; readonly view: ObjectView; readonly sync: DeviceSync | undefined } | undefined
  >(undefined);
  const kept = good.current;
  if (
    kept !== undefined &&
    (kept.sync !== sync ||
      fleet === undefined ||
      fleet.value === undefined ||
      fleet.generation !== kept.view.generation)
  ) {
    good.current = undefined;
    drawn.current = [];
  }
  if (parsed !== undefined && fleet !== undefined) good.current = { read: parsed, view: fleet, sync };
  const outside = useMemo(() => {
    const inside = new Set<string>(parsed?.ferrets.map(ferret => ferret.id));
    const ids = wantedKey === '' ? [] : wantedKey.split('\n');
    return fleet?.more === true ? ids.filter(id => !inside.has(id)).slice(0, MAX_EXTRA) : [];
  }, [parsed, fleet?.more, wantedKey]);
  const outsideKey = outside.join('\n');
  const link = useLinkState(sync);
  useEffect(() => {
    if (!enabled || sync === undefined) return undefined;
    // What this screen can read, before the first follow: a document that fails it never moves the resume version.
    sync.register('fleet', value => readFleet(value) !== undefined);
    sync.register('ferret', value => FerretSummarySchema.safeParse(value).success);
    const release = sync.acquire();
    const leave = sync.store.follow(FLEET_OBJECT);
    return () => {
      leave();
      release();
    };
  }, [enabled, sync]);
  useEffect(() => {
    if (!enabled || sync === undefined || outsideKey === '') return undefined;
    const leave = outsideKey.split('\n').map(id => sync.store.follow(`ferret:${id}`));
    return () => {
      for (const release of leave) release();
    };
  }, [enabled, sync, outsideKey]);
  const extras = extrasOf(
    useViews(
      enabled ? sync : undefined,
      outside.map(id => `ferret:${id}`),
    ),
  );
  // A machine that says it has no such object, or that sent a list twice that this page cannot read (it asks again once, and
  // then this connection is read the old way: \`unsupported\`): the list is asked for the way it always was.
  const setAside = fleet?.status === 'gone' || fleet?.status === 'unsupported';
  useEffect(() => {
    if (enabled && sync !== undefined && setAside) sync.fallBack();
  }, [enabled, sync, setAside]);

  const shown = good.current;
  if (!enabled || shown === undefined) return { kind: 'loading', generation: fleet?.generation ?? 0 };
  const inside = new Set(shown.read.ferrets.map(ferret => ferret.id));
  const ferrets = [...shown.read.ferrets, ...extras.filter(ferret => !inside.has(ferret.id))];
  const more = shown.view.more;
  return {
    kind: 'ready',
    generation: shown.view.generation,
    ferrets,
    more,
    holdsLive: holdsEveryLive(shown.read.ferrets, more),
    ...(fleet?.status === 'live' || fleet?.asOf === undefined ? {} : { heldAt: fleet.asOf }),
    link: link === 'locked' ? 'locked' : link === 'waiting' || link === 'refused' ? 'lost' : 'live',
  };
}
