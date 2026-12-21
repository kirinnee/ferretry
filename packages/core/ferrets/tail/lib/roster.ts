/**
 * WHICH FERRETS HAVE A TAIL, and which transcript file each one writes: the daemon's answer to the Tail host. It reads the
 * ferret registry and asks each ferret's harness for the file it proves (`transcriptStamp`), so Ferrets opens no transcript
 * path of its own. The answer is kept so the supervisor can read it at once; a ferret whose harness has proved no file yet
 * has no tail yet and is looked at again on every tick.
 *
 * THE COST OF LOOKING. A look is one stat through the harness's pinned root (2-4 ms, a sweep of 300 ferrets 560-1270 ms), and
 * a ferret's file almost never moves, so nothing looks at every ferret every 5 s. A look happens when something about ONE ferret
 * changed (`refreshFerret`: it started, stopped, was handed a message), and the 5 s `tick` looks only at the ferrets that have no
 * proven file yet, those a change touched in the last {@link HOT_MS} (a new transcript after `/clear` or a resume shows up a
 * moment after the message that caused it), and a rotating slice of the rest so that each is seen at least once a minute.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { TailFile } from '../../contract/index.ts';
import type { RosterItem } from './supervisor.ts';

/** How long a ferret a change touched is looked at on every tick (the harness proves a new file a moment after the message). */
export const HOT_MS = 15_000;
/** The ticks (5 s each) in which every ferret is seen at least once, whatever changed: a minute. */
export const ROTATION_TICKS = 12;
/** A stamp gets one second; expired generations are ignored and fresh attempts back off to a minute. */
const STAMP_TIMEOUT_MS = 1_000;
const STAMP_PARALLEL = 8;
const STAMP_RETRY_CAP_MS = 60_000;

export interface RosterSource {
  /** Every ferret that is not stopped, with the harness it runs. */
  live(): readonly { readonly ferretId: string; readonly harness: string | undefined }[];
  /** The transcript file the ferret's harness proves right now, and what it is, or `undefined`. Never rejects. */
  transcript(ferretId: string): Promise<TailFile | undefined>;
  /** The time now, in milliseconds (the clock the daemon runs on). */
  nowMs(): number;
  readonly after: Clock['after'];
}

export interface TailRoster {
  list(): readonly RosterItem[];
  onChange(listener: () => void): Cancel;
  /** Looks at every live ferret again: for a start, or to be sure. Costs one look per live ferret. */
  refresh(): Promise<void>;
  /** Looks at this one ferret now (it started, stopped, was handed a message) and keeps looking at it every tick for {@link HOT_MS}. */
  refreshFerret(ferretId: string): Promise<void>;
  /** The 5 s look: ferrets with no proven file, ferrets a change touched lately, and the next slice of the rest. */
  tick(): Promise<void>;
}

export function createTailRoster(source: RosterSource): TailRoster {
  let items: readonly RosterItem[] = [];
  const listeners = new Set<() => void>();
  let signature = '[]';
  /** What each ferret's harness last proved (`undefined`: nothing yet). */
  const proved = new Map<string, TailFile | undefined>();
  /** Until when a ferret is looked at on every tick. */
  const hotUntil = new Map<string, number>();
  let cursor = 0;
  let chain: Promise<void> = Promise.resolve();
  let fullQueued: Promise<void> | undefined;
  let tickQueued: Promise<void> | undefined;
  let changesQueued: Promise<void> | undefined;
  const queued = new Set<string>();
  const pending = new Map<string, { readonly done: Promise<void>; readonly retire: Cancel }>();
  const retries = new Map<string, { readonly failures: number; readonly at: number }>();

  const publish = (): void => {
    const live = source.live();
    const liveIds = new Set(live.map(ferret => ferret.ferretId));
    for (const id of [...proved.keys()]) if (!liveIds.has(id)) proved.delete(id);
    for (const id of [...hotUntil.keys()]) if (!liveIds.has(id)) hotUntil.delete(id);
    for (const [id, lookup] of pending) if (!liveIds.has(id)) lookup.retire();
    for (const id of [...retries.keys()]) if (!liveIds.has(id)) retries.delete(id);
    const next: RosterItem[] = [];
    for (const { ferretId, harness } of live) {
      const found = proved.get(ferretId);
      if (harness === undefined || found === undefined) continue;
      // Picked, never spread: a harness's answer may carry more (a stat), which would read as a change on every look.
      next.push({
        ferretId,
        harness,
        file: found.file,
        ...(found.format === undefined ? {} : { format: found.format }),
        ...(found.session === undefined ? {} : { session: found.session }),
        // A function never moves the signature (it is not JSON): only the file or its format does.
        ...(found.settled === undefined ? {} : { settled: found.settled }),
      });
    }
    const moved = JSON.stringify(next);
    if (moved === signature) return;
    signature = moved;
    items = next;
    for (const listener of [...listeners])
      try {
        listener();
      } catch {
        // The other listeners still hear the change.
      }
  };
  const stamp = (id: string): Promise<void> => {
    const held = pending.get(id);
    if (held !== undefined) return held.done;
    // Ticks choose an unproved ferret again. Backoff is a skip, never a wait shared by healthy ferrets.
    if ((retries.get(id)?.at ?? 0) > source.nowMs()) return Promise.resolve();
    let resolve!: () => void;
    const done = new Promise<void>(finished => {
      resolve = finished;
    });
    let cancel: Cancel | undefined;
    const mine = {
      done,
      retire: () => {
        cancel?.();
        if (pending.get(id) === mine) pending.delete(id);
        resolve();
      },
    };
    pending.set(id, mine);
    const start = (): void => {
      cancel = source.after(milliseconds(STAMP_TIMEOUT_MS), () => {
        const failures = Math.min((retries.get(id)?.failures ?? 0) + 1, 7);
        const pause = Math.min(STAMP_RETRY_CAP_MS, STAMP_TIMEOUT_MS * 2 ** (failures - 1));
        retries.set(id, { failures, at: source.nowMs() + pause });
        mine.retire();
      });
      void source
        .transcript(id)
        .catch(() => undefined)
        .then(found => {
          // Only this generation may publish. An answer from a retired timeout cannot overwrite its replacement.
          if (pending.get(id) !== mine) return;
          proved.set(id, found);
          retries.delete(id);
          mine.retire();
        });
    };
    start();
    return done;
  };
  /** Bounded concurrent lookups: a stuck stamp cannot hold the roster or grow a backlog. */
  const look = async (ids: readonly string[]): Promise<void> => {
    const harnessOf = new Map(source.live().map(ferret => [ferret.ferretId, ferret.harness]));
    let at = 0;
    const worker = async (): Promise<void> => {
      while (at < ids.length) {
        const id = ids[at++] as string;
        if (harnessOf.get(id) === undefined) proved.delete(id);
        else await stamp(id);
      }
    };
    await Promise.all(Array.from({ length: Math.min(STAMP_PARALLEL, ids.length) }, worker));
    publish();
  };
  /** Jobs run one at a time, in the order they were asked. */
  const serial = (job: () => Promise<void>): Promise<void> => {
    chain = chain.then(job, job);
    return chain;
  };

  return {
    list: () => items,
    onChange: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    // One pass at a time; one asked for while another waits is that one (it reads the live list when it runs, so no change is missed).
    refresh: () => {
      fullQueued ??= serial(async () => {
        fullQueued = undefined;
        await look(source.live().map(ferret => ferret.ferretId));
      });
      return fullQueued;
    },
    refreshFerret: ferretId => {
      // A stop needs no stamp and is published even while an earlier pass is awaiting one.
      publish();
      hotUntil.set(ferretId, source.nowMs() + HOT_MS);
      queued.add(ferretId);
      changesQueued ??= serial(async () => {
        changesQueued = undefined;
        const ids = [...queued];
        queued.clear();
        if (ids.length > 0) await look(ids);
      });
      return changesQueued;
    },
    tick: () => {
      tickQueued ??= serial(async () => {
        tickQueued = undefined;
        const now = source.nowMs();
        const live = source.live().map(ferret => ferret.ferretId);
        const chosen = new Set(live.filter(id => proved.get(id) === undefined || (hotUntil.get(id) ?? 0) > now));
        // The rotation walks the whole live list in order, a twelfth of it a tick, so each ferret is seen once a minute.
        const all = [...live].sort();
        const size = Math.ceil(all.length / ROTATION_TICKS);
        for (let at = 0; at < size; at += 1) {
          const id = all[(cursor + at) % all.length];
          if (id !== undefined) chosen.add(id);
        }
        cursor = all.length === 0 ? 0 : (cursor + size) % all.length;
        await look([...chosen]);
      });
      return tickQueued;
    },
  };
}
