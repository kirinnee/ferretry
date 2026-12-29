/**
 * THE ONE WAY A PROOF THAT READS ONE THING PER ID KEEPS WHAT IT READ (an item of the agenda, a topic). An id a visible text holds (`want`) is
 * read ONCE, again when its owner says it changed, and again when the event feed was away; a read asked for while the same one runs is made
 * once more when that one ends, never dropped. A missing thing (404) or a refusal (403) says "not there"; a lost connection or a failing
 * daemon keeps what was known. (A proof that reads a whole list per ferret is `listed-proof.ts`.)
 */

import { whenFeedReturns } from './listed-proof.ts';
import type { ReferenceProof } from './reference-proof.ts';

/** The most ids one machine's proof holds at once: a transcript cites a handful, never thousands. */
const MOST_IDS = 500;

export interface AskedProofOptions<Found> {
  /** Reads one thing; a refusal or a failure throws with its `status`. */
  readonly read: (id: string) => Promise<Found>;
  /** The owner's change events: the id that changed, or none when anything may have. Returns how to stop. Absent: none. */
  readonly changes?: ((onChange: (id: string | undefined) => void) => () => void) | undefined;
  readonly feed?: Parameters<typeof whenFeedReturns>[0];
}

export interface Asked<Found> extends Required<Pick<ReferenceProof, 'subscribe' | 'watch' | 'want'>> {
  /** What was read of `id`; `undefined` while it is not known, and for a thing that is not there. */
  readonly found: (id: string) => Found | undefined;
}

export function createAskedProof<Found>({ read: readOne, changes, feed }: AskedProofOptions<Found>): Asked<Found> {
  const listeners = new Set<() => void>();
  const held = new Map<string, { readonly found: Found | undefined }>();
  const wanted = new Set<string>();
  const inFlight = new Set<string>();
  /** A thing whose change arrived while it was being read: read once more when that read ends. */
  const dirty = new Set<string>();
  let watchers = 0;
  let stop: (() => void)[] = [];
  const keep = (id: string, found: Found | undefined): void => {
    held.set(id, { found });
    for (const listener of [...listeners]) listener();
  };
  const read = (id: string): void => {
    if (inFlight.has(id)) {
      dirty.add(id);
      return;
    }
    inFlight.add(id);
    const done = (): void => {
      inFlight.delete(id);
      if (dirty.delete(id) && wanted.has(id)) read(id);
    };
    readOne(id).then(
      found => {
        keep(id, found);
        done();
      },
      (error: unknown) => {
        const status = (error as { readonly status?: number } | undefined)?.status;
        const before = held.get(id);
        if (
          (status === 403 || status === 404 || status === 410) &&
          (before === undefined || before.found !== undefined)
        )
          keep(id, undefined);
        done();
      },
    );
  };
  const readAll = (): void => {
    for (const id of wanted) read(id);
  };
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      watchers += 1;
      if (watchers === 1)
        stop = [
          changes?.(id => {
            if (id === undefined) readAll();
            else if (wanted.has(id)) read(id);
          }) ?? (() => undefined),
          // The bus has no memory: when the feed comes live after being away, what it said meanwhile is read again.
          whenFeedReturns(feed)(readAll),
        ];
      let released = false;
      return () => {
        if (released) return;
        released = true;
        watchers -= 1;
        if (watchers > 0) return;
        for (const each of stop) each();
        stop = [];
        wanted.clear();
        dirty.clear();
      };
    },
    want: ids => {
      for (const id of ids) {
        if (wanted.has(id) || wanted.size >= MOST_IDS) continue;
        wanted.add(id);
        read(id);
      }
    },
    found: id => held.get(id)?.found,
  };
}
