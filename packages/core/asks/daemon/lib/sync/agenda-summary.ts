import type { ApiRequest, SyncRecord, SyncSource, SyncVersion } from '@ferretry/kernel/contract';
import { deviceAudience, VersionedObjects } from '@ferretry/kernel/contract';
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

export interface AgendaSummaryDeps {
  /** The open asks, grouped. Throws when the store cannot answer. */
  readonly count: () => Promise<readonly AgendaCountRow[]>;
  /** The epoch every version carries; a new one each time the daemon starts, because the history is not kept. */
  readonly epoch: number;
  /** Runs a function soon, once the changes of this moment have all been told (a timer). */
  readonly defer: (run: () => void) => void;
  readonly warn: (message: string) => void;
  /** Runs a function after a wait (a timer): a first count that failed is tried again by itself, with a growing wait. */
  readonly after: (run: () => void, ms: number) => void;
}

const RETRY_FIRST_MS = 1_000;
const RETRY_CAP_MS = 15_000;

/**
 * The agenda summary as a Device Sync object (`agenda:summary`). The store answers counts asynchronously and Sync reads
 * synchronously, so the document is kept: loaded once ({@link load}), then reloaded after every change the store announces,
 * a burst of them as one reload. Until the first load the kernel waits on {@link ready} and says nothing of the object (a
 * device keeps it loading; it is never told the object is gone); a first count that fails is tried again by itself and said
 * once; a reload that fails leaves the last good document and says so.
 */
export class AgendaSummarySource implements SyncSource {
  readonly kind = 'agenda';
  readonly #objects: VersionedObjects;
  #document: JsonValue | undefined;
  #queued = false;
  #running = false;
  #again = false;
  #retryAfter = RETRY_FIRST_MS;
  #warnedFirst = false;
  #firstIn: () => void = () => undefined;
  readonly #first = new Promise<void>(resolve => {
    this.#firstIn = resolve;
  });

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
          this.#firstIn();
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          if (this.#document === undefined) this.#retryFirst(why);
          else this.deps.warn(`the agenda summary could not be read: ${why}`);
        }
      } while (this.#again);
    } finally {
      this.#running = false;
    }
  }

  /** Resolves once the first count is in; never rejects. */
  ready(): Promise<void> {
    return this.#first;
  }

  #retryFirst(why: string): void {
    if (!this.#warnedFirst) {
      this.#warnedFirst = true;
      this.deps.warn(`the agenda summary could not be read yet: ${why}`);
    }
    const wait = this.#retryAfter;
    this.#retryAfter = Math.min(this.#retryAfter * 2, RETRY_CAP_MS);
    this.deps.after(() => void this.load(), wait);
  }

  allows(id: string, request: ApiRequest): boolean {
    return deviceAudience(request) && id === AGENDA_OBJECT && this.#document !== undefined;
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
