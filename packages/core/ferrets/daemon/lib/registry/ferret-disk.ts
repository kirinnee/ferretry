import type { StatePort } from '@ferretry/kernel/contract';
import {
  type FerretDetails,
  FerretDetailsFile,
  FerretFiles,
  FerretLoopRunFiles,
  type FerretId,
  type FerretRecord,
  type FerretSummary,
  type FerretWaiting,
  FerretWaitFiles,
  type FerretWorking,
} from '../../../contract/index.ts';
import { type FerretRegistry, summaryOf } from './registry.ts';

/**
 * A ferret's three documents as they are on disk, read by id: its record (`ferret.json`), its start options and title
 * (`details.json`) and its declared wait (`waiting.json`). The ONE reader both the boot (every live ferret) and an
 * archived ferret's on-demand read (CORE-21) use, so they cannot disagree about what a ferret is.
 */
export interface FerretDocuments {
  readonly record: FerretRecord;
  readonly details?: FerretDetails;
  readonly waiting?: FerretWaiting;
  readonly working?: FerretWorking;
  readonly finishedAt?: string;
  /** A document that exists but could not be read: the roster is not whole, and the caller says so. */
  readonly unreadable: readonly string[];
}

export type FerretDiskRead =
  | { readonly kind: 'read'; readonly documents: FerretDocuments }
  /** No record file: the ferret is gone from disk (or never was). */
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly file: string };

/** Reads one ferret's documents by id. A missing record is `absent`; a record that cannot be read is `unreadable`. */
export async function readFerretDocuments(
  state: Pick<StatePort, 'read'> & Partial<Pick<StatePort, 'version'>>,
  id: string,
): Promise<FerretDiskRead> {
  const record = await state.read(FerretFiles, id);
  if (!record.ok) return { kind: 'unreadable', file: record.error.file };
  if (record.value === undefined) return { kind: 'absent' };
  const unreadable: string[] = [];
  const [details, wait, loop] = await Promise.all([
    state.read(FerretDetailsFile, id),
    state.read(FerretWaitFiles, id),
    state.read(FerretLoopRunFiles, id),
  ]);
  if (!details.ok) unreadable.push(details.error.file);
  if (!wait.ok) unreadable.push(wait.error.file);
  const loopUnreadable =
    !loop.ok || (loop.value === undefined && (await state.version?.(FerretLoopRunFiles, id)) !== undefined);
  return {
    kind: 'read',
    documents: {
      record: {
        ...record.value,
        ...(loopUnreadable
          ? { loopRunUnreadable: true as const }
          : loop.ok && loop.value?.state === 'active'
            ? { loopRun: { task: loop.value.task, generation: loop.value.generation, home: loop.value.home } }
            : {}),
      },
      ...(details.ok && details.value !== undefined ? { details: details.value } : {}),
      ...(wait.ok && wait.value?.waiting !== undefined ? { waiting: wait.value.waiting } : {}),
      ...(wait.ok && wait.value?.working !== undefined ? { working: wait.value.working } : {}),
      ...(wait.ok && wait.value?.finishedAt !== undefined ? { finishedAt: wait.value.finishedAt } : {}),
      unreadable,
    },
  };
}

/** Puts what was read into the registry, in the order the boot always used (record, details, wait, finished). */
export function holdDocuments(registry: FerretRegistry, documents: FerretDocuments): void {
  registry.put(documents.record);
  if (documents.details !== undefined) registry.putDetails(documents.record.id, documents.details);
  if (documents.waiting !== undefined) registry.putWaiting(documents.record.id, documents.waiting);
  if (documents.working !== undefined) registry.putWorking(documents.record.id, documents.working);
  if (documents.finishedAt !== undefined) registry.putFinished(documents.record.id, documents.finishedAt);
}

/**
 * An archived ferret's RECORD, read by id from its documents like {@link archivedSummaryReader} and never put into the
 * registry: what a read of its transcript needs (its harness, creation time and spend boundary). `undefined` for a ferret that is
 * not archived, was purged (also when the purge began while the documents were read) or cannot be read.
 */
export function archivedRecordReader(
  state: Pick<StatePort, 'read'>,
  registry: FerretRegistry,
): (ferret: FerretId) => Promise<FerretRecord | undefined> {
  return async ferret => {
    if (!registry.lineage.isArchived(ferret) || registry.lineage.isPurged(ferret)) return undefined;
    const read = await readFerretDocuments(state, ferret);
    if (read.kind !== 'read' || registry.lineage.isPurged(ferret)) return undefined;
    return read.documents.record;
  };
}

/**
 * Brings an archived ferret back into memory (a write revives it): reads it by id and holds it. Single flight per id, so
 * two writers racing for one ferret read it once. Answers whether the ferret is held afterwards.
 */
export function ferretReviver(
  state: Pick<StatePort, 'read'>,
  registry: FerretRegistry,
  /** Runs once, after a ferret that was not held (an archived one: the storage let it go first) is held again (the flight is single, so a race announces it once). */
  revived?: (ferret: FerretId, state: FerretRecord['state']) => Promise<void>,
): (ferret: FerretId) => Promise<boolean> {
  const flights = new Map<FerretId, Promise<boolean>>();
  return async ferret => {
    if (registry.get(ferret) !== undefined) return true;
    if (!registry.lineage.has(ferret) || registry.lineage.isPurged(ferret)) return false;
    const running = flights.get(ferret);
    if (running !== undefined) return await running;
    const flight = (async () => {
      const read = await readFerretDocuments(state, ferret);
      if (read.kind !== 'read') return false;
      // A purge may have tombstoned it while the documents were being read: nothing purged is ever held again.
      if (registry.lineage.isPurged(ferret)) return false;
      if (registry.get(ferret) === undefined) {
        holdDocuments(registry, read.documents);
        await revived?.(ferret, read.documents.record.state);
      }
      return true;
    })().finally(() => flights.delete(ferret));
    flights.set(ferret, flight);
    return await flight;
  };
}

/**
 * An ARCHIVED ferret's summary, read by id from its own documents (a read never brings it back). `undefined` for a ferret
 * that is not archived (the registry answers for those) or whose record is gone or unreadable.
 */
export function archivedSummaryReader(
  state: Pick<StatePort, 'read'>,
  registry: FerretRegistry,
): (ferret: FerretId) => Promise<FerretSummary | undefined> {
  return async ferret => {
    if (!registry.lineage.isArchived(ferret) || registry.lineage.isPurged(ferret)) return undefined;
    const read = await readFerretDocuments(state, ferret);
    if (read.kind !== 'read') return undefined;
    // The purge may have begun while the documents were read: a half-deleted ferret is not offered.
    if (registry.lineage.isPurged(ferret)) return undefined;
    const { record, details, waiting, finishedAt, working } = read.documents;
    return summaryOf(record, details, waiting, finishedAt, working);
  };
}
