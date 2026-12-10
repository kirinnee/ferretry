import type { Log, StatePort } from '@ferretry/kernel/contract';
import { mapLimit } from '@ferretry/std';
import { FerretFiles, type FerretId } from '../../../contract/index.ts';
import { PurgeMarkFile } from '../../../contract/state/purge-mark.state.ts';
import { holdDocuments, readFerretDocuments } from './ferret-disk.ts';
import type { LineageIndex } from './lineage-index.ts';
import { type LineageStore, loadLineage } from './lineage-store.ts';
import type { FerretRegistry } from './registry.ts';

/** How many ferrets' documents are read at once while the registry fills at boot (CORE-70). */
const HYDRATE_LIMIT = 16;

export interface RosterLoadPorts {
  readonly state: Pick<StatePort, 'read' | 'list'>;
  readonly registry: FerretRegistry;
  readonly store: Pick<LineageStore, 'page'>;
  /** Whether the session store's own archive registry says this ferret is archived. */
  readonly sessionArchived: (ferret: string) => boolean;
  /**
   * How many ferrets the session store's archive registry holds. With none AND no purge mark (a purge's
   * tombstone is in the index), no record can be skipped or must be refused, so the index is not read.
   */
  readonly sessionArchivedCount: () => number;
  /** Attaches the durable mirror once the index is loaded, so loaded rows are never written back. */
  readonly attach: (index: LineageIndex) => void;
  readonly log: Pick<Log, 'warn'>;
}

export interface RosterLoad {
  /** Some record or document could not be read whole: the roster is not whole. */
  readonly incomplete: boolean;
  /** The pane each held, not-stopped record named when it was found. */
  readonly panes: ReadonlyMap<FerretId, string>;
  /** How many ferret record files were read (the boot's cost; archived ferrets are not read). */
  readonly recordsRead: number;
  /** How many lineage rows came back from the index. */
  readonly indexed: number;
}

/**
 * THE BOOT (CORE-21): the lineage index is read first, by keyset pages (it stops when a page does not advance), then every
 * ferret on disk is read EXCEPT the ones both the index and the session store's archive say are archived. Boot cost is the
 * live ferrets plus one query per thousand lineage rows, never the history. (Nothing archived in either half: nothing to skip,
 * so the index is not read. The purge mark is asked, not only the session store: a purged ferret leaves the store's archive
 * but its tombstone stays in the index, and a boot must never hold a record the index says was purged.)
 *
 * Two ways the halves can disagree, and both resolve to the safe side:
 *   - the index says archived but the session store does not (a revive that crashed between the two): the ferret is live;
 *   - the store says archived but the index does not (an archive that crashed between the two): it is read once and moved.
 * An index that cannot be read at all is an index with nothing in it: every ferret is read from its record.
 */
export async function loadRoster(ports: RosterLoadPorts): Promise<RosterLoad> {
  const { registry, state, log } = ports;
  const names = await state.list(FerretFiles);
  const archivedAny = async (): Promise<boolean> => {
    if (ports.sessionArchivedCount() > 0) return true;
    // A purge's tombstone lives in the index only: the mark (written before the first one) says one may exist. A mark that cannot be read is read as present.
    const mark = await state.read(PurgeMarkFile);
    return !mark.ok || mark.value !== undefined;
  };
  const loaded = (await archivedAny())
    ? await loadLineage(ports.store, registry.lineage)
    : ({ ok: true, value: 0 } as const);
  if (!loaded.ok) {
    // A failure part-way leaves the pages already read in the index: they would still make the boot skip records. Cleared
    // BEFORE the mirror attaches (nothing is written back), so "cannot load" is exactly "no eviction, every record read".
    for (const ferret of registry.lineage.ids()) registry.lineage.delete(ferret);
    log.warn(
      'the lineage index could not be read, so no ferret is archived this run and every ferret is read from its own record',
      { error: loaded.error.kind },
    );
  }
  ports.attach(registry.lineage);
  const panes = new Map<FerretId, string>();
  const seen = new Set<string>();
  let incomplete = false;
  // Which ferrets are read is decided first, in name order (archived ones are skipped); only the READS overlap, HYDRATE_LIMIT at
  // a time (CORE-70). The answers are then applied one by one in name order, so the registry, the panes and the
  // incomplete flags come out exactly as a serial loop built them.
  const toRead: string[] = [];
  for (const name of names) {
    seen.add(name);
    // A purged ferret is gone for good: a record a crash left behind is never read or held (the next purge pass finishes it).
    if (loaded.ok && registry.lineage.isPurged(name as FerretId)) continue;
    if (loaded.ok && registry.lineage.isArchived(name as FerretId) && ports.sessionArchived(name)) continue;
    toRead.push(name);
  }
  const reads = await mapLimit(toRead, HYDRATE_LIMIT, async name => ({
    name,
    read: await readFerretDocuments(state, name),
  }));
  for (const { name, read } of reads) {
    if (read.kind === 'unreadable') {
      log.warn('a ferret record could not be read', { file: read.file });
      incomplete = true;
      continue;
    }
    if (read.kind === 'absent') {
      incomplete = true;
      continue;
    }
    const record = read.documents.record;
    holdDocuments(registry, read.documents);
    if (record.handle !== undefined && record.state !== 'stopped') panes.set(record.id, record.handle);
    for (const file of read.documents.unreadable) {
      incomplete = true;
      log.warn('a ferret document could not be read', { file });
    }
    // Only a STOPPED ferret leaves: one the record says is running stays live whatever the archive record says (an adopted
    // live pane writes only the record). Asked at apply time, as the serial loop asked it.
    if (loaded.ok && ports.sessionArchived(name) && record.state === 'stopped') registry.evict(record.id);
  }
  // A row whose ferret has no record any more (removed from disk) is forgotten: the index never outlives its ferrets. A row
  // with a purge mark is the tombstone and is never forgotten: it is what answers 410 and what finishes a half-done purge.
  if (loaded.ok)
    for (const id of registry.lineage.ids())
      if (!seen.has(id) && !registry.lineage.isPurged(id)) registry.lineage.delete(id);
  return { incomplete, panes, recordsRead: toRead.length, indexed: loaded.ok ? loaded.value : 0 };
}
