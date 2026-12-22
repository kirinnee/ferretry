/**
 * THE ONE WAY A PROOF THAT READS A WHOLE LIST PER FERRET KEEPS IT (terminals, browser pages, skills): hold the list while a text
 * on screen names the kind, read it again when its owner says it changed, and NEVER call a thing closed on a list that could not
 * have known it.
 *
 * A list read before a key was asked about, or one that failed, says nothing about that key. So a key that is not in the held list
 * is `undefined` (the text stays text) until a read that STARTED AFTER the key was wanted comes back without it; only then is it
 * `closed`. That is what keeps a shell a ferret opened a moment ago, and an event nobody heard, from being drawn struck through.
 *
 * COST. Wanting keys never reads per key: every key wanted in one tick (a chat mounting 200 messages) shares ONE read, and a key
 * that a read did not find is not asked again until the owner reports a change or the connection comes back, so an old chat full of
 * dead shells costs one read, not one per message. A failed read leaves its keys as text and is not retried by the same keys either.
 */

import type { ReferenceProofAnswer, ReferenceProofScope } from './reference-proof.ts';

/** What a held list says about one key: held, held but without it (a complete list), or not able to say. */
export type ListedJudgement = 'open' | 'absent' | 'unknown';

export interface ListedProofOptions<List> {
  /** Reads one ferret's list. `quiet` is true while a text only SHOWS the kind (no passkey prompt for a read nobody asked for), false for a press. A refusal or failure throws. */
  readonly read: (ferret: string, quiet: boolean) => Promise<List>;
  /** What `list` says about `key` for `ferret`. `absent` only from a COMPLETE list. */
  readonly judge: (list: List, ferret: string, key: string) => ListedJudgement;
  /** The owner's own change events: calls `onChange(ferret)` for a ferret whose list may have moved. Returns how to stop. Absent: none. */
  readonly changes?: (onChange: (ferret: string) => void) => () => void;
  /** The connection came back after being down: events may have been missed meanwhile. Returns how to stop. Absent: none. */
  readonly live?: (onLive: () => void) => () => void;
}

export interface Listed<List> {
  readonly subscribe: (listener: () => void) => () => void;
  readonly watch: (scope: ReferenceProofScope) => () => void;
  readonly want: (keys: readonly string[], scope: ReferenceProofScope) => void;
  /** `open`, `closed`, or `undefined` ("cannot say"): never `closed` from a list that predates the key or from a failed read. */
  readonly state: (key: string, scope: ReferenceProofScope) => ReferenceProofAnswer['state'] | undefined;
  /** Reads the list again now, keeps it, and hands it back (`undefined` when the read failed). For a click that asks again. */
  readonly reread: (scope: ReferenceProofScope) => Promise<List | undefined>;
}

interface Entry<List> {
  list: List | undefined;
  watchers: number;
  /** Every key a text has named since this ferret was first watched. */
  readonly wanted: Set<string>;
  /** Keys a read that started after they were wanted came back without (a complete list): proved gone. */
  readonly settled: Set<string>;
  /** Keys a read has been asked for since the last change: not asked for again until one (or a reconnect). */
  readonly tried: Set<string>;
  running: boolean;
  again: boolean;
  scheduled: boolean;
  /** Reads started, and the newest one whose answer was kept: an older read that ends late is dropped. */
  started: number;
  applied: number;
}

export function createListedProof<List>(options: ListedProofOptions<List>): Listed<List> {
  const entries = new Map<string, Entry<List>>();
  const listeners = new Set<() => void>();
  let offChanges: (() => void) | undefined;
  let offLive: (() => void) | undefined;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** Keeps `list`, and settles every key that was wanted when its read started and is not in it. */
  const accept = (ferret: string, entry: Entry<List>, list: List, asked: ReadonlySet<string>): void => {
    entry.list = list;
    for (const key of asked) {
      if (options.judge(list, ferret, key) === 'absent') entry.settled.add(key);
      else entry.settled.delete(key);
    }
    notify();
  };

  const run = async (ferret: string, entry: Entry<List>): Promise<void> => {
    if (entry.running) {
      entry.again = true;
      return;
    }
    entry.running = true;
    try {
      do {
        entry.again = false;
        const asked = new Set(entry.wanted);
        entry.started += 1;
        const mine = entry.started;
        try {
          const list = await options.read(ferret, true);
          if (entries.get(ferret) !== entry) return;
          if (mine > entry.applied) {
            entry.applied = mine;
            accept(ferret, entry, list, asked);
          }
        } catch {
          // A failed read proves nothing, and the lost connection that failed it may be why a shell looks gone: what was struck through
          // goes back to text until a read comes back (an open key stays open: the held list still holds it).
          if (entries.get(ferret) === entry && entry.settled.size > 0) {
            entry.settled.clear();
            notify();
          }
        }
      } while (entry.again && entries.get(ferret) === entry);
    } finally {
      entry.running = false;
    }
  };

  /** One read for everything asked in this tick: reads are started from a microtask, after every text has named its keys. */
  const schedule = (ferret: string, entry: Entry<List>): void => {
    if (entry.scheduled) return;
    entry.scheduled = true;
    queueMicrotask(() => {
      entry.scheduled = false;
      if (entries.get(ferret) === entry) void run(ferret, entry);
    });
  };

  const changed = (ferret: string): void => {
    const entry = entries.get(ferret);
    if (entry === undefined) return;
    entry.tried.clear();
    schedule(ferret, entry);
  };

  const recovered = (): void => {
    for (const [ferret, entry] of entries) {
      entry.tried.clear();
      schedule(ferret, entry);
    }
  };

  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: scope => {
      const ferret = scope.ferret;
      if (ferret === undefined) return () => undefined;
      let entry = entries.get(ferret);
      if (entry === undefined) {
        entry = {
          list: undefined,
          watchers: 0,
          wanted: new Set(),
          settled: new Set(),
          tried: new Set(),
          running: false,
          again: false,
          scheduled: false,
          started: 0,
          applied: 0,
        };
        entries.set(ferret, entry);
        schedule(ferret, entry);
      }
      entry.watchers += 1;
      offChanges ??= options.changes?.(changed);
      offLive ??= options.live?.(recovered);
      const held = entry;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held.watchers -= 1;
        if (held.watchers > 0) return;
        if (entries.get(ferret) === held) entries.delete(ferret);
        if (entries.size === 0) {
          offChanges?.();
          offChanges = undefined;
          offLive?.();
          offLive = undefined;
        }
      };
    },
    want: (keys, scope) => {
      const ferret = scope.ferret;
      const entry = ferret === undefined ? undefined : entries.get(ferret);
      if (ferret === undefined || entry === undefined) return;
      let ask = false;
      for (const key of keys) {
        entry.wanted.add(key);
        if (entry.tried.has(key) || entry.settled.has(key)) continue;
        if (entry.list !== undefined && options.judge(entry.list, ferret, key) === 'open') continue;
        entry.tried.add(key);
        ask = true;
      }
      if (ask) schedule(ferret, entry);
    },
    state: (key, scope) => {
      const ferret = scope.ferret;
      const entry = ferret === undefined ? undefined : entries.get(ferret);
      if (ferret === undefined || entry === undefined || entry.list === undefined) return undefined;
      const judged = options.judge(entry.list, ferret, key);
      if (judged === 'open') return 'open';
      return judged === 'absent' && entry.settled.has(key) ? 'closed' : undefined;
    },
    reread: async scope => {
      const ferret = scope.ferret;
      if (ferret === undefined) return undefined;
      const entry = entries.get(ferret);
      if (entry !== undefined) entry.started += 1;
      const mine = entry?.started ?? 0;
      const asked = new Set(entry?.wanted);
      try {
        const list = await options.read(ferret, false);
        if (entry !== undefined && entries.get(ferret) === entry && mine > entry.applied) {
          entry.applied = mine;
          accept(ferret, entry, list, asked);
        }
        return list;
      } catch {
        return undefined;
      }
    },
  };
}

/** The connection-came-back option of {@link ListedProofOptions} (and of any proof fed by events) over a plugin client's feed. */
export const whenFeedReturns =
  (
    feed:
      | {
          readonly isLive: () => boolean;
          readonly subscribeLive: (listener: (live: boolean) => void) => () => void;
        }
      | undefined,
  ) =>
  (onBack: () => void): (() => void) => {
    if (feed === undefined) return () => undefined;
    let was = feed.isLive();
    return feed.subscribeLive(live => {
      const back = live && !was;
      was = live;
      if (back) onBack();
    });
  };
