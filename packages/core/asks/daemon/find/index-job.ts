import { type IndexMask, indexBatchOf, maskForIndex, readSliced, savedVersionOf } from '@ferretry/std';
import { type AsksStorePort, AskUnavailableError } from '../lib/store/ports.ts';
import {
  ASK_DIRTY_PAGE,
  ASK_INDEX_VERSION,
  ASK_RESEED_PAGE,
  ASK_TEXTS,
  type AskMasked,
  type AskRaw,
  askIndexStatements,
  askRawRows,
  askReseedChunk,
  askVersionStatement,
} from '../lib/store/search-schema.ts';

/** How long after a job failed it starts again by itself (a failing job is not restarted by every write or search). */
const RETRY_JOB_MS = 30_000;

/** What the job needs of its host. */
export interface AskIndexJobDeps {
  readonly store: Pick<AsksStorePort, 'rows' | 'writeIndex'>;
  /** The vault's redaction over its SAVED secrets, with their durable version: the whole text of every field is masked with it before it is written. */
  readonly mask: IndexMask;
  readonly clock: {
    nowMs(): number;
    /** The kernel clock's timer: the one retry after a failed job, and the turn between batches when no `yieldToLoop` is lent. */
    after(delayMs: number, fn: () => void): () => void;
    /** One turn of the event loop between index batches (the kernel clock's `sleep(0)`); without it the job waits on a 0 ms `after`. */
    yieldToLoop?(): Promise<void>;
  };
  readonly warn?: (message: string) => void;
}

/**
 * The agenda's index job (docs/work-search.md § Indexed search): keeps `asks_fts` holding the MASKED text of every ask and tab.
 *
 * A trigger only MARKS an ask as changed (`asks_fts_dirty`); this job takes the marked asks (stale ones first) that fit ONE batch
 * (`indexBatchOf`, bounded by the text they index), reads them UNMASKED, has the vault mask the WHOLE text of every field inside one
 * read-scoped redaction, and writes the masked text in ONE short transaction, then gives the worker back. When the vault's set of
 * saved secrets are not the version the index was made under, nothing is written: every ask is marked stale instead and the batches start over.
 * No search runs it or waits for it; a read queued behind it waits for one bounded batch, never for the agenda.
 */
export class AskIndexJob {
  /** The job in flight: one at a time, however many searches find the index behind. */
  #job: Promise<void> | undefined;
  /** The cancel of the timer a failed job waits on for its one retry (the back-off); while it is set a kick only leaves a note. */
  #retry: (() => void) | undefined;
  /** A kick that arrived while a job ran or backed off: the job that ends (or the retry) starts again, so no write is left unindexed. */
  #pending = false;
  #closed = false;

  constructor(private readonly deps: AskIndexJobDeps) {}

  /** True while a job runs or a failed one waits for its retry: what a search finds in the index may not be the whole of it yet. */
  get behind(): boolean {
    return this.#job !== undefined || this.#retry !== undefined;
  }

  /**
   * Starts the job (never waited for). A kick that arrives while a job runs or during the back-off is NOT dropped: it is remembered, and
   * the job that ends starts again (a failed one is retried once, `RETRY_JOB_MS` later, by a timer of its own). A job never rejects: a
   * failure is said and retried by that timer.
   */
  kick(): void {
    if (this.#closed) return;
    if (this.behind) {
      this.#pending = true;
      return;
    }
    this.#start();
  }

  #start(): void {
    this.#pending = false;
    this.#job = this.#run()
      .then(
        () => true,
        (error: unknown) => {
          this.deps.warn?.(
            `the agenda search index could not be kept current: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        },
      )
      .then(ok => {
        this.#job = undefined;
        if (this.#closed) return;
        if (!ok)
          this.#retry = this.deps.clock.after(RETRY_JOB_MS, () => {
            this.#retry = undefined;
            this.#start();
          });
        else if (this.#pending) this.#start();
      });
  }

  /** Waits for the job in flight, if one is (and for the one it started again). For an orderly shutdown and for tests. */
  async settled(): Promise<void> {
    while (this.#job !== undefined) await this.#job;
  }

  /** Cancels the retry timer and starts nothing more; the job in flight is waited for. For an orderly shutdown. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#retry?.();
    this.#retry = undefined;
    await this.settled();
  }

  async #run(): Promise<void> {
    for (;;) {
      const stored = (
        await this.deps.store.rows<{ value: string }>({
          sql: 'SELECT value FROM asks_fts_state WHERE name = ? LIMIT 1',
          params: [ASK_INDEX_VERSION],
        })
      )[0]?.value;
      // The version is read BEFORE the masks open: a secret saved in between only makes the next pass see a newer version and start over.
      const version = await savedVersionOf(this.deps.mask);
      if (version !== stored) {
        await this.#reseed(version);
        continue;
      }
      const page = await this.deps.store.rows<{ id: number; ver: number; weight: number }>({
        sql: ASK_DIRTY_PAGE,
        params: [],
      });
      const taken = indexBatchOf(page);
      const raw = taken.length === 0 ? new Map<number, AskRaw>() : await this.#raw(taken.map(row => row.id));
      if (taken.length === 0) return;
      const masked = new Map<number, AskMasked>();
      await this.deps.mask.read(async scope => {
        for (const row of raw.values())
          masked.set(row.id, {
            title: await maskForIndex(scope, row.title),
            body: await maskForIndex(scope, row.body),
            tabs: await maskForIndex(scope, row.tabs),
          });
      });
      await this.deps.store.writeIndex(
        taken.flatMap(({ id, ver }) => askIndexStatements(id, ver, raw.get(id), masked.get(id))),
      );
      await this.#turn();
    }
  }

  /**
   * Marks every ask stale for the values now known, one batch of ids per write (a short transaction, then the worker is given back), and
   * records the version LAST: a search says `building` for as long as it is the old one, and a crash starts the reseed again.
   */
  async #reseed(version: string): Promise<void> {
    let after = 0;
    for (;;) {
      const page = await this.deps.store.rows<{ id: number }>({ sql: ASK_RESEED_PAGE, params: [after] });
      const first = page[0];
      const last = page[page.length - 1];
      if (first === undefined || last === undefined) break;
      await this.deps.store.writeIndex([askReseedChunk(first.id, last.id)]);
      after = last.id;
      await this.#turn();
    }
    await this.deps.store.writeIndex([askVersionStatement(version)]);
  }

  /** Gives the worker and the event loop back between batches: the lent `yieldToLoop` when there is one, else a 0 ms timer. */
  async #turn(): Promise<void> {
    const { clock } = this.deps;
    if (clock.yieldToLoop !== undefined) return await clock.yieldToLoop();
    await new Promise<void>(resolve => this.deps.clock.after(0, resolve));
  }

  /**
   * The unmasked rows of these asks, read in halves while one read comes back too large for the worker's page. An ask that does not fit a
   * page ALONE (the contract allows a tab set of 200,000 characters: more than 256 KiB in a script of three-byte characters) is read in
   * slices and put together here, so its whole text is masked as a whole and indexed: it is never skipped and never cut.
   */
  async #raw(ids: readonly number[]): Promise<ReadonlyMap<number, AskRaw>> {
    const rows = new Map<number, AskRaw>();
    const take = async (chunk: readonly number[]): Promise<void> => {
      try {
        for (const row of await this.deps.store.rows<AskRaw>({ sql: askRawRows(chunk.length, true), params: chunk }))
          rows.set(row.id, row);
      } catch (error) {
        if (!(error instanceof AskUnavailableError) || error.failure.kind !== 'too-large') throw error;
        if (chunk.length > 1) {
          const half = Math.ceil(chunk.length / 2);
          await take(chunk.slice(0, half));
          await take(chunk.slice(half));
          return;
        }
        const id = chunk[0] ?? 0;
        const meta = (await this.deps.store.rows<AskRaw>({ sql: askRawRows(1, false), params: [id] }))[0];
        if (meta === undefined) return;
        const read = async (sql: string, params: readonly unknown[]) =>
          await this.deps.store.rows<{ part: string | null }>({ sql, params });
        const from = 'FROM asks a WHERE a.id = ?';
        rows.set(id, {
          ...meta,
          title: await readSliced(read, ASK_TEXTS.title, from, [id]),
          body: await readSliced(read, ASK_TEXTS.body, from, [id]),
          tabs: await readSliced(read, ASK_TEXTS.tabs, from, [id]),
        });
      }
    };
    await take(ids);
    return rows;
  }
}
