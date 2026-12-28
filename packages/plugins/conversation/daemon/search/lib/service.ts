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
import { askIdOfTopicReference } from '@ferretry/core-asks/contract/v2';
import { type Deadline, deadlineIn, raceDeadline } from '@ferretry/std';
import {
  MAX_WORK_RELATED_HITS,
  MAX_WORK_SEARCH_REACH,
  workSearchCursor,
  type WorkRelatedRequest,
  type WorkRelatedResponse,
  type WorkSearchQuery,
  type WorkSearchResponse,
  type WorkSource,
  type WorkSourceAnswer,
  type WorkSourceSearch,
  WORK_SEARCH_CLOSED_WINDOW_DAYS,
} from '../../../contract/index.ts';
import { type RawWork, type ScrubText, type WorkDocument, scrubbedWorkDocument } from './documents.ts';
import { type Entry, entriesOf, excerpted, hitsOf } from './direct.ts';
import { type UnaskedRarity, WorkIndex } from './work-index.ts';

/** The candidates one indexed source is asked for in one search: the same window for every page, so a page never changes what is ranked. */
const MAX_CANDIDATES = 300;
/** How long one search may take, from its first read to its last: every read of every store shares it. */
const WORK_SEARCH_BUDGET_MS = 400;
/** A source that failed or could not answer: nothing was judged, and the answer says so. */
const NO_ANSWER: WorkSourceAnswer = { works: [], more: false, partial: true };

const TASK_ID = /^[bfic][1-9][0-9]{0,8}$/iu;
const AGENDA_ID = /^a[1-9][0-9]{0,8}$/iu;
const SIGILS = /^[&#@^!]+/u;
/** The id a query names (`F291`, `&F291`, `^A3`), upper-case, and which kind of work it belongs to; `undefined` for words. */
const namedBy = (q: string): { readonly id: string; readonly kind: 'card' | 'ask' } | undefined => {
  // Only with its sign: a bare `T12` is somebody's word, as in a ticket's name.
  const topic = q.trim().startsWith('#') ? askIdOfTopicReference(q.toUpperCase()) : undefined;
  if (topic !== undefined) return { id: topic, kind: 'ask' };
  const id = q.trim().replace(SIGILS, '');
  if (TASK_ID.test(id)) return { id: id.toUpperCase(), kind: 'card' };
  if (AGENDA_ID.test(id)) return { id: id.toUpperCase(), kind: 'ask' };
  return undefined;
};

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

/**
 * What resolving a bare topic (`A12`) came to: the qualified key, no such item (a definite answer: nothing is filtered in), or a
 * resolver that could not tell in time (busy, late, failed): the answer is then `partial`, never an empty one.
 */
export type TopicResolution =
  | { readonly kind: 'found'; readonly key: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'late' };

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

/** Who is asking: a ferret's own searches read what that ferret may read (the Asks visibility and projection rule). Absent: the owner or a device. */
export interface WorkSearchCaller {
  readonly ferret?: string | undefined;
}

export interface WorkSearchDependencies {
  /**
   * The qualified key (`lead/A12`) of the agenda item a bare id names, read as the caller may read it; `undefined` when there is no
   * such item the caller may know of. Absent: only a qualified topic can be searched.
   */
  /** Whether this ferret reads the ask whole (its title as stored): a related check offers a ferret no other ask. Absent: no ask is offered to a ferret. */
  readonly readsAskWhole?: (id: string, title: string, ferret: string, deadline: Deadline) => Promise<boolean>;
  readonly resolveTopic?: (id: string, caller: string | undefined, deadline: Deadline) => Promise<TopicResolution>;
  /** Every source of work; a function is asked again on each use (the sources other plugins contribute). */
  readonly sources: readonly WorkSource[] | (() => readonly WorkSource[]);
  readonly redaction: WorkRedaction;
  readonly now: () => number;
  readonly warn: (message: string) => void;
  /** How long one search may take, in milliseconds; default {@link WORK_SEARCH_BUDGET_MS}. */
  readonly budgetMs?: number;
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
   * A search asks every INDEXED source (one with `search`) for its candidates, in parallel, each in bounded reads of its own
   * index and ALL under one deadline: a search never lists the work it searches. The source applies what the caller may read
   * before it matches anything. Sources without one are read through the in-memory index as before. Every candidate is then
   * masked now and judged again on the masked text, and ranked in one order (score, then recency, then key) whichever way it was
   * found, so the page is a slice of one ranking and the count and the continuation come from what survived.
   */
  // read-scoped: none — the scope is opened inside: every hit is re-judged in one redaction read, on text scrubbed now
  async search(query: WorkSearchQuery, caller: WorkSearchCaller = {}): Promise<WorkSearchResponse> {
    // ONE INSTANT for the whole walk: the first page fixes it (now) and every cursor carries it, and every page judges the window of
    // closed work and how recent a hit is AT THAT INSTANT, never at the clock of the moment: a clock that was set back between two
    // pages must not let in work the first page left out, or a page repeats or skips what the one before it showed.
    const nowMs = query.asOf ?? this.ports.now();
    const deadline = deadlineIn(this.ports.budgetMs ?? WORK_SEARCH_BUDGET_MS);
    const reachable = this.sources().filter(
      source => source.holds === undefined || query.kind === undefined || source.holds === query.kind,
    );
    const asked = reachable.filter(source => source.search !== undefined);
    const listed = this.sources().filter(source => source.search === undefined);
    const topic = await this.topicKey(query, caller, deadline);
    const topicKey = topic.kind === 'key' ? topic.key : undefined;
    // A topic nothing names (or that could not be read in time) filters everything out: no store is asked, never the unfiltered work.
    const unfiltered = topic.kind === 'any' || topic.kind === 'key';
    const ask = async (olderOnly: boolean): Promise<WorkSourceAnswer[]> =>
      await Promise.all(
        asked.map(
          async source =>
            await this.candidates(this.requestOf(source, query, caller, nowMs, topicKey, deadline, olderOnly)),
        ),
      );
    // What the window left out is asked ALONGSIDE the answer (the two share the one deadline): only a query that said
    // `all: false` is told, so the older closed matches are judged too.
    const [answers, older] = !unfiltered
      ? [[], []]
      : await Promise.all([ask(false), query.all === false ? ask(true) : Promise.resolve([])]);
    let keys: readonly string[] = [];
    let listedLate = false;
    if (listed.length > 0) {
      const read = await raceDeadline(
        (async () => {
          await this.current();
          await this.adoptNamed(query.q);
          const held = new Set(listed.flatMap(source => [...(this.seen.get(source.id)?.keys() ?? [])]));
          return this.index.matchingKeys(query).filter(key => held.has(key));
        })(),
        deadline,
        undefined,
      );
      listedLate = read === undefined;
      keys = read ?? [];
    }
    // The read opens for every query, matched or not, so a redaction that fails refuses them all the same way.
    let masked: { readonly found: ReturnType<WorkIndex['search']>; readonly hidden: number } | undefined;
    const displayed = await raceDeadline(
      this.ports.redaction.batch(async scrub => {
        const now = new WorkIndex();
        for (const document of (await this.rescrubbed(keys, scrub)).values()) now.put(document);
        // What a store's index matched for THIS search is ranked where it stands (its relevance, then open and recent): it is never
        // matched again and never put into an index.
        const asking = (list: readonly WorkSourceAnswer[]) =>
          list.flatMap((answer, at) => (asked[at] === undefined ? [] : [{ source: asked[at], answer }]));
        let direct = await entriesOf(asking(answers), scrub);
        const before = await entriesOf(asking(older), scrub);
        let found = now.search(query, nowMs, hitsOf(direct));
        const hidden = new WorkIndex().search(
          { ...query, all: true, offset: 0, limit: 1 },
          nowMs,
          hitsOf(before),
        ).total;
        // Excerpts are optional. Once the live scope has masked every candidate, this safe result can be returned even if
        // an excerpt is late; a scope that never opens or never finishes masking has no such fallback.
        masked = { found, hidden };
        // The few hits of the page show the line their words are on: the store's index cuts an excerpt around them from text the vault
        // already masked, so no cut can land inside a secret. An excerpt never decides what is a hit, so one that is late costs only a line.
        const onPage = new Set(found.hits.map(hit => `${hit.kind}:${hit.id}`));
        const excerpts = await this.excerptsOf(direct, onPage, query, caller, deadline);
        if (excerpts.size > 0) {
          direct = await excerpted(direct, onPage, excerpts, scrub);
          found = now.search(query, nowMs, hitsOf(direct));
        }
        return {
          found,
          // The older matches are counted as they stand now (masked, and under the query's own filters), never by the window.
          hidden,
        };
      }),
      deadline,
      undefined,
    );
    const partial =
      [...answers, ...older].some(answer => answer.partial) ||
      topic.kind === 'late' ||
      listedLate ||
      displayed === undefined;
    const building = [...answers, ...older].some(answer => answer.building === true);
    // No text may leave without the live display mask, including values typed during this search. A scope that did not
    // open (or finish shaping) in time refuses the whole display; late work can settle but can never change this answer.
    const safe = displayed ?? masked;
    if (safe === undefined)
      return {
        hits: [],
        total: 0,
        indexed: this.index.size,
        ...(query.all === undefined ? {} : { olderHidden: 0 }),
        partial: true,
        ...(building ? { building } : {}),
      };
    const { found, hidden } = safe;
    // `total` counts what the cursor can reach (every candidate of every store, at most MAX_WORK_SEARCH_REACH), so `more` and `next`
    // are the same fact: another page exists, and it can be asked for. A window that was full (or a reach that was cut) says
    // `truncated` instead, and only when something survived the masking, so a redacted word reads like an absent one.
    // A PARTIAL answer names no continuation: some candidates were not judged, so its ranking is not the one a full answer has, and a
    // cursor into it would repeat or skip hits. A cursor is only ever issued from a complete page; the caller asks again.
    const total = Math.min(found.total, MAX_WORK_SEARCH_REACH);
    // Only rows that were really cut say `truncated`: a store that answered nothing (late, failed, busy) is `partial`, whatever its `more` says.
    const truncated =
      (answers.some(answer => answer.more && answer.works.length > 0) && found.total > 0) || found.total > total;
    const end = query.offset + query.limit;
    const more = !partial && total > end;
    const next = more ? workSearchCursor(query, end, nowMs) : undefined;
    return {
      hits: [...found.hits],
      total,
      indexed: this.index.size,
      ...(query.all === undefined ? {} : { olderHidden: found.olderHidden + hidden }),
      ...(more ? { more } : {}),
      ...(truncated ? { truncated } : {}),
      ...(partial ? { partial } : {}),
      ...(building ? { building } : {}),
      ...(next === undefined ? {} : { next }),
    };
  }

  /**
   * The excerpts of the pieces of work on the page, by source and id: what each store's index cut around the words from masked text. A
   * source that cannot give them, a read that fails or one that comes back late reads as no excerpt at all (said once); the hit then
   * shows a line from its other fields.
   */
  private async excerptsOf(
    entries: readonly Entry[],
    onPage: ReadonlySet<string>,
    query: WorkSearchQuery,
    caller: WorkSearchCaller,
    deadline: Deadline,
  ): Promise<ReadonlyMap<WorkSource, ReadonlyMap<string, RawWork['fields']>>> {
    const wanted = new Map<WorkSource, string[]>();
    for (const { source, ranked } of entries)
      if (source.excerpts !== undefined && onPage.has(ranked.work.key))
        wanted.set(source, [...(wanted.get(source) ?? []), ranked.work.identity.id]);
    const read = await Promise.all(
      [...wanted].map(async ([source, ids]) => {
        try {
          return [
            source,
            (await raceDeadline(
              source.excerpts?.({
                ids,
                q: query.q,
                ...(caller.ferret === undefined ? {} : { caller: caller.ferret }),
                deadline,
              }) ?? Promise.resolve(undefined),
              deadline,
              undefined,
            )) ?? new Map<string, RawWork['fields']>(),
          ] as const;
        } catch (error) {
          this.ports.warn(`work search could not read the excerpts of ${source.id}: ${message(error)}`);
          return [source, new Map<string, RawWork['fields']>()] as const;
        }
      }),
    );
    return new Map(read);
  }

  /**
   * The topic a search is filtered by. A qualified key (`lead/A12`) is passed as written. A bare id (`A12`) is resolved against the asks
   * store, as the caller may read it, and that is only the VISIBILITY gate: what the stores are asked is the bare id the person typed,
   * because an id is unique machine-wide and a task may name the topic under another ferret's key (the resolved raiser's key would lose it).
   */
  private async topicKey(
    query: WorkSearchQuery,
    caller: WorkSearchCaller,
    deadline: Deadline,
  ): Promise<
    { readonly kind: 'any' } | { readonly kind: 'key'; readonly key: string } | { readonly kind: 'none' | 'late' }
  > {
    if (query.topic === undefined) return { kind: 'any' };
    if (query.topic.includes('/')) return { kind: 'key', key: query.topic };
    const { resolveTopic } = this.ports;
    if (resolveTopic === undefined) return { kind: 'none' };
    try {
      const found = await raceDeadline<TopicResolution>(resolveTopic(query.topic, caller.ferret, deadline), deadline, {
        kind: 'late',
      });
      return found.kind === 'found'
        ? { kind: 'key', key: query.topic }
        : { kind: found.kind === 'late' ? 'late' : 'none' };
    } catch (error) {
      this.ports.warn(`work search could not resolve topic ${query.topic}: ${message(error)}`);
      return { kind: 'late' };
    }
  }

  /** What one indexed source is asked: the same window for every page, the window of closed work, and the id a query names. */
  private requestOf(
    source: WorkSource,
    query: WorkSearchQuery,
    caller: WorkSearchCaller,
    nowMs: number,
    topic: string | undefined,
    deadline: Deadline,
    olderOnly: boolean,
  ): { readonly source: WorkSource; readonly request: WorkSourceSearch } {
    const named = namedBy(query.q);
    return {
      source,
      request: {
        q: query.q,
        state: query.state,
        ...(query.all === true
          ? {}
          : { closedSince: new Date(nowMs - WORK_SEARCH_CLOSED_WINDOW_DAYS * 86_400_000).toISOString() }),
        ...(olderOnly ? { olderOnly: true } : {}),
        // An id is asked only of the store that holds that kind of work (and of one that says nothing about its kind).
        ...(named !== undefined && (source.holds === undefined || source.holds === named.kind) && !olderOnly
          ? { named: named.id }
          : {}),
        ...(query.askKind === undefined ? {} : { askKind: query.askKind }),
        ...(query.project === undefined ? {} : { project: query.project }),
        ...(topic === undefined ? {} : { topic }),
        ...(caller.ferret === undefined ? {} : { caller: caller.ferret }),
        limit: MAX_CANDIDATES,
        deadline,
      },
    };
  }

  /** One indexed source's candidates for a search; a source that fails is said once and its answer is partial. */
  private async candidates({
    source,
    request,
  }: {
    readonly source: WorkSource;
    readonly request: WorkSourceSearch;
  }): Promise<WorkSourceAnswer> {
    try {
      // The service owns the deadline for the ENTIRE store call: scope, versions, worker query, hydration and masking.
      // A late store contributes no candidates, even when it later finishes; the other stores keep their safe hits.
      return await raceDeadline(source.search?.(request) ?? Promise.resolve(NO_ANSWER), request.deadline, NO_ANSWER);
    } catch (error) {
      this.ports.warn(`work search could not search ${source.id}: ${message(error)}`);
      return NO_ANSWER;
    }
  }

  /**
   * The same pieces of work, weighed against a new one. It has ONE deadline owner, like a search: one budget for the whole call,
   * and every await in it (the index being current, the display read, each ask a ferret may read whole) is raced against what is
   * left of it. A check that is late answers what it can say SAFELY: no match when the index or the display is late (a late
   * display gives no text), and an ask is not offered when it could not be read in time (late = not offered).
   */
  async related(request: WorkRelatedRequest, caller: WorkSearchCaller = {}): Promise<WorkRelatedResponse> {
    const deadline = deadlineIn(this.ports.budgetMs ?? WORK_SEARCH_BUDGET_MS);
    const none: WorkRelatedResponse = { matches: [] };
    if (
      !(await raceDeadline(
        this.current().then(() => true),
        deadline,
        false,
      ))
    )
      return none;
    const nowMs = this.ports.now();
    const ask = request.ask ?? '';
    // Every candidate, not only the ones that matched as indexed: they are also what says how rare each asked word is
    // now. And the read opens even when there is none, so a failing redaction refuses every check alike.
    const keys = this.index.relatedCandidates(request.title, ask);
    const matches = await raceDeadline(
      this.ports.redaction.batch(async scrub =>
        this.index.relatedAmong(
          request.title,
          ask,
          nowMs,
          MAX_WORK_RELATED_HITS,
          await this.rescrubbed(keys, scrub),
          this.unaskedRarity(),
        ),
      ),
      deadline,
      undefined,
    );
    if (matches === undefined) return none;
    if (caller.ferret === undefined) return { matches: [...matches] };
    // The related check weighs the machine's whole agenda, which a ferret may not read: it keeps an ask only when the caller reads
    // it whole (an ask it may not read, or reads as a fixed notice, is not offered), and none when nothing can say so.
    const { readsAskWhole } = this.ports;
    const { ferret } = caller;
    const kept: WorkRelatedResponse['matches'] = [];
    for (const match of matches)
      if (
        match.hit.kind === 'card' ||
        (readsAskWhole !== undefined &&
          (await raceDeadline(readsAskWhole(match.hit.id, match.hit.title, ferret, deadline), deadline, false)))
      )
        kept.push(match);
    return { matches: kept };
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
