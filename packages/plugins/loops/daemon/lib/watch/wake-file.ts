/**
 * THE WAKE FILE (`state/loops/watch-wakes.json`): the limit of each watch, whether its end was filled in, the reason last said, the
 * wakes of the last 24 hours and the mark of a stop by the limit. One small file BESIDE `loops.sqlite` on purpose (the sqlite file and
 * its two JSON documents are strict, so anything added there would make the build before this one call the store damaged).
 *
 * ONE DOOR FOR EVERY WAKE: {@link WakeFile.reserveWake}. The first send, every retry and every delivery the outbox still owes goes
 * through it, and it checks and writes in ONE serialized step: the generation, the limit and the stop mark are compared and the
 * reservation (with the reason said, as one fact) is written. The same tick is the same reservation (counted once). A stop mark, a file
 * that cannot be read or a write that fails is NO wake. Only the one message "the watch ended" is free: at most one per start.
 *
 * The 24 hours belong to the TASK, not to a start: a new start keeps the times of the wakes. A clock that goes back never gives wakes
 * back (`seenAt` is the latest time seen and counts as now at least); a clock that jumps FORWARD frees its stamps at once, accepted.
 * A file that is MISSING is empty with the default limit; one that is UNREADABLE is `unavailable`, never "no limit".
 *
 * EVERY TRY is a stamp's time: a first send or a retry sets the stamp of its tick to now BEFORE it sends, and a stamp leaves the count
 * 24 hours after its LAST try, whatever became of the delivery. Nothing is settled, so nothing can be orphaned.
 *
 * ACCEPTED ON PURPOSE (each stated once, here):
 *  - The messages "approved", "changed", "stopped" and "ended" to the lead or creator are free: each follows ONE act (his answer, a stop,
 *    a new start), never a check. A check can only wake through the door.
 *  - Two starts at the same moment: the loser may overwrite the winner's limit; the winner's approval then no longer matches and waits for a
 *    yes (it fails closed).
 *  - A crash in the middle of the OWNER's own restart may lose the old stop mark: only his act gets that far, the times of the wakes stay,
 *    and a new start by a ferret still needs his approval for a command.
 *  - The repeat decision is read before the reservation: one check per watch runs at a time.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import {
  DEFAULT_MAX_WAKES_PER_DAY,
  EMPTY_WATCH_WAKES,
  freeAgainAt,
  WAKE_DAY_MS,
  WATCH_WAKES_STATE,
  type WatchWakeEntry,
  type WatchWakesFile,
  wakesInDay,
} from '../../../contract/index.ts';

/** The entry of one start of a watch, as read now. */
interface WakeFacts {
  readonly entry: WatchWakeEntry;
  /** The wakes a day this start may reserve: its own number, or the default. */
  readonly limit: number;
  /** Wakes still counted (the last 24 hours, and any stamp from a clock that went back). */
  readonly inDay: number;
}

export type WakeRead = { readonly ok: true; readonly facts: WakeFacts } | { readonly ok: false };

/** What asking for one wake answered. */
export type Reservation =
  /** Reserved (or already reserved for this tick): send it. `prev` is the reason said before it, so a retry decides the same. */
  | { readonly kind: 'ok'; readonly prev: string | undefined }
  /** The limit is used up: this wake is not reserved, and the stop mark is written. */
  | { readonly kind: 'limit'; readonly limit: number }
  /** The watch is already stopped by the limit: nothing is sent. */
  | { readonly kind: 'stopped' }
  /** The file cannot be read or written, or holds another start: nothing is sent. */
  | { readonly kind: 'unavailable' };

/** Another start of the task already holds the entry (a newer generation): this one writes nothing. */
const NEWER = Symbol('newer');

const empty = (generation: number): WatchWakeEntry => ({ generation, wakes: [] });

const factsOf = (entry: WatchWakeEntry, nowMs: number): WakeFacts => ({
  entry,
  limit: entry.limit ?? DEFAULT_MAX_WAKES_PER_DAY,
  inDay: wakesInDay(entry.wakes, Math.max(nowMs, entry.seenAt ?? 0)),
});

/** The entry as it stands for this generation: another generation's entry is not this start's. */
const entryOf = (file: WatchWakesFile, task: string, generation: number): WatchWakeEntry => {
  const found = file.watches[task];
  return found !== undefined && found.generation === generation ? found : empty(generation);
};

/**
 * A write keeps every entry: whether a watch is still active is not known here, so only {@link WakeFile.prune} (called with the active
 * watches on each fire) drops an entry, and only one with no stop mark, no watch that runs and no stamp of the last 24 hours.
 */
const tidy = (file: WatchWakesFile, _keep: string, _nowMs: number): WatchWakesFile => file;

export class WakeFile {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  /** The tasks whose last write failed (the file may still read): their row says so, and no ferret is woken (the door refuses). */
  readonly #failed = new Set<string>();

  /** Whether the last write for this watch failed and none has worked since (memory is enough). */
  writeFailed(task: string): boolean {
    return this.#failed.has(task);
  }

  /** Every write goes through here so a failed one (readable but unwritable: no space, no permission) is remembered per watch and shown. */
  private async write(task: string, fn: (current: WatchWakesFile | undefined) => WatchWakesFile) {
    try {
      // The state port answers ok WITHOUT writing when the change returns the very object it was given (a refused change): that is no
      // proof that the file can be written, so only a change that really went through clears the warning.
      let changed = false;
      const result = await this.state.update(WATCH_WAKES_STATE, current => {
        const next = fn(current);
        changed = next !== current;
        return next;
      });
      if (!result.ok) this.#failed.add(task);
      else if (changed) this.#failed.delete(task);
      return result;
    } catch (error) {
      this.#failed.add(task);
      throw error;
    }
  }

  /** What this start of a watch may do now. `ok: false`: the file cannot be read, so nothing may be sent. */
  async read(task: string, generation: number, nowMs: number): Promise<WakeRead> {
    const read = await this.state.read(WATCH_WAKES_STATE);
    if (!read.ok) return { ok: false };
    return { ok: true, facts: factsOf(entryOf(read.value ?? EMPTY_WATCH_WAKES, task, generation), nowMs) };
  }

  /** The whole file's entry of a task, whatever start wrote it (the restart check reads the times and the mark through it). */
  async readTask(task: string, nowMs: number): Promise<WakeRead> {
    const read = await this.state.read(WATCH_WAKES_STATE);
    if (!read.ok) return { ok: false };
    const found = (read.value ?? EMPTY_WATCH_WAKES).watches[task] ?? empty(1);
    return { ok: true, facts: factsOf(found, nowMs) };
  }

  /**
   * THE DOOR: asks for one wake of `tick` (epoch ms) of this start. Checked and written in one serialized step: a newer start's
   * entry is never overwritten, a stop mark or a used-up limit reserves nothing, and the reservation carries the reason said (`reported`)
   * with it, so a crash between the file and the send is retried to the same decision. `setReported: false` leaves the reason as it is
   * (a retry that owns no new decision).
   */
  async reserveWake(input: {
    readonly task: string;
    readonly generation: number;
    readonly nowMs: number;
    readonly tick: number;
    readonly reported: string | undefined;
    readonly setReported: boolean;
  }): Promise<Reservation> {
    const { task, generation, nowMs, tick } = input;
    let answer: Reservation = { kind: 'unavailable' };
    try {
      const result = await this.write(task, current => {
        const file = current ?? EMPTY_WATCH_WAKES;
        const stored = file.watches[task];
        if (stored !== undefined && stored.generation > generation) return file; // another start holds it: write nothing
        const entry = stored !== undefined && stored.generation === generation ? stored : empty(generation);
        const effective = Math.max(nowMs, entry.seenAt ?? 0);
        const live = entry.wakes.filter(wake => wake.at > effective - WAKE_DAY_MS);
        if (entry.limitStopped !== undefined) {
          answer = { kind: 'stopped' };
          return file;
        }
        const reserved = live.find(wake => wake.tick === tick);
        if (reserved !== undefined) {
          answer = { kind: 'ok', prev: reserved.prev };
          // EVERY try sets its time to now BEFORE the send: a wake counts in the day it is really sent, and leaves the count 24 hours after
          // its last try, whatever became of the delivery. Nothing is settled, so nothing can be orphaned.
          const retried = {
            ...entry,
            wakes: live.map(wake => (wake.tick === tick ? { ...wake, at: effective } : wake)),
            seenAt: effective,
          };
          return tidy({ watches: { ...file.watches, [task]: retried } }, task, effective);
        }
        const limit = entry.limit ?? DEFAULT_MAX_WAKES_PER_DAY;
        if (live.length >= limit) {
          answer = { kind: 'limit', limit };
          return tidy(
            {
              watches: {
                ...file.watches,
                [task]: { ...entry, wakes: live, seenAt: effective, limitStopped: { at: effective, limit } },
              },
            },
            task,
            effective,
          );
        }
        const stamp = {
          at: effective,
          tick,
          ...(entry.reported === undefined ? {} : { prev: entry.reported }),
        };
        const { reported: before, ...rest } = entry;
        const said = input.setReported ? input.reported : before;
        const next: WatchWakeEntry = {
          ...rest,
          wakes: [...live, stamp],
          seenAt: effective,
          ...(said === undefined ? {} : { reported: said }),
        };
        answer = { kind: 'ok', prev: entry.reported };
        return tidy({ watches: { ...file.watches, [task]: next } }, task, effective);
      });
      if (!result.ok) return { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
    return answer;
  }

  /**
   * Changes one start's entry in one serialized write (the limit, the reason after a quiet check, a stop mark): guarded by the
   * generation, so another start's entry is never overwritten. `ok: false`: the file could not be read or written, or another start
   * holds the entry.
   */
  async change(
    task: string,
    generation: number,
    nowMs: number,
    change: (entry: WatchWakeEntry) => WatchWakeEntry,
  ): Promise<WakeRead> {
    const out: { made: WatchWakeEntry | typeof NEWER } = { made: empty(generation) };
    try {
      const result = await this.write(task, current => {
        const file = current ?? EMPTY_WATCH_WAKES;
        const stored = file.watches[task];
        if (stored !== undefined && stored.generation > generation) {
          out.made = NEWER;
          return file;
        }
        const entry = stored !== undefined && stored.generation === generation ? stored : empty(generation);
        const effective = Math.max(nowMs, entry.seenAt ?? 0);
        const changed = change(entry);
        out.made = {
          ...changed,
          seenAt: effective,
          wakes: changed.wakes.filter(wake => wake.at > effective - WAKE_DAY_MS),
        };
        return tidy({ watches: { ...file.watches, [task]: out.made } }, task, effective);
      });
      if (!result.ok) return { ok: false };
    } catch {
      return { ok: false };
    }
    return out.made === NEWER ? { ok: false } : { ok: true, facts: factsOf(out.made, nowMs) };
  }

  /**
   * A NEW start of the task: the entry of this generation holds the limit and the end fact, and KEEPS the times of the wakes of the
   * last 24 hours (they belong to the task). `refused` names when the budget is used up so a start can say so in one sentence.
   */
  async begin(input: {
    readonly task: string;
    readonly generation: number;
    readonly nowMs: number;
    readonly limit: number | undefined;
    readonly endFilled: boolean;
  }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly freeAt: number | undefined; readonly limit: number }
  > {
    const { task, generation, nowMs } = input;
    const limit = input.limit ?? DEFAULT_MAX_WAKES_PER_DAY;
    let used: number | undefined;
    let usedUp = false;
    try {
      const result = await this.write(task, current => {
        const file = current ?? EMPTY_WATCH_WAKES;
        const stored = file.watches[task];
        if (stored !== undefined && stored.generation > generation) {
          usedUp = true;
          return file;
        }
        const effective = Math.max(nowMs, stored?.seenAt ?? 0);
        const live = (stored?.wakes ?? []).filter(wake => wake.at > effective - WAKE_DAY_MS);
        if (live.length >= limit) {
          usedUp = true;
          used = freeAgainAt(live, limit, effective);
          return file;
        }
        const entry: WatchWakeEntry = {
          generation,
          wakes: live,
          seenAt: effective,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.endFilled ? { endFilled: true as const } : {}),
        };
        return tidy({ watches: { ...file.watches, [task]: entry } }, task, effective);
      });
      if (!result.ok) return { ok: false, freeAt: undefined, limit };
    } catch {
      return { ok: false, freeAt: undefined, limit };
    }
    return usedUp ? { ok: false, freeAt: used, limit } : { ok: true };
  }

  /**
   * Tidy up: an entry with no stop mark goes when its watch is no longer active (`active`: task to the generation that runs) and its
   * stamps are all older than 24 hours. The limit, the reason and the end fact do not keep it; an ACTIVE watch keeps its entry, however quiet.
   */
  async prune(active: ReadonlyMap<string, number>, nowMs: number): Promise<void> {
    try {
      await this.write('*', current => {
        const file = current ?? EMPTY_WATCH_WAKES;
        const kept = Object.entries(file.watches).filter(
          ([task, entry]) =>
            entry.limitStopped !== undefined ||
            active.get(task) === entry.generation ||
            // An entry written in the last 24 hours is never dropped on a snapshot of the active list taken before: a start that
            // slipped in between holds a fresh entry (begin writes seenAt) that the snapshot cannot know.
            (entry.seenAt ?? 0) > nowMs - WAKE_DAY_MS ||
            entry.wakes.some(wake => wake.at > Math.max(nowMs, entry.seenAt ?? 0) - WAKE_DAY_MS),
        );
        return kept.length === Object.keys(file.watches).length ? file : { watches: Object.fromEntries(kept) };
      });
    } catch {
      // The next fire tidies up again.
    }
  }

  /** Every start whose entry carries the mark of a stop by the limit; `ok: false` when the file cannot be read (unknown is NOT empty). */
  async limitStopped(): Promise<
    | {
        readonly ok: true;
        readonly marks: readonly {
          readonly task: string;
          readonly generation: number;
          readonly at: number;
          readonly limit: number;
        }[];
      }
    | { readonly ok: false }
  > {
    const read = await this.state.read(WATCH_WAKES_STATE);
    if (!read.ok) return { ok: false };
    return {
      ok: true,
      marks: Object.entries((read.value ?? EMPTY_WATCH_WAKES).watches).flatMap(([task, entry]) =>
        entry.limitStopped === undefined
          ? []
          : [{ task, generation: entry.generation, at: entry.limitStopped.at, limit: entry.limitStopped.limit }],
      ),
    };
  }
}
