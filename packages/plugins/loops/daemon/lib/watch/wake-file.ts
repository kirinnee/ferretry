/**
 * THE WAKE FILE (`state/loops/watch-wakes.json`): the limit of each watch, whether its end was filled in, the reason last said, the
 * wakes of the last 24 hours and the mark of a stop by the limit. One small file BESIDE `loops.sqlite` on purpose (the sqlite file and
 * its two JSON documents are strict, so anything added there would make the build before this one call the store damaged).
 *
 * Rules kept here:
 *  - an entry belongs to ONE start of a watch (its generation): another start reads as empty, with the default limit;
 *  - a file that is MISSING is empty with the default limit; a file that CANNOT BE READ is `unreadable`, never "no limit": the caller
 *    sends no wake then;
 *  - every write goes through the port's serialized read-modify-write, and prunes wakes older than 24 hours.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import {
  DEFAULT_MAX_WAKES_PER_DAY,
  EMPTY_WATCH_WAKES,
  WAKE_DAY_MS,
  WATCH_WAKES_STATE,
  type WatchWakeEntry,
  type WatchWakesFile,
  wakesInDay,
} from '../../../contract/index.ts';

/** The entry of one start of a watch, as read now. */
interface WakeFacts {
  readonly entry: WatchWakeEntry;
  /** The wakes a day this start may send: its own number, or the default. */
  readonly limit: number;
  /** Wakes written in the last 24 hours. */
  readonly inDay: number;
}

export type WakeRead = { readonly ok: true; readonly facts: WakeFacts } | { readonly ok: false };

const empty = (generation: number): WatchWakeEntry => ({ generation, wakes: [] });

const factsOf = (entry: WatchWakeEntry, nowMs: number): WakeFacts => ({
  entry,
  limit: entry.limit ?? DEFAULT_MAX_WAKES_PER_DAY,
  inDay: wakesInDay(
    entry.wakes.map(wake => wake.at),
    nowMs,
  ),
});

/** The entry as it stands for this generation: another generation's entry is not this start's. */
const entryOf = (file: WatchWakesFile, task: string, generation: number): WatchWakeEntry => {
  const found = file.watches[task];
  return found !== undefined && found.generation === generation ? found : empty(generation);
};

export class WakeFile {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  /** What this start of a watch may do now. `ok: false`: the file cannot be read, so nothing may be sent. */
  async read(task: string, generation: number, nowMs: number): Promise<WakeRead> {
    const read = await this.state.read(WATCH_WAKES_STATE);
    if (!read.ok) return { ok: false };
    return { ok: true, facts: factsOf(entryOf(read.value ?? EMPTY_WATCH_WAKES, task, generation), nowMs) };
  }

  /**
   * Changes one start's entry in one serialized write; answers the new facts, or `ok: false` when the file could not be read or
   * written (nothing changed). `change` returns the entry it wants; wakes older than 24 hours are dropped on the way.
   */
  async change(
    task: string,
    generation: number,
    nowMs: number,
    change: (entry: WatchWakeEntry) => WatchWakeEntry,
  ): Promise<WakeRead> {
    let made: WatchWakeEntry = empty(generation);
    try {
      const result = await this.state.update(WATCH_WAKES_STATE, current => {
        const file = current ?? EMPTY_WATCH_WAKES;
        const changed = change(entryOf(file, task, generation));
        made = { ...changed, wakes: changed.wakes.filter(wake => wake.at > nowMs - WAKE_DAY_MS) };
        return { watches: { ...file.watches, [task]: made } };
      });
      if (!result.ok) return { ok: false };
    } catch {
      return { ok: false };
    }
    return { ok: true, facts: factsOf(made, nowMs) };
  }

  /** Every start whose entry carries the mark of a stop by the limit (the owner's items read these). */
  async limitStopped(): Promise<
    readonly { readonly task: string; readonly generation: number; readonly at: number; readonly limit: number }[]
  > {
    const read = await this.state.read(WATCH_WAKES_STATE);
    if (!read.ok) return [];
    return Object.entries((read.value ?? EMPTY_WATCH_WAKES).watches).flatMap(([task, entry]) =>
      entry.limitStopped === undefined
        ? []
        : [{ task, generation: entry.generation, at: entry.limitStopped.at, limit: entry.limitStopped.limit }],
    );
  }
}
