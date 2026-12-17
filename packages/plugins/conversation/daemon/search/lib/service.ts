/**
 * WORK SEARCH: keeps the {@link WorkIndex} as current as the work it projects, and answers the search and related-check
 * routes from it (docs/work-search.md § Freshness).
 *
 * THE SOURCES ARE THE TRUTH; the index is a copy that must never be stale where a reader could tell:
 *
 * - **Cheap sources** (the board's cards, held in memory, a changed card being a new object) are read on every search
 *   and only the pieces whose object changed are re-indexed: a pointer comparison per piece, no I/O.
 * - **Other sources** (the asks) are re-read when they say they changed ({@link changed}, wired to `asks.changed`), and
 *   every {@link WORK_SEARCH_SWEEP_MS} a search also starts a background sweep of every source, so an edit made outside
 *   this daemon is found within the sweep interval, never later.
 * - **Secrets.** Every text passes the redactor's scrub before it is indexed. When the set of known values changes (its
 *   epoch), the next search rebuilds the whole index before it answers. The kernel's redaction carries no epoch yet, so
 *   every answer is ALSO re-judged on its matched work scrubbed again inside one redaction read: a value registered as a
 *   secret after it was written on a card stops being findable at once — no hit, count, score or order tells whether
 *   it appears — and a redaction that cannot open refuses EVERY answer alike, matched or not: refusing only the queries
 *   that matched would itself say the guessed value is in the work.
 *
 * The first search waits for the first full build; {@link warm} starts it at boot so it rarely has to.
 */
import {
  MAX_WORK_RELATED_HITS,
  type WorkRelatedRequest,
  type WorkRelatedResponse,
  type WorkSearchQuery,
  type WorkSearchResponse,
  type WorkSource,
  type WorkSourceAnswer,
  WORK_SEARCH_CLOSED_WINDOW_DAYS,
} from '../../../contract/index.ts';
import { type RawWork, type ScrubText, type WorkDocument, scrubbedWorkDocument } from './documents.ts';
import { type UnaskedRarity, WorkIndex } from './work-index.ts';

/** The most candidates one indexed source is asked for in one search, whatever the page. */
const MAX_CANDIDATES = 300;
const NO_ANSWER: WorkSourceAnswer = { works: [], total: 0, more: true };

/** How stale a sweep of every source may grow before a search starts the next. */
export const WORK_SEARCH_SWEEP_MS = 5_000;

/**
 * How many pieces of work are indexed between yields to the event loop. Closed work of every age is indexed (the 30-day
 * window is applied when searching), so a first build over a large fleet is split up rather than run as one synchronous
 * pass that would stall the daemon.
 */
const WORK_SEARCH_INDEX_CHUNK = 100;

/** Gives the event loop back for a turn; the daemon runs on Bun, whose `sleep(0)` is a macrotask. */
const yieldToLoop = async (): Promise<void> => await Bun.sleep(0);

/** `items` in runs of at most `size`. */
const chunksOf = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
};

export type { WorkSource };

/** The secret redactor, as indexing needs it: a scrub for one batch, and a name for the current values. */
export interface WorkRedaction {
  batch<T>(work: (scrub: ScrubText) => Promise<T>): Promise<T>;
  /** Changes whenever the set of known secret values may have. */
  epoch(): Promise<string>;
  /**
   * Whether {@link epoch} moves EVERY time the set of known values changes. Only then is the index (rebuilt on each
   * move) built from text scrubbed with the values known now, and only then may a related check weigh a word it did not
   * re-scrub by the index's count of it ({@link UnaskedRarity}). False while the kernel's `Redaction` offers no
   * generation; a generation that moves turns real rarity back on and nothing else changes.
   */
  readonly epochTracksValues: boolean;
}

export interface WorkSearchDependencies {
  /** Every source of work; a function is asked again on each use (the sources other plugins contribute). */
  readonly sources: readonly WorkSource[] | (() => readonly WorkSource[]);
  readonly redaction: WorkRedaction;
  readonly now: () => number;
  readonly warn: (message: string) => void;
}

export class WorkSearchService {
  private readonly index = new WorkIndex();
  /** Each source's pieces as last indexed, by key. */
  private readonly seen = new Map<string, Map<string, RawWork>>();
  private readonly dirty = new Set<string>();
  private epoch: string | undefined;
  private built: Promise<void> | undefined;
  private sweeping: Promise<void> | undefined;
  private lastSweepMs = Number.NEGATIVE_INFINITY;
  /** Every index update runs in turn, so a search never interleaves with a sweep's writes. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: WorkSearchDependencies) {}

  /** The sources as they stand now. */
  private sources(): readonly WorkSource[] {
    const { sources } = this.ports;
    return typeof sources === 'function' ? sources() : sources;
  }

  /** Builds the index now, in the background, so the first search does not pay for it. */
  warm(): void {
    void this.ready().catch((error: unknown) =>
      this.ports.warn(`work search could not build its index: ${message(error)}`),
    );
  }

  /**
   * A search asks every INDEXED source (one with `search`) for its candidates, in parallel, each in a bounded read of its own
   * index: a search never lists the work it searches. Sources without one are read through the in-memory index as before.
   * Every candidate is then masked now and judged again on the masked text, and ranked, whichever way it was found.
   */
  // read-scoped: none — the scope is opened inside: every hit is re-judged in one redaction read, on text scrubbed now
  async search(query: WorkSearchQuery): Promise<WorkSearchResponse> {
    const nowMs = this.ports.now();
    const reachable = this.sources().filter(
      source => source.holds === undefined || query.kind === undefined || source.holds === query.kind,
    );
    const asked = reachable.filter(source => source.search !== undefined);
    const listed = this.sources().filter(source => source.search === undefined);
    const answers = await Promise.all(asked.map(async source => await this.candidates(source, query, nowMs)));
    let keys: readonly string[] = [];
    if (listed.length > 0) {
      await this.current();
      await this.adoptNamed(query.q);
      const held = new Set(listed.flatMap(source => [...(this.seen.get(source.id)?.keys() ?? [])]));
      keys = this.index.matchingKeys(query).filter(key => held.has(key));
    }
    // The read opens for every query, matched or not, so a redaction that fails refuses them all the same way.
    const { hits, total, olderHidden } = await this.ports.redaction.batch(async scrub => {
      const now = new WorkIndex();
      for (const document of (await this.rescrubbed(keys, scrub)).values()) now.put(document);
      for (const { works } of answers) for (const work of works) now.put(await scrubbedWorkDocument(work, scrub));
      return now.search(query, nowMs);
    });
    const counted = answers.reduce((sum, answer) => sum + answer.total, 0);
    const more = answers.some(answer => answer.more) || total > query.offset + query.limit;
    return {
      hits: [...hits],
      total: answers.length === 0 ? total : Math.max(total, counted),
      indexed: this.index.size,
      ...(query.all === undefined ? {} : { olderHidden }),
      ...(more ? { more } : {}),
    };
  }

  /** One indexed source's candidates for a search; a source that fails is said once and counts as "there is more". */
  private async candidates(source: WorkSource, query: WorkSearchQuery, nowMs: number): Promise<WorkSourceAnswer> {
    try {
      return await (source.search?.({
        q: query.q,
        open: query.open,
        ...(query.all === true
          ? {}
          : { closedSince: new Date(nowMs - WORK_SEARCH_CLOSED_WINDOW_DAYS * 86_400_000).toISOString() }),
        ...(query.project === undefined ? {} : { project: query.project }),
        ...(query.topic === undefined ? {} : { topic: query.topic }),
        limit: Math.min(query.offset + query.limit + 1, MAX_CANDIDATES),
      }) ?? Promise.resolve(NO_ANSWER));
    } catch (error) {
      this.ports.warn(`work search could not search ${source.id}: ${message(error)}`);
      return NO_ANSWER;
    }
  }

  async related(request: WorkRelatedRequest): Promise<WorkRelatedResponse> {
    await this.current();
    const nowMs = this.ports.now();
    const ask = request.ask ?? '';
    // Every candidate, not only the ones that matched as indexed: they are also what says how rare each asked word is
    // now. And the read opens even when there is none, so a failing redaction refuses every check alike.
    const keys = this.index.relatedCandidates(request.title, ask);
    const matches = await this.ports.redaction.batch(async scrub =>
      this.index.relatedAmong(
        request.title,
        ask,
        nowMs,
        MAX_WORK_RELATED_HITS,
        await this.rescrubbed(keys, scrub),
        this.unaskedRarity(),
      ),
    );
    return { matches: [...matches] };
  }

  /** How a related check may weigh the words it did not re-scrub: by the index only when the index tracks the values. */
  private unaskedRarity(): UnaskedRarity {
    return this.ports.redaction.epochTracksValues ? 'index' : 'unknown';
  }

  /**
   * The matched pieces of work as documents scrubbed with the values known NOW. The index was built from text scrubbed
   * with the values known then, and the kernel's redaction says nothing when a value becomes a secret, so a match is
   * only an answer when it still holds on this text: a hit never confirms that a secret appears in an item, and a
   * redaction that cannot open refuses the whole answer (it throws) instead of answering from the older text.
   */
  private async rescrubbed(keys: readonly string[], scrub: ScrubText): Promise<ReadonlyMap<string, WorkDocument>> {
    const documents = new Map<string, WorkDocument>();
    for (const key of keys) {
      const raw = this.rawOf(key);
      if (raw !== undefined) documents.set(key, await scrubbedWorkDocument(raw, scrub));
    }
    return documents;
  }

  /**
   * A query that names a piece of work by id finds it at any age: a source that lists only a bounded window (the asks)
   * is asked for that one piece directly, and what it returns joins the index (the next listing keeps or drops it).
   */
  private async adoptNamed(text: string): Promise<void> {
    for (const source of this.sources()) {
      if (source.lookup === undefined || source.search !== undefined) continue;
      let named: readonly RawWork[];
      try {
        named = await source.lookup(text);
      } catch (error) {
        this.ports.warn(`work search could not look up ${text} in ${source.id}: ${message(error)}`);
        continue;
      }
      await this.serial(async () => {
        const before = this.seen.get(source.id) ?? new Map<string, RawWork>();
        this.seen.set(source.id, before);
        const fresh = named.filter(work => before.get(work.key) !== work);
        if (fresh.length === 0) return;
        const documents = await this.ports.redaction.batch(async scrub => {
          const made: Array<{ work: RawWork; document: WorkDocument }> = [];
          for (const work of fresh) made.push({ work, document: await scrubbedWorkDocument(work, scrub) });
          return made;
        });
        for (const { work, document } of documents) {
          before.set(work.key, work);
          this.index.put(document);
        }
      });
    }
  }

  /** A piece of work as its source last handed it over. */
  private rawOf(key: string): RawWork | undefined {
    return [...this.seen.values()].map(pieces => pieces.get(key)).find(raw => raw !== undefined);
  }

  /** A source changed: it is re-read before the next answer. */
  async changed(sourceId: string): Promise<void> {
    this.dirty.add(sourceId);
  }

  /** The index as current as a search must see it. */
  private async current(): Promise<void> {
    await this.ready();
    await this.serial(async () => {
      const epoch = await this.ports.redaction.epoch();
      if (epoch !== this.epoch) await this.rebuild(epoch);
      else await this.refresh(this.sources().filter(source => source.cheap === true || this.dirty.has(source.id)));
    });
    if (this.ports.now() - this.lastSweepMs >= WORK_SEARCH_SWEEP_MS) this.startSweep();
  }

  private ready(): Promise<void> {
    this.built ??= this.serial(async () => await this.rebuild(await this.ports.redaction.epoch())).catch(
      (error: unknown) => {
        this.built = undefined;
        throw error;
      },
    );
    return this.built;
  }

  /** Everything again, from the sources: the first build, and every change of the secret values. */
  private async rebuild(epoch: string): Promise<void> {
    // Not current until it is whole: a build that fails part-way (a vault that will not open) leaves no epoch, so the
    // next search builds everything again instead of answering from half an index.
    this.epoch = undefined;
    for (const key of [...this.index.keys()]) this.index.remove(key);
    this.seen.clear();
    await this.refresh(this.sources());
    this.epoch = epoch;
    this.lastSweepMs = this.ports.now();
  }

  /** Re-reads these sources and re-indexes the pieces whose object changed. */
  private async refresh(sources: readonly WorkSource[]): Promise<void> {
    for (const source of sources) {
      this.dirty.delete(source.id);
      let listed: readonly RawWork[];
      try {
        listed = await source.list();
      } catch (error) {
        // An unreadable source keeps what was indexed from it; its owner reports the damage itself.
        this.ports.warn(`work search could not read ${source.id}: ${message(error)}`);
        continue;
      }
      const before = this.seen.get(source.id) ?? new Map<string, RawWork>();
      const after = new Map(listed.map(work => [work.key, work] as const));
      for (const key of before.keys())
        if (!after.has(key)) {
          this.index.remove(key);
          before.delete(key);
        }
      const changed = listed.filter(work => before.get(work.key) !== work);
      this.seen.set(source.id, before);
      for (const chunk of chunksOf(changed, WORK_SEARCH_INDEX_CHUNK)) {
        const documents = await this.ports.redaction.batch(async scrub => {
          const made: Array<{ work: RawWork; document: WorkDocument }> = [];
          for (const work of chunk) made.push({ work, document: await scrubbedWorkDocument(work, scrub) });
          return made;
        });
        for (const { work, document } of documents) {
          before.set(work.key, work);
          this.index.put(document);
        }
        await yieldToLoop();
      }
    }
  }

  /** Every source, in the background: what catches edits made outside this daemon. */
  private startSweep(): void {
    if (this.sweeping !== undefined) return;
    this.lastSweepMs = this.ports.now();
    this.sweeping = this.serial(async () => await this.refresh(this.sources()))
      .catch((error: unknown) => this.ports.warn(`work search could not sweep its sources: ${message(error)}`))
      .finally(() => {
        this.sweeping = undefined;
      });
  }

  /** Runs `work` after every update queued before it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.catch(() => undefined).then(work);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Waits for a sweep in flight. For tests and an orderly shutdown. */
  async settled(): Promise<void> {
    await this.sweeping;
    await this.tail;
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
