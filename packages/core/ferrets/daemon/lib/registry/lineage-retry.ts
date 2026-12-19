import type { FerretId } from '../../../contract/index.ts';
import type { Log } from '@ferretry/kernel/contract';
import type { LineageRow } from './lineage-index.ts';
import { type LineageDurable, type LineageStore, loadLineage } from './lineage-store.ts';
import type { FerretRegistry } from './registry.ts';

/** The wait before the second read of an index the boot could not read; it doubles up to {@link LINEAGE_RETRY_CAP_MS}. */
export const LINEAGE_RETRY_FIRST_MS = 1_000;
/** The longest wait between two reads: a daemon whose index stays unreadable asks once a minute, forever (CORE-79). */
export const LINEAGE_RETRY_CAP_MS = 60_000;

export interface LineageRetryDeps {
  readonly store: Pick<LineageStore, 'page'>;
  readonly registry: Pick<FerretRegistry, 'lineage' | 'evict' | 'get'>;
  /** The mirror, held since the boot could not read the index: attached and released here, once, when a read succeeds. */
  readonly durable: Pick<LineageDurable, 'sink' | 'release'>;
  /** The ferret names the boot found on disk: a database row with no record there, none held since (and no tombstone) is forgotten. */
  readonly seen: ReadonlySet<string>;
  /** Waits; it rejects when `signal` aborts (the kernel clock's own sleep does). A daemon that stops makes {@link stopped} true. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Aborted when the daemon stops, so a wait of up to a minute ends at once instead of at its next wake-up. */
  readonly signal?: AbortSignal;
  readonly stopped: () => boolean;
  /** Told once, right after a reconcile, which ferrets really left memory (the archive pass's own exit steps). */
  readonly afterReconcile?: (left: readonly FerretId[]) => void;
  readonly log: Pick<Log, 'warn' | 'info'>;
}

/**
 * Reads the lineage database again, in the background, after a boot that could not (CORE-79). Until a read succeeds the mirror
 * is held and the archive and purge passes do not run. Each try reads EVERY page into a local list and touches nothing until
 * the whole list is read, so a partial read never reaches memory. The first success reconciles memory with the database
 * ONCE ({@link LineageIndex.reconcile}), attaches the sink, writes back what memory knows better (a ferret started or
 * revived meanwhile) and releases the mirror; then the loop ends. It never throws and never blocks: the daemon is up the
 * whole time. Answers whether the index was read (false: the daemon stopped first).
 */
export async function retryLineage(deps: LineageRetryDeps): Promise<boolean> {
  try {
    return await retryUntilRead(deps);
  } catch (error) {
    // Nothing here may become an unhandled rejection of a daemon that is otherwise up: say so, and stay unreconciled.
    deps.log.warn(
      'the lineage index could not be read again; the archive and purge passes stay off until the next start',
      {
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return false;
  }
}

async function retryUntilRead(deps: LineageRetryDeps): Promise<boolean> {
  let wait = LINEAGE_RETRY_FIRST_MS;
  for (let tries = 1; ; tries += 1) {
    try {
      await deps.sleep(wait, deps.signal);
    } catch (error) {
      // A wait that was aborted because the daemon stopped is the end of the loop, not a fault.
      if (deps.signal?.aborted === true) return false;
      throw error;
    }
    if (deps.stopped()) return false;
    wait = Math.min(wait * 2, LINEAGE_RETRY_CAP_MS);
    const rows: LineageRow[] = [];
    const read = await loadLineage(deps.store, { load: page => void rows.push(...page) }).catch((error: unknown) => ({
      ok: false as const,
      error: { kind: 'failed', message: String(error) },
    }));
    if (!read.ok) continue;
    if (deps.stopped()) return false;
    const { lineage } = deps.registry;
    const { evict, writeBack } = lineage.reconcile(rows);
    const left = evict.filter(ferret => deps.registry.evict(ferret));
    lineage.attach(deps.durable.sink);
    for (const row of writeBack) deps.durable.sink.upsert(row);
    // The same rule as a good boot: a row whose ferret has no record any more is forgotten, a tombstone never. A ferret started
    // since the boot is not on the boot's list but is held, so it stays.
    for (const ferret of lineage.ids())
      if (!deps.seen.has(ferret) && deps.registry.get(ferret) === undefined && !lineage.isPurged(ferret))
        lineage.delete(ferret);
    deps.durable.release();
    deps.afterReconcile?.(left);
    deps.log.info(
      'the lineage index was read after the boot could not; memory is reconciled and the archive passes run again',
      {
        tries,
        rows: rows.length,
        evicted: evict.length,
        writtenBack: writeBack.length,
      },
    );
    return true;
  }
}

/**
 * The two exit steps the archive pass does for the ferrets it takes out of memory, done for the ones a reconcile evicts (CORE-79):
 * the session store lets go of the index rows of the sessions the lineage index now says left, and each ferret that really left
 * memory is announced as archived (the registry's own `gone` is not the same announcement).
 */
export function afterLineageReconcile(deps: {
  readonly dropArchivedRows: () => unknown;
  readonly announce: (ferret: FerretId) => void;
}): (left: readonly FerretId[]) => void {
  return left => {
    deps.dropArchivedRows();
    for (const ferret of left) deps.announce(ferret);
  };
}
