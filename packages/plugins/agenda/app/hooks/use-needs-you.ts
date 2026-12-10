/**
 * WHAT WAITS ON THE OWNER ACROSS MACHINES (G1), for the device's Needs you panel: each unlocked machine's `in: 'me'` list,
 * read once (the held page first), and the ferret names read after it. The snapshot is the same object while no machine's list
 * and no machine's names moved, so the panel re-renders only when one did.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ME_QUERY } from '../lib/ask-find.ts';
import type { AskList } from '../lib/ask-store.ts';
import type { FerretName } from '../lib/ferret-names.ts';

export interface MachineNeeds {
  readonly runtime: AgendaRuntime;
  readonly list: AskList;
  readonly names: ReadonlyMap<string, FerretName>;
}

export function useNeedsYou(runtimes: readonly AgendaRuntime[]): readonly MachineNeeds[] {
  useEffect(() => {
    let live = true;
    const releases = runtimes.map(runtime => runtime.store.retain(runtime.connection.daemonId, ME_QUERY));
    for (const runtime of runtimes)
      void runtime.store
        .read(runtime.connection.daemonId, runtime.client, ME_QUERY)
        .then(() => (live ? runtime.names.read(runtime.client) : undefined))
        .catch(() => undefined);
    return () => {
      live = false;
      for (const release of releases) release();
    };
  }, [runtimes]);
  const reading = useMemo(() => {
    let last: readonly MachineNeeds[] = [];
    const snapshot = (): readonly MachineNeeds[] => {
      const next = runtimes.map(runtime => ({
        runtime,
        list: runtime.store.list(runtime.connection.daemonId, ME_QUERY),
        names: runtime.names.getSnapshot(),
      }));
      const same =
        next.length === last.length &&
        next.every(
          (each, i) =>
            each.runtime === last[i]?.runtime && each.list === last[i]?.list && each.names === last[i]?.names,
        );
      if (!same) last = next;
      return last;
    };
    const subscribe = (listener: () => void): (() => void) => {
      const stops = runtimes.flatMap(runtime => [runtime.store.subscribe(listener), runtime.names.subscribe(listener)]);
      return () => {
        for (const stop of stops) stop();
      };
    };
    return { snapshot, subscribe };
  }, [runtimes]);
  return useSyncExternalStore(reading.subscribe, reading.snapshot, reading.snapshot);
}
