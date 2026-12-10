import type { FerretId } from '../../../../contract/index.ts';
import type { LineageIndex, LineageRow } from '../../../lib/registry/lineage-index.ts';
import type { LineageCursor, LineageStore } from '../../../lib/registry/lineage-store.ts';
import {
  type ArchiveFacts,
  type ArchivePage,
  type ArchiveSession,
  childrenStaying,
  selfKeepReason,
  type SessionArchivePorts,
} from '../../../lib/session/archive/index.ts';
import { jsonObject } from '@ferretry/std';
import { parseSessionId, type SessionId } from '../../../lib/session-id.ts';
import type { ArchiveVerdict, DaemonStorage } from '../../storage/session-storage.ts';

type ArchiveStorage = Pick<DaemonStorage, 'readConfig' | 'archiveSessions' | 'retainSession'>;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The most live descendants one page pulls in with its due ferrets: the rule needs them, and a runaway tree must not. */
const DESCENDANT_CAP = 2_000;

/** A lineage row as the rule reads it: an ended ferret's `state` is `stopped`, and it ended when the row says. */
function archiveSessionOf(row: LineageRow): ArchiveSession {
  return {
    id: row.id,
    mode: row.mode,
    status: row.state === 'stopped' ? 'stopped' : row.state,
    finishedAt: row.endedAtMs === undefined ? undefined : new Date(row.endedAtMs).toISOString(),
    parent: row.parent,
  };
}

/**
 * The session half of the archive, over the LINEAGE INDEX (CORE-21).
 *
 * WHICH FERRETS: the index says, not a walk of their documents. A page is one indexed query for the due ones (autonomous,
 * stopped, not archived, ended by the cutoff, oldest end first) plus their live descendants from memory, so the rule
 * can keep a lead whose helper is still running. Nothing else about the fleet is read.
 *
 * READ AT THE COMMIT: only what the storage's registry entry needs (the name and the configuration's times) is read from
 * the ferret's own `config.json`, and only for a ferret that is really going.
 *
 * AFTER THE COMMIT: `archived(ids)` tells Ferrets which ferrets left the live set so it can drop their records from memory
 * and say so (`FerretChanged` `archived`). A ferret a keep brought back in the meantime is restored first and never reported.
 */
export class StorageArchiveSessions implements Pick<SessionArchivePorts, 'sessions' | 'archive'> {
  constructor(
    private readonly storage: ArchiveStorage,
    private readonly lineage: { readonly index: LineageIndex; readonly store: Pick<LineageStore, 'due'> },
    private readonly clock: { nowMs(): number },
    private readonly afterMs: number,
    /** The keep signals asked again at the commit boundary: a pin, a card or an agenda item may have appeared since. */
    private readonly keepsNow: (ids: readonly string[], signal?: AbortSignal) => Promise<ReadonlyMap<string, string>>,
    /** Ferrets that left the live set: their records leave memory and the change is announced. */
    private readonly archived: (ids: readonly string[]) => Promise<readonly string[]>,
  ) {}

  async sessions(after: LineageCursor | undefined, limit: number): Promise<ArchivePage> {
    // One more than the page: it says whether the order goes on.
    const due = await this.lineage.store.due(this.clock.nowMs() - this.afterMs, limit + 1, after);
    // An index that cannot be read archives nothing (kept), and the cursor starts again at the next pass.
    if (!due.ok) return { roster: [], next: undefined };
    const rows = due.value.slice(0, limit);
    const last = rows.at(-1);
    const next =
      due.value.length > limit && last?.endedAtMs !== undefined
        ? { endedAtMs: last.endedAtMs, id: last.id as string }
        : undefined;
    const roster = new Map<string, ArchiveSession>();
    const add = (row: LineageRow | undefined): void => {
      if (row !== undefined && !row.archived) roster.set(row.id, archiveSessionOf(row));
    };
    // Each due ferret's live descendants: the lead leaves only after them, and a live one keeps it.
    for (const row of rows) {
      add(row);
      const queue = [...this.lineage.index.liveChildren(row.id)];
      for (let at = 0; at < queue.length && roster.size < DESCENDANT_CAP; at += 1) {
        const child = queue[at];
        if (child === undefined || roster.has(child)) continue;
        add(this.lineage.index.get(child));
        queue.push(...this.lineage.index.liveChildren(child));
      }
    }
    return { roster: [...roster.values()], next };
  }

  /** The name a ferret answers to and the configuration's times: what the storage's registry entry keeps. */
  private async verdictOf(id: SessionId): Promise<ArchiveVerdict> {
    const settings = jsonObject(await this.storage.readConfig(id, 'proved').catch(() => undefined));
    const name = text(settings?.teammate);
    const createdAt = text(settings?.createdAt);
    const updatedAt = text(settings?.updatedAt);
    return {
      ...(name === undefined ? {} : { name }),
      ...(createdAt === undefined || updatedAt === undefined ? {} : { configTimes: { createdAt, updatedAt } }),
    };
  }

  /**
   * Archives `ids`, every one of them checked again at the commit boundary, from the index as it is NOW.
   *
   * With the lineage gates and sessions' lanes held, each ferret must still qualify on its own (a ferret that started
   * again, or was pinned meanwhile, stays), and its lead may leave only when every live helper of it has left before it
   * (`ids` come helpers first) or already left earlier.
   */
  async archive(ids: readonly string[], _roster: readonly ArchiveSession[], signal?: AbortSignal): Promise<number> {
    const nowMs = this.clock.nowMs();
    const facts: ArchiveFacts = { nowMs, afterMs: this.afterMs, kept: new Map<string, string>(), limit: ids.length };
    const leaving = new Set<string>();
    let boundary: Promise<ReadonlyMap<string, string>> | undefined;
    const settle = (): Promise<ReadonlyMap<string, string>> => (boundary ??= this.keepsNow(ids, signal));
    const left = await this.storage.archiveSessions(ids.map(parseSessionId), async id => {
      const kept = await settle();
      const row = this.lineage.index.get(id as unknown as FerretId);
      if (row === undefined || row.archived) return undefined;
      if (selfKeepReason(archiveSessionOf(row), { ...facts, kept }) !== undefined) return undefined;
      const live = this.lineage.index.liveChildren(row.id).map(child => archiveSessionOf(this.rowOf(child)));
      if (childrenStaying(id, live, leaving).length > 0) return undefined;
      leaving.add(id);
      return await this.verdictOf(id);
    });
    // Nobody left, so there is nothing to reconcile (and a hung Board or Agenda is not asked a second time for no one).
    if (left.length === 0) return 0;
    // Reconcile a signal published during the registry IO, including an outside file edit without a publication hook.
    // No session lane is held here: agenda and card writers can finish before these reads and revivals.
    const late = await this.keepsNow(left, signal);
    const restored = new Set(late.keys());
    for (const id of [...restored]) {
      const lead = this.lineage.index.leadOf(id as never);
      if (lead !== undefined) restored.add(lead);
    }
    for (const id of left) if (restored.has(id)) await this.storage.retainSession(id);
    const gone = left.filter(id => !restored.has(id));
    return gone.length === 0 ? 0 : (await this.archived(gone)).length;
  }

  private rowOf(id: string): LineageRow {
    return this.lineage.index.get(id as never) as LineageRow;
  }
}
