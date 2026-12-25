import type { Log, StatePort } from '@ferretry/kernel/contract';
import { mapLimit } from '@ferretry/std';
import { ConversationLeaseFiles, FerretFiles, type FerretId } from '../../../contract/index.ts';
import { holdDocuments, readFerretDocuments } from './ferret-disk.ts';
import type { LineageIndex } from './lineage-index.ts';
import { type LineageStore, loadLineage } from './lineage-store.ts';
import type { FerretRegistry } from './registry.ts';

/** How many ferrets' documents are read at once while the registry fills at boot (CORE-70). */
const HYDRATE_LIMIT = 64;

export interface RosterLoadPorts {
  readonly state: Pick<StatePort, 'read' | 'list'>;
  readonly registry: FerretRegistry;
  readonly store: Pick<LineageStore, 'page'>;
  /** Attaches the durable mirror once the index is loaded, so loaded rows are never written back. */
  readonly attach: (index: LineageIndex) => void;
  /**
   * The index could not be read (CORE-79): the mirror is NOT attached and is held instead, so nothing the boot holds from the
   * records on disk is written over the database, and no archive or purge is committed. The caller reads the index again.
   */
  readonly hold: () => void;
  readonly log: Pick<Log, 'warn'>;
  /** Waits for a lineage store that is still building (CORE-78); absent, a store that answers `upgrading` is "cannot be read". */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface RosterLoad {
  /** Some record or document could not be read whole: the roster is not whole. */
  readonly incomplete: boolean;
  /** The ids whose RECORD could not be read or was missing (the roster is not whole only for them): what `unreadableRecords` answers. */
  readonly unreadableIds: ReadonlySet<string>;
  /** The pane each held, not-stopped record named when it was found. */
  readonly panes: ReadonlyMap<FerretId, string>;
  /** How many ferret record files were read (the boot's cost; archived ferrets are not read). */
  readonly recordsRead: number;
  /** How many lineage rows came back from the index. */
  readonly indexed: number;
  /** False when the index could not be read: the mirror is held until a background read succeeds (`retryLineage`). */
  readonly lineageKnown: boolean;
  /** The ferret names found on disk, for the reconcile that follows a failed read. */
  readonly seen: ReadonlySet<string>;
}

/**
 * THE BOOT (CORE-21): the lineage index is read first, by keyset pages (it stops when a page does not advance), then every
 * ferret on disk is read EXCEPT the ones the index says are archived (CORE-20b: the index is the ONLY record of that, so there
 * is no second half to disagree with). Boot cost is the live ferrets plus one query per thousand lineage rows, never the
 * history. The index is ALWAYS read (one page on a machine that has archived nothing): a purged ferret's tombstone lives only
 * there, and a boot must never hold a record the index says was purged, so no file or flag is asked first that a hand edit
 * could make say "nothing to read". An index that cannot be read at all is an index with nothing in it: every ferret is read
 * from its record, and NOTHING is written to the database that run: the mirror stays unattached (held) until a background read
 * succeeds and reconciles memory with it once (CORE-79), because the database is the only record of who is archived or
 * purged and a boot that wrote its own guess over it destroyed both.
 */
/**
 * Ferrets' own folders that sit beside the ferret folders in the same state tree and are never a ferret: the conversation
 * leases. Listing `*\/ferret.json` names them too, and a name with no record would mark the whole roster incomplete.
 */
const NOT_FERRETS: ReadonlySet<string> = new Set([ConversationLeaseFiles.path.split('/')[0]!]);

export async function loadRoster(ports: RosterLoadPorts): Promise<RosterLoad> {
  const { registry, state, log } = ports;
  const names = (await state.list(FerretFiles)).filter(name => !NOT_FERRETS.has(name));
  const loaded = await loadLineage(ports.store, registry.lineage, {
    ...(ports.sleep === undefined ? {} : { sleep: ports.sleep }),
    log,
  });
  if (!loaded.ok) {
    // A failure part-way leaves the pages already read in the index: they would still make the boot skip records. Cleared
    // with no mirror attached (nothing is written), so "cannot load" is exactly "no eviction, every record read".
    for (const ferret of registry.lineage.ids()) registry.lineage.delete(ferret);
    log.warn(
      'the lineage index could not be read, so no ferret is archived or deleted and the database is not written until it is read; every ferret is read from its own record and the index is read again in the background',
      { error: loaded.error.kind },
    );
    ports.hold();
  } else ports.attach(registry.lineage);
  const panes = new Map<FerretId, string>();
  const seen = new Set<string>();
  let incomplete = false;
  const unreadableIds = new Set<string>();
  // Which ferrets are read is decided first, in name order (archived ones are skipped); only the READS overlap, HYDRATE_LIMIT at
  // a time (CORE-70). The answers are then applied one by one in name order, so the registry, the panes and the
  // incomplete flags come out exactly as a serial loop built them.
  const toRead: string[] = [];
  for (const name of names) {
    seen.add(name);
    // A purged ferret is gone for good: a record a crash left behind is never read or held (the next purge pass finishes it).
    if (loaded.ok && registry.lineage.isPurged(name as FerretId)) continue;
    if (loaded.ok && registry.lineage.isArchived(name as FerretId)) continue;
    toRead.push(name);
  }
  const reads = await mapLimit(toRead, HYDRATE_LIMIT, async name => await readFerretDocuments(state, name));
  for (const [at, read] of reads.entries()) {
    if (read.kind === 'unreadable') {
      log.warn('a ferret record could not be read', { file: read.file });
      incomplete = true;
      unreadableIds.add(toRead[at]!);
      continue;
    }
    if (read.kind === 'absent') {
      incomplete = true;
      unreadableIds.add(toRead[at]!);
      continue;
    }
    const record = read.documents.record;
    holdDocuments(registry, read.documents);
    if (record.handle !== undefined && record.state !== 'stopped') panes.set(record.id, record.handle);
    for (const file of read.documents.unreadable) {
      incomplete = true;
      log.warn('a ferret document could not be read', { file });
    }
  }
  // A row whose ferret has no record any more (removed from disk) is forgotten: the index never outlives its ferrets. A row
  // with a purge mark is the tombstone and is never forgotten: it is what answers 410 and what finishes a half-done purge.
  if (loaded.ok)
    for (const id of registry.lineage.ids())
      if (!seen.has(id) && !registry.lineage.isPurged(id)) registry.lineage.delete(id);
  return {
    incomplete,
    unreadableIds,
    panes,
    recordsRead: toRead.length,
    indexed: loaded.ok ? loaded.value : 0,
    lineageKnown: loaded.ok,
    seen,
  };
}
