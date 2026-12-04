/**
 * THE INBOX'S SIDE OF THE OFFLINE COPY: keep each machine's copy fresh from every complete roll-up read, and hand back the
 * copies of the machines the Inbox has nothing live for, until the live read lands.
 *
 * A machine's copy is DRAWN only while its roll-up is pending (after a short grace, so a good link never flashes it) or
 * failed, AND the roll-up holds no rows for it: once any live read of it is held, the live rows are what the Inbox shows.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DeferredTimers } from '../../lib/agenda-inbox.ts';
import type { RollupSnapshot } from '../../lib/agenda-rollup.ts';
import type { DaemonId } from '../../shell.ts';
import { offlineCopy, type OfflineCopy, type ReadCopy } from './offline-copy.ts';
import { selectItems } from './select-items.ts';

/** How long a roll-up may be pending before its machine's copy is drawn. A failed one draws it at once. */
export const PENDING_GRACE_MS = 1_500;

/** One machine the Inbox cannot read live, and the last open items this device saw there. */
export interface OfflineMachineCopy extends ReadCopy {
  readonly daemonId: DaemonId;
  readonly machineName: string;
}

interface Machine {
  readonly daemonId: DaemonId;
  readonly name: string;
}

const NONE: readonly OfflineMachineCopy[] = [];

/**
 * @param machines the machines the Inbox reads
 * @param rollup the roll-up store's snapshot (`complete`: read to the end; `failed`: the last read failed; `boards`: held rows)
 * @param timers the clock the pending grace runs on
 * @param copy the copy store (the browser's, unless a test hands one)
 */
export function useOfflineCopies(
  machines: readonly Machine[],
  rollup: RollupSnapshot,
  timers: DeferredTimers,
  copy: OfflineCopy = offlineCopy(),
): readonly OfflineMachineCopy[] {
  const saved = useRef(new Map<DaemonId, string>());

  // SAVE: after a roll-up read that landed to the end, once per change of what it says.
  useEffect(() => {
    for (const { daemonId } of machines) {
      const boards = rollup.boards.get(daemonId);
      if (boards === undefined || !rollup.complete.has(daemonId)) continue;
      const items = selectItems(boards);
      const signature = JSON.stringify(items);
      if (saved.current.get(daemonId) === signature) continue;
      saved.current.set(daemonId, signature);
      void copy.save(daemonId, items);
    }
  }, [machines, rollup, copy]);

  // The machines with nothing live to show, and which of them failed (their copy is drawn at once).
  const without = machines.filter(({ daemonId }) => !rollup.boards.has(daemonId));
  const withoutKey = without
    .map(({ daemonId }) => `${daemonId}:${rollup.failed.has(daemonId) ? 'failed' : 'pending'}`)
    .join(',');

  // READ: each such machine's copy, once while it stays without live rows.
  const [read, setRead] = useState<ReadonlyMap<DaemonId, ReadCopy | null>>(new Map());
  useEffect(() => {
    let current = true;
    const wanted =
      withoutKey === '' ? [] : withoutKey.split(',').map(entry => entry.slice(0, entry.lastIndexOf(':')) as DaemonId);
    for (const daemonId of wanted) {
      void copy.read(daemonId).then(found => {
        if (current) setRead(held => new Map(held).set(daemonId, found));
      });
    }
    return () => {
      current = false;
    };
  }, [withoutKey, copy]);

  // GRACE: a pending machine's copy waits a moment; a failed one does not.
  const [graced, setGraced] = useState<ReadonlySet<DaemonId>>(new Set());
  useEffect(() => {
    const pending = withoutKey === '' ? [] : withoutKey.split(',').filter(entry => entry.endsWith(':pending'));
    if (pending.length === 0) return undefined;
    const handle = timers.setTimeout(
      () =>
        setGraced(held => new Set([...held, ...pending.map(entry => entry.slice(0, -':pending'.length) as DaemonId)])),
      PENDING_GRACE_MS,
    );
    return () => timers.clearTimeout(handle);
  }, [withoutKey, timers]);

  return useMemo(() => {
    const drawn = machines.flatMap(({ daemonId, name }): OfflineMachineCopy[] => {
      if (rollup.boards.has(daemonId)) return [];
      const found = read.get(daemonId);
      if (found === null || found === undefined) return [];
      if (!rollup.failed.has(daemonId) && !graced.has(daemonId)) return [];
      return [{ daemonId, machineName: name, ...found }];
    });
    return drawn.length === 0 ? NONE : drawn;
  }, [machines, rollup, read, graced]);
}
