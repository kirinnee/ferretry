import type { RetentionOutcome } from '@ferretry/kernel/contract';
import type { FerretId } from '../../../contract/index.ts';
import type { LineageIndex } from './lineage-index.ts';

/**
 * THE FERRET PURGE (CORE-20): removing an archived ferret for good, safely. The kernel's retention runner asks; this is
 * the owner's half of the contract (`Archivable.remove`): it takes the ferret's OWN per-id serial, re-checks under it, writes
 * the tombstone, and only then removes anything.
 *
 * ORDER, and why each step is where it is:
 *   1. In the ferret's lane (no write to it can be in flight, none can start): it must still be archived, not held in
 *      memory, and nothing about it may be unfinished ({@link FerretPurgeDeps.inUse}). A refusal changes nothing.
 *   2. THE TOMBSTONE is committed to the lineage database (`purge: started`) BEFORE a file goes. From here every door
 *      answers `410 ferret_purged` and a storage write throws `SessionPurgedError`, so nothing can make the folder again.
 *      A tombstone that cannot commit is un-written and the purge refused: no file has gone.
 *   3. The files go (the session folder, the other documents, `ferret.json` LAST); the tombstone row itself is the only archive record, and
 *      `purge: done` takes what the archive kept with it.
 *   4. `purge: done` is committed. A crash anywhere between 2 and 4 leaves `started`, which the runner finds again by one
 *      indexed query (`dueDelete`) and finishes: removal is idempotent and never needs the first checks again.
 *
 * The lineage ROW stays (id, parent, mode, state): who started whom never changes, so a live helper of a purged lead keeps
 * its reach (CORE-21).
 */
export interface FerretPurgeDeps {
  readonly lineage: Pick<LineageIndex, 'get' | 'setPurge' | 'clearStartedPurge'>;
  /** Commits every pending lineage change; whether it is all committed. */
  readonly flush: () => Promise<boolean>;
  /** The ferret's own serial lane (the session store's). `work` must not take it again. */
  readonly inLane: <T>(id: FerretId, work: () => Promise<T>) => Promise<T>;
  /** Whether the daemon holds a record for this ferret in memory (a revived one is held). */
  readonly held: (id: FerretId) => boolean;
  /** A sentence naming what is not finished (a send, a receipt, an outbox row, a move), or none. */
  readonly inUse: (id: FerretId) => Promise<string | undefined>;
  /** Whether an item of it still waits for the owner. Asked only when the age rule deletes by itself: a person who deletes by hand is not stopped. */
  readonly openItem?: (id: FerretId) => Promise<boolean>;
  /** Whether the owner keeps it or let go of it less than a day ago, asked with no wait in the step that writes the tombstone: a Keep pressed until then saves it. */
  readonly kept: (id: FerretId) => boolean;
  /** Removes the ferret's files and its archive entry. Idempotent: a missing file is fine. Throws on a real fault. */
  readonly removeFiles: (id: FerretId) => Promise<void>;
  readonly warn: (message: string, fields: Record<string, string | number | boolean | null | undefined>) => void;
}

export function ferretRemover(deps: FerretPurgeDeps): (id: string, bySetting?: true) => Promise<RetentionOutcome> {
  /**
   * A ferret memory already says is deleted, asked about again: the runner only asks for what the DATABASE says is due, so
   * the database has not committed it. Commit it again, and count it GONE, never deleted: this pass deleted nothing.
   */
  const settledAlready = async (raw: string): Promise<RetentionOutcome> => {
    if (!(await deps.flush()))
      deps.warn('a purge finished but the lineage index has not committed it; the next pass commits it again', {
        ferret: raw,
      });
    return { done: false, why: 'gone', sentence: `ferret ${raw} is already deleted` };
  };
  return async (raw, bySetting) => {
    const id = raw as FerretId;
    const first = deps.lineage.get(id);
    if (first === undefined) return { done: false, why: 'gone', sentence: `no ferret ${raw}` };
    if (first.purge === 'done') return await settledAlready(raw);
    return await deps.inLane(id, async (): Promise<RetentionOutcome> => {
      const row = deps.lineage.get(id);
      if (row === undefined) return { done: false, why: 'gone', sentence: `no ferret ${raw}` };
      if (row.purge === 'done') return await settledAlready(raw);
      if (row.purge === undefined) {
        const notArchived = (): RetentionOutcome => ({
          done: false,
          why: 'not_archived',
          sentence: `ferret ${raw} is not archived, so it is not deleted`,
        });
        const stillArchived = (): boolean => (deps.lineage.get(id)?.archived ?? false) && !deps.held(id);
        if (!stillArchived()) return notArchived();
        const busy = await deps.inUse(id);
        if (busy !== undefined) return { done: false, why: 'in_use', sentence: `ferret ${raw} is kept: ${busy}` };
        // An answer would reach nobody. A list that cannot be read rejects, and nothing is deleted.
        if (bySetting === true && (await deps.openItem?.(id)) === true)
          return { done: false, why: 'in_use', sentence: `ferret ${raw} is kept: an item of it waits for you` };
        // The check and the tombstone are ONE synchronous step: a revive that held the record during `inUse` is seen here.
        if (!stillArchived()) return notArchived();
        if (deps.kept(id))
          return {
            done: false,
            why: 'in_use',
            sentence: `ferret ${raw} is kept: you chose to keep it, or let go of it less than a day ago`,
          };
        deps.lineage.setPurge(id, 'started');
        if (!(await deps.flush())) {
          deps.lineage.clearStartedPurge(id);
          return {
            done: false,
            why: 'refused',
            sentence: `ferret ${raw} is kept: the lineage index could not commit the deletion`,
          };
        }
      }
      // A tombstone found on a ferret the daemon holds (it was resumed while the lineage index could not be read, CORE-79) is
      // never finished over a running ferret: it waits for a later pass, once nothing holds it.
      if (row.purge === 'started' && deps.held(id))
        return {
          done: false,
          why: 'in_use',
          sentence: `ferret ${raw} is kept: the daemon holds it while its deletion is pending`,
        };
      try {
        await deps.removeFiles(id);
      } catch (error) {
        const sentence = error instanceof Error ? error.message : String(error);
        deps.warn('a purge could not remove a ferret’s files; the next pass finishes it', {
          ferret: raw,
          error: sentence,
        });
        return {
          done: false,
          why: 'refused',
          sentence: `ferret ${raw} is half removed and will be finished: ${sentence}`,
        };
      }
      deps.lineage.setPurge(id, 'done');
      // Deleted for good all the same, but the database still says `started`: it is not counted as deleted this time (the next
      // pass commits it again and counts it gone), so the `deleted` number never exceeds what was really removed.
      if (!(await deps.flush())) {
        deps.warn('a purge finished but the lineage index has not committed it; the next pass commits it again', {
          ferret: raw,
        });
        return { done: false, why: 'gone', sentence: `ferret ${raw} is deleted; its row is not committed yet` };
      }
      return { done: true };
    });
  };
}
