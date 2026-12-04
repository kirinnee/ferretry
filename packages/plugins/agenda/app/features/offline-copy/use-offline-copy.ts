/**
 * THE INBOX'S SIDE OF THE OFFLINE COPY: keep each machine's copy fresh from every complete roll-up read, and hand back the
 * copies of the machines the Inbox has nothing live for, until the live read lands.
 *
 * A machine's copy is DRAWN only while its roll-up is pending (after a short grace, so a good link never flashes it) or
 * failed, AND nothing live is held for it: no roll-up has been read to the end (an empty one included), none holds rows,
 * and no live Inbox row (from a board) is on screen for it. Once any live read of it is held, the live rows are what the
 * Inbox shows.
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
 * Where a wiped machine stands before its copy may be saved again: `wiped` (the wipe happened, its roll-up has not been
 * seen unread since), then `unread` (it was seen pending or failed: the next roll-up read to the end is a read made AFTER
 * the wipe, not one that was already landing when it happened).
 */
type AfterWipe = 'wiped' | 'unread';

/**
 * @param machines the machines the Inbox reads
 * @param rollup the roll-up store's snapshot (`complete`: read to the end; `failed`: the last read failed; `boards`: held rows)
 * @param timers the clock the pending grace runs on
 * @param liveRows the machines that have live Inbox rows (from a board) on screen: their copy is never drawn
 * @param copy the copy store (the browser's, unless a test hands one)
 */
export function useOfflineCopies(
  machines: readonly Machine[],
  rollup: RollupSnapshot,
  timers: DeferredTimers,
  liveRows: ReadonlySet<DaemonId> = NO_LIVE,
  copy: OfflineCopy = offlineCopy(),
): readonly OfflineMachineCopy[] {
  const saved = useRef(new Map<DaemonId, string>());
  const afterWipe = useRef(new Map<DaemonId, AfterWipe>());
  /** How many times each machine's copy was wiped: a read that began before a wipe must not hand its copy back. */
  const wipes = useRef(new Map<DaemonId, number>());
  const [read, setRead] = useState<ReadonlyMap<DaemonId, ReadCopy | null>>(new Map());

  // A wipe (the person's unpair, a `4403`) takes the copy this hook already holds in memory with the row on disk.
  useEffect(
    () =>
      copy.onWipe(id => {
        const daemonId = id as DaemonId;
        wipes.current.set(daemonId, (wipes.current.get(daemonId) ?? 0) + 1);
        afterWipe.current.set(daemonId, 'wiped');
        saved.current.delete(daemonId);
        setRead(held => new Map(held).set(daemonId, null));
      }),
    [copy],
  );

  // SAVE: after a roll-up read that landed to the end, once per change of what it says. After a wipe, only a read that
  // landed AFTER the machine was seen unread: a roll-up completing in the same tick as a `4403` saves nothing.
  useEffect(() => {
    for (const { daemonId } of machines) {
      const standing = afterWipe.current.get(daemonId);
      if (standing !== undefined) {
        if (!rollup.complete.has(daemonId)) afterWipe.current.set(daemonId, 'unread');
        if (standing === 'wiped' || !rollup.complete.has(daemonId)) continue;
        afterWipe.current.delete(daemonId);
        copy.live(daemonId);
      }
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
  const without = machines.filter(({ daemonId }) => !hasLive(daemonId, rollup, liveRows));
  const withoutKey = without
    .map(({ daemonId }) => `${daemonId}:${rollup.failed.has(daemonId) ? 'failed' : 'pending'}`)
    .join(',');

  // READ: each such machine's copy, once while it stays without live rows.
  useEffect(() => {
    let current = true;
    const wanted =
      withoutKey === '' ? [] : withoutKey.split(',').map(entry => entry.slice(0, entry.lastIndexOf(':')) as DaemonId);
    for (const daemonId of wanted) {
      const began = wipes.current.get(daemonId) ?? 0;
      void copy.read(daemonId).then(found => {
        if (current && (wipes.current.get(daemonId) ?? 0) === began)
          setRead(held => new Map(held).set(daemonId, found));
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
      if (hasLive(daemonId, rollup, liveRows)) return [];
      const found = read.get(daemonId);
      if (found === null || found === undefined) return [];
      if (!rollup.failed.has(daemonId) && !graced.has(daemonId)) return [];
      return [{ daemonId, machineName: name, ...found }];
    });
    return drawn.length === 0 ? NONE : drawn;
  }, [machines, rollup, liveRows, read, graced]);
}

const NO_LIVE: ReadonlySet<DaemonId> = new Set();

/** Whether anything live is held for the machine: a roll-up read to the end (empty too), roll-up rows, or live Inbox rows. */
const hasLive = (daemonId: DaemonId, rollup: RollupSnapshot, liveRows: ReadonlySet<DaemonId>): boolean =>
  rollup.complete.has(daemonId) || rollup.boards.has(daemonId) || liveRows.has(daemonId);
