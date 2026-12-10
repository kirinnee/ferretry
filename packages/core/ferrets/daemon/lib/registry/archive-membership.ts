import type { FerretId } from '../../../contract/index.ts';
import { type SessionId, tryParseSessionId } from '../session-id.ts';
import type { ArchiveInfo, LineageIndex } from './lineage-index.ts';

/**
 * WHO IS ARCHIVED, as the session store asks it (CORE-20b). There is ONE record of that: the lineage index (the archived flag
 * and what it kept, `archive_info`, in the same database row-set as the ferret's lineage row). The session store holds no
 * archive document of its own, so there are no two halves to disagree and no boot step that reconciles them.
 *
 * Reads are memory: the index is loaded once at boot (`loadRoster`) and every change goes through it. A change is DURABLE
 * (`flush` answered "committed") before it is reported done, in the order the old registry kept: the "archived" row is
 * committed first, the index rows and the record go after, so a crash in between leaves the ferret live and never gone.
 */
interface ArchivedEntry {
  readonly id: SessionId;
  /** When it left the live set. */
  readonly archivedAt: string;
  /** The agent name it answered to (`config.teammate`), so a name still addresses it. */
  readonly name?: string;
  /** What the callsign's hold on `name` is measured from: the configuration's `createdAt` and `updatedAt`. */
  readonly configTimes?: { readonly createdAt: string; readonly updatedAt: string };
  readonly lastSequence: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What the archive of one session records at the moment it leaves. */
export interface ArchiveRecord {
  readonly archivedAt: string;
  readonly name?: string;
  readonly configTimes?: { readonly createdAt: string; readonly updatedAt: string };
  readonly lastSequence: number;
  readonly updatedAt?: string;
}

export interface ArchiveMembership {
  /** Whether the session left the live set. A purged one stays "archived": its tombstone is in the same row. */
  isArchived(id: SessionId): boolean;
  /** How many are archived and not purged. */
  count(): number;
  /** The archived, not purged sessions, oldest archived first. */
  list(): readonly ArchivedEntry[];
  /** One archived, not purged session. */
  get(id: SessionId): ArchivedEntry | undefined;
  /** The archived sessions whose id or agent name is `reference`: the ones a name or an id still addresses. */
  addressed(reference: string): readonly { readonly id: SessionId; readonly name: string }[];
  /**
   * Marks these sessions archived with what they keep, then waits until the lineage database has COMMITTED it. Answers the
   * sessions that left: an id the index does not know, or one purged, is not archived; a commit that failed un-marks
   * everything and answers none.
   */
  archive(records: ReadonlyMap<SessionId, ArchiveRecord>): Promise<readonly SessionId[]>;
  /** Marks these sessions live again (a purged one stays tombstoned); durable like {@link archive}, never throws. */
  release(ids: readonly SessionId[]): Promise<void>;
}

const iso = (ms: number): string => new Date(ms).toISOString();

const entryOf = (
  id: SessionId,
  createdAtMs: number,
  info: ArchiveInfo,
  endedAtMs: number | undefined,
): ArchivedEntry => ({
  id,
  archivedAt: iso(info.archivedAtMs),
  ...(info.name === undefined ? {} : { name: info.name }),
  ...(info.configTimes === undefined ? {} : { configTimes: info.configTimes }),
  lastSequence: info.lastSequence,
  createdAt: iso(createdAtMs),
  updatedAt: info.updatedAt ?? iso(endedAtMs ?? info.archivedAtMs),
});

/** The membership over the lineage index and the commit of its durable mirror. */
export function lineageArchive(index: LineageIndex, flush: () => Promise<boolean>): ArchiveMembership {
  const list = (): readonly ArchivedEntry[] =>
    index.archivedRows().flatMap(row => {
      const id = tryParseSessionId(row.id);
      return id === undefined ? [] : [entryOf(id, row.createdAtMs, row.archive, row.endedAtMs)];
    });
  return {
    isArchived: id => index.isArchived(id as unknown as FerretId),
    count: () => index.archivedCount(),
    list,
    get: id => {
      const row = index.get(id as unknown as FerretId);
      return row?.archive === undefined || row.purge !== undefined
        ? undefined
        : entryOf(id, row.createdAtMs, row.archive, row.endedAtMs);
    },
    addressed: reference => {
      const wanted = reference.trim().toLowerCase();
      const out: { id: SessionId; name: string }[] = [];
      const exact = tryParseSessionId(reference);
      const found = exact === undefined ? undefined : index.get(exact as unknown as FerretId);
      if (exact !== undefined && found?.archive !== undefined && found.purge === undefined)
        out.push({ id: exact, name: found.archive.name ?? exact });
      if (wanted === '') return out;
      for (const row of index.archivedRows()) {
        const id = tryParseSessionId(row.id);
        if (id !== undefined && id !== exact && row.archive.name?.toLowerCase() === wanted)
          out.push({ id, name: row.archive.name });
      }
      return out;
    },
    archive: async records => {
      const marked: SessionId[] = [];
      for (const [id, record] of records) {
        const info: ArchiveInfo = {
          archivedAtMs: Date.parse(record.archivedAt),
          ...(record.name === undefined ? {} : { name: record.name }),
          ...(record.configTimes === undefined ? {} : { configTimes: record.configTimes }),
          lastSequence: record.lastSequence,
          ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
        };
        if (index.setArchived(id as unknown as FerretId, true, info)) marked.push(id);
      }
      if (marked.length === 0) return [];
      if (await flush()) return marked;
      for (const id of marked) index.setArchived(id as unknown as FerretId, false);
      return [];
    },
    release: async ids => {
      let changed = false;
      for (const id of ids) {
        const ferret = id as unknown as FerretId;
        if (index.isArchived(ferret) && index.setArchived(ferret, false)) changed = true;
      }
      // A flush that does not commit is retried by the mirror itself and the revival is announced after it commits.
      if (changed) await flush();
    },
  };
}
