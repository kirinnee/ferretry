/**
 * One ferret's WINDOW: its newest records in memory, in version order, bounded by a count and by bytes. It is what a stream
 * is served from (the bus asks a source synchronously) and what a mirror keeps. It is LAZY by design: a window that was never
 * asked for holds nothing and costs nothing, which is what lets 300 tails restart in 0.10 s instead of 2.6 s (S4, M: loading
 * every window at boot cost 2 MB and ~8 ms per tail).
 *
 * The numbers are S4's own advice for a window that must stay in memory: far below the 2,000 records / 4 MiB it measured,
 * "e.g. 200 records or 256 KiB" (S4, "What the design must change", 1). At 0.9 KiB a record a full window is ~180 KiB (M: the
 * spike's mean), so 300 busy tails hold ~54 MB at the most (C) instead of 630 MB.
 */
import type { TailEvent, TailRecord, TailVersion } from '../../contract/index.ts';

export interface WindowLimits {
  readonly records: number;
  readonly bytes: number;
}
export const WINDOW_LIMITS: WindowLimits = { records: 200, bytes: 256 * 1024 };

/** What a record costs the window: its words and a fixed overhead for the rest (ids, versions, the tool name). */
const costOf = (record: TailRecord): number => 160 + (record.text?.length ?? 0);

export interface TailWindow {
  /** The newest version the window holds, or `undefined` while it is empty. */
  head(): TailVersion | undefined;
  /** The oldest version it still holds. */
  floor(): TailVersion | undefined;
  /** Records after `from` (exclusive), oldest first, at most `max`; `'below'` when the window no longer reaches `from`. */
  after(from: TailVersion, max: number): readonly TailRecord[] | 'below';
  /** Every record held, oldest first. */
  all(): readonly TailRecord[];
  /** A record of the same epoch, in order. A record at or below the head is a repeat and changes nothing. */
  push(record: TailRecord): void;
  /** Another epoch (the tail was rebuilt) or a gap the window cannot fill: drops what it holds and starts from `records`. */
  reset(records: readonly TailRecord[]): void;
  /** Hears each record that is pushed, and a `reset` when the window starts over. */
  subscribe(listener: (event: TailEvent) => void): () => void;
  /** Whether anybody is subscribed now. */
  followed(): boolean;
  /** Calls `listener` once, when the last subscriber leaves; `cancel` takes it back. Not called for a window nobody ever followed. */
  whenUnfollowed(listener: () => void): () => void;
}

export function createTailWindow(limits: WindowLimits = WINDOW_LIMITS): TailWindow {
  let held: TailRecord[] = [];
  let bytes = 0;
  const listeners = new Set<(event: TailEvent) => void>();
  const idle = new Set<() => void>();
  const tell = (event: TailEvent): void => {
    for (const listener of [...listeners])
      try {
        listener(event);
      } catch {
        // One listener's failure never stops the others hearing the record.
      }
  };
  const trim = (): void => {
    // The newest record always stays, however large: a window that dropped it could never serve the head.
    while (held.length > 1 && (held.length > limits.records || bytes > limits.bytes)) {
      bytes -= costOf(held[0] as TailRecord);
      held = held.slice(1);
    }
  };
  const newer = (a: TailVersion, b: TailVersion): boolean => a.epoch !== b.epoch || a.seq > b.seq;

  return {
    head: () => held.at(-1)?.version,
    floor: () => held[0]?.version,
    after: (from, max) => {
      const first = held[0];
      if (first === undefined) return [];
      // The follower's NEXT record must still be here: version `from.seq + 1`, in the epoch it holds.
      if (first.version.epoch !== from.epoch || first.version.seq > from.seq + 1) return 'below';
      return held.filter(record => record.version.seq > from.seq).slice(0, max);
    },
    all: () => held,
    push: record => {
      const head = held.at(-1)?.version;
      if (head !== undefined && !newer(record.version, head)) return;
      if (head !== undefined && head.epoch !== record.version.epoch) {
        // A new epoch starts the window over; the listeners are told so they drop what they hold of the old one.
        held = [];
        bytes = 0;
        tell({ type: 'reset', epoch: record.version.epoch });
      }
      held = [...held, record];
      bytes += costOf(record);
      trim();
      tell({ type: 'record', record });
    },
    reset: records => {
      held = [...records];
      bytes = records.reduce((total, record) => total + costOf(record), 0);
      trim();
      tell({ type: 'reset', epoch: held.at(-1)?.version.epoch ?? 0 });
      for (const record of held) tell({ type: 'record', record });
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        const waiting = [...idle];
        idle.clear();
        for (const done of waiting) done();
      };
    },
    followed: () => listeners.size > 0,
    whenUnfollowed: listener => {
      idle.add(listener);
      return () => void idle.delete(listener);
    },
  };
}
