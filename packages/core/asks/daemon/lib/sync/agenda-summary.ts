import type { ApiRequest, SyncRecord, SyncSource, SyncVersion } from '@ferretry/kernel/contract';
import { VersionedObjects } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';

/** The one object this source serves: the machine agenda's summary, for the owner's devices. */
export const AGENDA_OBJECT = 'agenda:summary';

/** One group of open asks: how many wait, on whom, of which kind, and when the newest was raised. */
export interface AgendaCountRow {
  readonly kind: string;
  readonly waiting: 'owner' | 'ferret' | 'snoozed';
  readonly n: number;
  readonly newest: string;
}

/**
 * The summary document: how many open asks wait on the owner now, how many rest on their ferret, how many are snoozed, the
 * owner's by kind, and when the newest of the owner's was raised. Counts only: no title, no word of any ask.
 */
export function summaryDocument(rows: readonly AgendaCountRow[]): JsonValue {
  const kinds: Record<string, number> = {};
  const total = { owner: 0, ferret: 0, snoozed: 0 };
  let newest: string | undefined;
  for (const row of rows) {
    total[row.waiting] += row.n;
    if (row.waiting !== 'owner') continue;
    kinds[row.kind] = (kinds[row.kind] ?? 0) + row.n;
    if (newest === undefined || row.newest > newest) newest = row.newest;
  }
  return { ...total, kinds, ...(newest === undefined ? {} : { newest }) };
}

/**
 * Who may follow the agenda summary: the owner's paired device. Not a ferret (whose token arrives like the host's CLI, with no
 * session principal, and who reads only its own board), not a catalog member or a link, and not a door or delegated arrival.
 */
export const ownerAudience = (request: ApiRequest): boolean => request.principal?.kind === 'device';

export interface AgendaSummaryDeps {
  /** The open asks, grouped. Throws when the store cannot answer. */
  readonly count: () => Promise<readonly AgendaCountRow[]>;
  /** The epoch every version carries; a new one each time the daemon starts, because the history is not kept. */
  readonly epoch: number;
  /** Runs a function soon, once the changes of this moment have all been told (a timer). */
  readonly defer: (run: () => void) => void;
  readonly warn: (message: string) => void;
}

/**
 * The agenda summary as a Device Sync object (`agenda:summary`). The store answers counts asynchronously and Sync reads
 * synchronously, so the document is kept: loaded once ({@link load}), then reloaded after every change the store announces,
 * a burst of them as one reload. Until the first load the object does not exist (a device is told so and asks again); a
 * reload that fails leaves the last good document and says so.
 */
export class AgendaSummarySource implements SyncSource {
  readonly kind = 'agenda';
  readonly #objects: VersionedObjects;
  #document: JsonValue | undefined;
  #queued = false;
  #running = false;
  #again = false;

  constructor(private readonly deps: AgendaSummaryDeps) {
    this.#objects = new VersionedObjects(id => (id === AGENDA_OBJECT ? this.#document : undefined), {
      epoch: deps.epoch,
    });
  }

  /** Something about the asks changed. */
  changed(): void {
    if (this.#queued) return;
    this.#queued = true;
    this.deps.defer(() => {
      this.#queued = false;
      void this.load();
    });
  }

  /** Reads the counts now (the first load, and every reload). One read at a time; a change during it asks for one more. */
  async load(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    try {
      do {
        this.#again = false;
        try {
          this.#document = summaryDocument(await this.deps.count());
          this.#objects.refresh(AGENDA_OBJECT);
        } catch (error) {
          this.deps.warn(
            `the agenda summary could not be read: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } while (this.#again);
    } finally {
      this.#running = false;
    }
  }

  allows(id: string, request: ApiRequest): boolean {
    return ownerAudience(request) && id === AGENDA_OBJECT && this.#document !== undefined;
  }

  head(id: string): SyncVersion | undefined {
    return this.#objects.head(id);
  }

  since(id: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined {
    return this.#objects.since(id, from, limit);
  }

  snapshot(id: string, maxBytes: number) {
    return this.#objects.snapshot(id, maxBytes);
  }

  follow(id: string, listener: (record: SyncRecord) => void): () => void {
    return this.#objects.follow(id, listener);
  }
}
