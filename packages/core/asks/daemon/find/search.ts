import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import {
  type Deadline,
  deadlineIn,
  excerptSql,
  ftsMatch,
  readBudgetMs,
  savedVersionOf,
  searchTerms,
  type IndexMask,
} from '@ferretry/std';
import { FERRET_NOTICE_SENTENCES } from '../../contract/ferret-notice.ts';
import {
  type AskSearchAnswer,
  type AskSearchHit,
  type AskSearchParsed,
  AskSearchQuerySchema,
  type AskSearchQuery,
} from '../../contract/v2/index.ts';
import { onItemSql } from '../lib/hung/statements.ts';
import type { FerretReach } from '../lib/routes/visibility.ts';
import { AskUnavailableError, type AsksStorePort } from '../lib/store/ports.ts';
import type { Plan } from '../lib/store/queries.ts';
import { toRow } from '../lib/store/rows.ts';
import { ASK_INDEX_VERSION } from '../lib/store/search-schema.ts';
import { AskIndexJob } from './index-job.ts';
import { FIND_COLUMNS } from './plans.ts';
import { type FoundDb, maskRow } from './reader.ts';

/** How long one search may take, from its first read to its last, before it answers what it has and says so. */
const ASK_SEARCH_BUDGET_MS = 400;
/** The candidates one read takes at first: a read that comes back too large is halved until it fits the worker's page. */
const READ_AT_FIRST = 50;
/**
 * The ids one listing page holds. A listed id is at most 128 characters, six JSON bytes each at worst: 201 rows (the page and the one
 * row that says another page follows) are at most 201 x (6 x 128 + 40) = 162,408 bytes against the worker's 262,144-byte page cap, so a
 * listing never comes back too large. The extra row means a listing of exactly one page is one worker trip, never two.
 */
const LIST_PAGE = 200;
/** What a caller reads (see `AskSearch.#audience`), and whether a lookup ran out of time on the way. */
type Reached = { readonly audience: Audience; readonly late: boolean };
/** The columns of `asks_fts`, in order, for `bm25`'s weights: ident, title, body, tabs, notice, then the unindexed ones. */
const OWNER_WEIGHTS = '20, 10, 3, 2, 0, 0, 0, 0, 0, 0, 0';
const NOTICE_WEIGHTS = '20, 0, 0, 0, 10, 0, 0, 0, 0, 0, 0';
const OWNER_COLUMNS = ['ident', 'title', 'body', 'tabs'] as const;
const NOTICE_COLUMNS = ['ident', 'notice'] as const;
const ON_BOARDS_OF = (list: string): string =>
  `(board IN (SELECT value FROM json_each(${list})) OR about IN (SELECT value FROM json_each(${list})))`;

/** A notice is read on the board of the ferret it is about; one that names none is on the board it stands on (the rule of `coverOf`). */
const NOTICE_TARGET = 'target IN (SELECT value FROM json_each(?))';

/** The columns of `asks_fts` an excerpt is cut from: body 2, tabs 3. */
const BODY_COLUMN = 2;
const TABS_COLUMN = 3;

export interface AskSearchDeps {
  readonly store: Pick<AsksStorePort, 'version' | 'rows' | 'writeIndex'>;
  readonly clock: {
    now(): string;
    nowMs(): number;
    /** The kernel clock's timer: the turn of the event loop the index job gives back between batches. */
    after(delayMs: number, fn: () => void): () => void;
    /** The kernel clock's own turn of the event loop, preferred to the zero timer when the host lends it. */
    yieldToLoop?(): Promise<void>;
  };
  /**
   * The vault's read-scoped redaction. The index job masks the whole text of every field with its `saved` view (the saved secrets only,
   * with their durable version); every answer leaves masked with the live scope (a typed value included).
   */
  readonly redaction: Pick<Redaction, 'read' | 'saved'>;
  /** Said when the index job fails. */
  readonly warn?: (message: string) => void;
  /** Who is in whose lineage and who the Warden started: what a FERRET caller's audience is made of. Absent: a ferret sees nothing. */
  readonly reach?: FerretReach;
  /** The budget of a search that is not handed a deadline of its own. */
  readonly budgetMs?: number;
}

const NONE: AskSearchAnswer = { hits: [], more: false, partial: false };

/** One match of a window: the ask's id, how the index ranked it (BM25, lower is better) and whether it matched as a notice. No text is read to get it. */
interface Match {
  readonly id: number;
  readonly rank: number;
  readonly notice: 0 | 1;
  /** In an excerpts read only: the stretch of the (masked) body and of the tabs around the words, cut by the index. */
  readonly fbody?: string;
  readonly ftabs?: string;
}

/** A candidate as read: the list columns and when it closed. No text: an excerpts read brings the index's own. */
type Candidate = FoundDb & {
  readonly closed_at: string | null;
};

/** What the index says of itself: the saved-secrets version it was made under, and what is behind it. */
interface IndexState {
  readonly fp: string | null;
  readonly stale: 0 | 1;
  readonly dirty: 0 | 1;
}

/** What a ferret caller's audience is made of: the boards it may read, and the ferrets whose asks it reads as notices. */
export interface Audience {
  readonly boards: readonly string[];
  /** Ferrets the Warden started (or that could not be placed): what they raised is a notice to this caller. `all`: they could not be listed in time, so every ferret's ask counts as one. */
  readonly wardens: readonly string[] | 'all';
}

/**
 * The statements of a search: the WINDOW of the matches in rank order (`size` rows), and the one ask a query names by id. Each
 * answers `id`, `rank` and `notice` ONLY: no text and no board columns, so a row is at most a few dozen JSON bytes (a window of
 * 301 is about 25,000 bytes against the worker's 262,144-byte page cap). The order is total (rank, then the newest id), so every
 * page of one search is cut from the same window. Every statement names `asks_fts`'s `MATCH`.
 *
 * WHO MAY READ IS IN THE STATEMENT. The owner and a device (no `audience`) match the ask whole. A FERRET matches only what a ferret
 * reads: asks on the boards it may read (`audience.boards`), and for a Warden ask the fixed notice and the id: a Warden ask (the
 * Warden raised it, or a ferret in `audience.wardens` did) is matched through the `notice` column only, any other ask through its
 * own text only. So an ask the caller may not read, or the words of a Warden ask it may not know, are never matched at all.
 */
// read-scoped: none — builds SQL text from the query's words; it reads no row and shows no text
export function searchPlans(
  query: AskSearchParsed,
  terms: readonly string[],
  audience?: Audience,
  size: number = query.limit + 1,
): { page: Plan; named?: Plan } {
  const conditions = (more: readonly string[], extra: readonly unknown[]): { where: string; params: unknown[] } => {
    const where: string[] = [...more];
    const params: unknown[] = [...extra];
    if (query.state === 'open') where.push('open = 1');
    else if (query.state === 'closed') where.push('open = 0');
    if (query.topic !== undefined) {
      // The topic's own row (on the named ferret's board, when the key names one) OR any agenda written on it: one primary-key
      // lookup per match, so the full-text index still decides what matches.
      const at = query.topic.indexOf('/');
      const id = Number(query.topic.slice(at + 2));
      const board = query.topic.slice(0, at);
      const own = at < 0 ? 'asks_fts.rowid = ?' : '(asks_fts.rowid = ? AND (board = ? OR about = ?))';
      where.push(`(${own} OR EXISTS (SELECT 1 FROM ask_objects o WHERE o.ask_id = asks_fts.rowid AND o.topic_id = ?))`);
      params.push(...(at < 0 ? [id] : [id, board, board]), id);
    }
    // An act on an item is found as its item, never beside it.
    where.push(`NOT ${onItemSql('asks_fts.rowid')}`);
    if (query.kind !== undefined) {
      // `topic` is the topic rows; `agenda` is every ask that is NOT a topic: the items `fy agenda add` raises keep answering `agenda`
      // as they did before topics existed, and the agenda objects are added to them.
      where.push(
        `EXISTS (SELECT 1 FROM asks k WHERE k.id = asks_fts.rowid AND k.kind ${query.kind === 'topic' ? '=' : '<>'} 'topic')`,
      );
    }
    if (audience !== undefined) {
      where.push(ON_BOARDS_OF('?'));
      params.push(JSON.stringify(audience.boards), JSON.stringify(audience.boards));
    }
    return { where: where.join(' AND '), params };
  };
  const excerpting = query.excerpts !== undefined;
  const excerptIds = JSON.stringify((query.excerpts ?? []).map(id => Number(id.slice(1))));
  const branch = (
    columns: readonly string[],
    weights: string,
    notice: 0 | 1,
    audienceWhere: string | undefined,
    audienceParams: readonly unknown[],
    tail: readonly string[],
    tailParams: readonly unknown[],
  ): { sql: string; params: unknown[] } => {
    const { where, params } = conditions(
      ['asks_fts MATCH ?', ...(audienceWhere === undefined ? [] : [audienceWhere]), ...tail],
      [ftsMatch(terms, columns), ...audienceParams, ...tailParams],
    );
    // An excerpts read cuts the owner's text around the words, from the masked index: a notice is fixed public words and has none.
    const cuts = !excerpting
      ? ''
      : notice === 0
        ? `, ${excerptSql('asks_fts', BODY_COLUMN)} AS fbody, ${excerptSql('asks_fts', TABS_COLUMN)} AS ftabs`
        : ", '' AS fbody, '' AS ftabs";
    // An excerpts read looks the page's asks up by id (an equality on the rowid, one lookup each) and never walks every match to filter
    // them: `rowid IN (...)` on a full-text table is a scan of the matches (about 10 ms at 2,000 matches against about 4 ms for the lookups).
    return {
      sql: `SELECT asks_fts.rowid AS id, bm25(asks_fts, ${weights}) AS rank, ${String(notice)} AS notice${cuts} FROM ${excerpting ? 'json_each(?) AS j JOIN asks_fts ON asks_fts.rowid = j.value' : 'asks_fts'} WHERE ${where}`,
      params: excerpting ? [excerptIds, ...params] : params,
    };
  };
  const statement = (tail: readonly string[], tailParams: readonly unknown[], last: readonly unknown[]): Plan => {
    if (audience === undefined) {
      const only = branch(OWNER_COLUMNS, OWNER_WEIGHTS, 0, undefined, [], tail, tailParams);
      return { sql: `${only.sql} ORDER BY rank, asks_fts.rowid DESC LIMIT ?`, params: [...only.params, ...last] };
    }
    const everyone = audience.wardens === 'all';
    const wardens: readonly unknown[] = everyone ? [] : [JSON.stringify(audience.wardens)];
    const fromWarden = everyone ? '1' : 'board IN (SELECT value FROM json_each(?))';
    const plain = branch(
      OWNER_COLUMNS,
      OWNER_WEIGHTS,
      0,
      `(audience = 0 OR (audience = 2 AND NOT ${fromWarden}))`,
      wardens,
      tail,
      tailParams,
    );
    const notice = branch(
      NOTICE_COLUMNS,
      NOTICE_WEIGHTS,
      1,
      `(audience = 1 OR (audience = 2 AND ${fromWarden})) AND ${NOTICE_TARGET}`,
      [...wardens, JSON.stringify(audience.boards)],
      tail,
      tailParams,
    );
    return {
      sql: `SELECT id, rank, notice${excerpting ? ', fbody, ftabs' : ''} FROM (${plain.sql} UNION ALL ${notice.sql}) ORDER BY rank, id DESC LIMIT ?`,
      params: [...plain.params, ...notice.params, ...last],
    };
  };
  const closed: string[] = [];
  const closedParams: unknown[] = [];
  if (query.closedSince !== undefined) {
    closed.push(query.olderOnly ? '(open = 0 AND updated < ?)' : '(open = 1 OR updated >= ?)');
    closedParams.push(query.closedSince);
  }
  return {
    page: statement(closed, closedParams, [size]),
    ...(query.named === undefined
      ? {}
      : {
          // The window never applies to an id: it names one ask, whatever its age.
          named: statement(['asks_fts.rowid = ?'], [Number(query.named.slice(1))], [1]),
        }),
  };
}

/** The ask rows of these ids (by primary key): the list columns and when each closed, and no text. */
const candidatesOf = (ids: readonly number[]): Plan => ({
  sql: `SELECT ${FIND_COLUMNS}, closed_at FROM asks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

/** The distinct boards (ferrets) asks stand on (raised by one, or about one), one keyset page after `after`. */
const boardsAfter = (after: string): Plan => ({
  sql: `SELECT value FROM (SELECT from_ferret AS value FROM asks WHERE from_ferret > ? UNION SELECT about_ref FROM asks WHERE about_kind = 'ferret' AND about_ref > ?) ORDER BY value LIMIT ${LIST_PAGE + 1}`,
  params: [after, after],
});

/** The ferrets that raised an ask a ferret reads as a notice IF the Warden started them, among asks on these boards, one keyset page after `after`. */
const raisersAfter = (boards: readonly string[], after: string): Plan => ({
  sql: `SELECT DISTINCT from_ferret AS value FROM asks WHERE raised_by = 'agent' AND raiser <> 'warden' AND from_ferret > ? AND (from_ferret IN (SELECT value FROM json_each(?)) OR (about_kind = 'ferret' AND about_ref IN (SELECT value FROM json_each(?)))) ORDER BY from_ferret LIMIT ${LIST_PAGE + 1}`,
  params: [after, JSON.stringify(boards), JSON.stringify(boards)],
});

const isLate = (error: unknown): boolean =>
  error instanceof AskUnavailableError && (error.failure.kind === 'timeout' || error.failure.kind === 'busy');
const isTooLarge = (error: unknown): boolean =>
  error instanceof AskUnavailableError && error.failure.kind === 'too-large';

/**
 * Searching the agenda (Work wiring E22): ONE matcher, the full-text index `asks_fts`, which holds MASKED text only. The service ranks
 * what the index returned and judges nothing about words.
 *
 * - **The index holds masked text.** The index job (`AskIndexJob`) has the vault mask the whole text of every field before it writes it,
 *   so a secret is never in the index and a search needs no guard at read time: a hit, its count and its excerpt come from masked
 *   indexed text. The index is trusted only while it was made under the values the vault holds NOW and no ask is stale; otherwise the
 *   answer is empty, `partial` and `building`, and the job is started (never waited for).
 * - **The index decides, for the caller's audience.** The statement asks the index for the caller's own audience (see
 *   {@link searchPlans}), so a ferret finds exactly what a ferret reads: the asks on boards it may read (`mayTouch`, judged on
 *   the distinct boards asks stand on and handed to SQLite as a list), a Warden notice by its fixed sentences, and no other
 *   Warden ask at all. Nothing is read, counted or shown for an ask the caller may not read.
 * - **Small windows.** The window answers ids and ranks (about 25,000 bytes for 301 rows against a 262,144-byte page cap);
 *   rows are read only for the window's rows (at most the query's limit and one more), in chunks halved while one comes back too large.
 *   An `excerpts` read adds the stretch of body and tabs around the words, cut by the index, for the few asks of an answer's page.
 * - **One deadline owner.** The service bounds this whole store call, including lineage, version reads and masking. Only
 *   SQLite worker calls use the remaining budget and its worker floor. A late worker makes the answer `partial`; anything
 *   else the store says is the store's own `unavailable`.
 */
export class AskSearch {
  readonly #job: AskIndexJob;
  /** The saved secrets' view of the vault: what the index is made under and the durable version it names. */
  readonly #saved: IndexMask;
  /**
   * What each caller reads, resolved ONCE per query: a search, its excerpts and the window of older closed work all ask the same
   * store under ONE deadline, and the deadline is the query's own, so it is the key. (A new query has a new deadline: nothing outlives
   * its query, and a change of lineage between two queries is always seen.)
   */
  readonly #audiences = new WeakMap<Deadline, Map<string, Promise<Reached>>>();

  constructor(private readonly deps: AskSearchDeps) {
    this.#saved = deps.redaction.saved ?? deps.redaction;
    this.#job = new AskIndexJob({
      store: deps.store,
      mask: this.#saved,
      clock: deps.clock,
      ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    });
  }

  /** Waits for the index job in flight, if one is. For an orderly shutdown and for tests. */
  async settled(): Promise<void> {
    await this.#job.settled();
  }

  /** Stops the index job's retry timer and waits for the job in flight. For an orderly shutdown. */
  async close(): Promise<void> {
    await this.#job.close();
  }

  /** Starts the index job unless one runs (never waited for): after a write, and when a search finds the index behind. */
  kick(): void {
    this.#job.kick();
  }

  // read-scoped: none — the scope is opened inside (#masked): every title and excerpt leaves this search masked, and the index holds nothing else
  async search(input: AskSearchQuery, options: { readonly deadline?: Deadline } = {}): Promise<AskSearchAnswer> {
    const query = AskSearchQuerySchema.parse(input);
    const terms = searchTerms(query.q);
    if (ftsMatch(terms) === undefined) return NONE;
    const deadline = options.deadline ?? deadlineIn(this.deps.budgetMs ?? ASK_SEARCH_BUDGET_MS);
    // The index is trusted only when it was made under the saved secrets the vault holds NOW and no ask is waiting to be masked again.
    const [state, version] = await Promise.all([this.#state(deadline), this.#version()]);
    if (state === undefined) return { hits: [], more: true, partial: true };
    if (state.fp === null || state.stale === 1 || state.fp !== version) return this.#building();
    // An ask written a moment ago is masked by the job, started now, and keeps its last masked text meanwhile.
    // While the job runs or backs off it cannot be trusted to have this ask yet: the answer says `partial`, never a definitive miss.
    const behind = state.dirty === 1 && this.#job.behind;
    if (state.dirty === 1) this.#job.kick();
    let late = false;
    let audience: Audience | undefined;
    if (query.caller !== undefined) {
      const reached = await this.#audience(query.caller, query, deadline);
      late = reached.late;
      if (reached.audience.boards.length === 0) return late || behind ? { hits: [], more: true, partial: true } : NONE;
      audience = reached.audience;
    }
    const plans = searchPlans(query, terms, audience, query.excerpts === undefined ? undefined : query.excerpts.length);
    const [window, named] = await Promise.all([
      this.#ids(plans.page, deadline),
      plans.named === undefined ? Promise.resolve({ matches: [], late: false }) : this.#ids(plans.named, deadline),
    ]);
    late ||= window.late || named.late;
    const namedIds = new Set(named.matches.map(match => match.id));
    // The named ask first, then the window in its own order; an ask the window also holds is there once.
    const ordered = [...named.matches, ...window.matches.filter(match => !namedIds.has(match.id))];
    const cut = ordered.slice(0, query.limit + 1);
    const read =
      cut.length === 0
        ? { rows: new Map<number, Candidate>(), late: false }
        : await this.#read(
            cut.map(m => m.id),
            deadline,
          );
    late ||= read.late;
    // The saved secrets are named AFTER the reads: what the index matched was masked under the secrets it was made under, and is shown only
    // if those are still the saved secrets now. A secret saved while this search ran makes it `building`, never a hit.
    const kept = await this.#shown(cut, read.rows, namedIds, state.fp);
    if (kept === undefined) return this.#building();
    // `more` says the window held asks beyond the page, or that a read ran out of time before they were all read.
    return {
      hits: kept.slice(0, query.limit),
      more: kept.length > query.limit || (window.matches.length > query.limit && kept.length > 0) || late,
      partial: late || behind,
    };
  }

  /** What a search that cannot trust the index answers: nothing, partial, and why. The job is started. */
  #building(): AskSearchAnswer {
    this.#job.kick();
    return { hits: [], more: false, partial: true, building: true };
  }

  /** What the index says of itself, in the search's time; `undefined` when that read is late or finds the worker busy. */
  async #state(deadline: Deadline): Promise<IndexState | undefined> {
    const left = readBudgetMs(deadline);
    if (left <= 0) return undefined;
    try {
      return (
        await this.deps.store.rows<IndexState>({
          sql: `SELECT (SELECT value FROM asks_fts_state WHERE name = ?) AS fp,
       EXISTS (SELECT 1 FROM asks_fts_dirty WHERE stale = 1) AS stale, EXISTS (SELECT 1 FROM asks_fts_dirty) AS dirty LIMIT 1`,
          params: [ASK_INDEX_VERSION],
          deadlineMs: left,
        })
      )[0];
    } catch (error) {
      if (isLate(error)) return undefined;
      throw error;
    }
  }

  /**
   * The durable version of the vault's saved secrets. The service bounds the whole store call; a vault that cannot name it
   * fails the search closed.
   */
  async #version(): Promise<string | undefined> {
    try {
      return await savedVersionOf(this.#saved);
    } catch {
      // The job reports the unavailable durable source and retries; no previously indexed row is trusted meanwhile.
      return undefined;
    }
  }

  /**
   * The candidates in the order of `matches`, masked for display with the LIVE scope (a typed value too: its title and its excerpts), or
   * `undefined` when the saved secrets are no longer the version the index was made under (`version`): then nothing the index matched may be
   * shown. The service's deadline bounds the version read and live mask with the rest of this store call.
   */
  async #shown(
    matches: readonly Match[],
    rows: ReadonlyMap<number, Candidate>,
    namedIds: ReadonlySet<number>,
    version: string,
  ): Promise<AskSearchHit[] | undefined> {
    const now = this.deps.clock.now();
    const current = await this.#version();
    if (current !== version) return undefined;
    return await this.#masked(async scope => {
      const kept: AskSearchHit[] = [];
      for (const match of matches) {
        const row = rows.get(match.id);
        if (row === undefined) continue;
        const notice = match.notice === 1;
        const masked = maskRow(notice ? projected(row) : row, scope);
        kept.push({
          ask: toRow(masked, now),
          // A notice is fixed public words, which a ferret reads in the ask's place; every other text is the index's own (masked) excerpt.
          body: notice
            ? `${FERRET_NOTICE_SENTENCES.why} ${FERRET_NOTICE_SENTENCES.howToResolve}`
            : scope.text(match.fbody ?? ''),
          tabs: notice ? '' : scope.text(match.ftabs ?? ''),
          updatedAt: row.closed_at ?? row.raised_at,
          relevance: Math.max(0, -match.rank),
          ...(namedIds.has(match.id) ? { named: true as const } : {}),
        });
      }
      return kept;
    });
  }

  /** The matches a statement names (ids and ranks, no text), in its order; one that is late or finds the worker busy names none and says so. */
  async #ids(plan: Plan, deadline: Deadline): Promise<{ readonly matches: readonly Match[]; readonly late: boolean }> {
    const left = readBudgetMs(deadline);
    if (left <= 0) return { matches: [], late: true };
    try {
      return { matches: await this.deps.store.rows<Match>({ ...plan, deadlineMs: left }), late: false };
    } catch (error) {
      if (isLate(error)) return { matches: [], late: true };
      throw error;
    }
  }

  /** Every value a keyset listing names, page after page, until it is short or the deadline is spent. */
  async #listed(
    plan: (after: string) => Plan,
    deadline: Deadline,
  ): Promise<{ readonly values: readonly string[]; readonly late: boolean }> {
    const values: string[] = [];
    let after = '';
    for (;;) {
      const left = readBudgetMs(deadline);
      if (left <= 0) return { values, late: true };
      let page: readonly { readonly value: string }[];
      try {
        page = await this.deps.store.rows<{ value: string }>({ ...plan(after), deadlineMs: left });
      } catch (error) {
        if (isLate(error)) return { values, late: true };
        throw error;
      }
      values.push(...page.slice(0, LIST_PAGE).map(row => row.value));
      if (page.length <= LIST_PAGE) return { values, late: false };
      after = page[LIST_PAGE - 1]?.value ?? after;
    }
  }

  /**
   * What `caller` reads: the boards it may touch, and the ferrets whose asks it would read as notices. `mayTouch` stays the
   * authority (the lineage cannot be listed), so it is asked once per distinct board that asks stand on, all together. The service
   * bounds this whole call: every lineage and Warden lookup completes before this store returns its audience.
   */
  #audience(caller: string, query: AskSearchParsed, deadline: Deadline): Promise<Reached> {
    const kept = this.#audiences.get(deadline) ?? new Map<string, Promise<Reached>>();
    this.#audiences.set(deadline, kept);
    const key = `${caller}\u0000${query.topic ?? ''}`;
    const known = kept.get(key);
    if (known !== undefined) return known;
    const resolved = this.#resolveAudience(caller, query, deadline);
    kept.set(key, resolved);
    return resolved;
  }

  async #resolveAudience(caller: string, query: AskSearchParsed, deadline: Deadline): Promise<Reached> {
    const reach = this.deps.reach;
    if (reach === undefined) return { audience: { boards: [], wardens: [] }, late: false };
    let late = false;
    // The boards: which exist, and which of them the caller may touch.
    let candidates: readonly string[];
    // A qualified topic names one board; a bare one is read across every board the caller may touch (its agendas may stand on others).
    if (query.topic?.includes('/') === true) candidates = [query.topic.slice(0, query.topic.indexOf('/'))];
    else {
      const listed = await this.#listed(boardsAfter, deadline);
      late ||= listed.late;
      candidates = listed.values;
    }
    const readable: string[] = [];
    await Promise.all(
      candidates.map(async board => {
        if (await reach.mayTouch(caller, board).catch(() => false)) readable.push(board);
      }),
    );
    const boards = [...readable].sort();
    if (boards.length === 0) return { audience: { boards, wardens: [] }, late };
    // The raisers on those boards, and which of them the Warden started.
    const raisers = await this.#listed(after => raisersAfter(boards, after), deadline);
    if (raisers.late) return { audience: { boards, wardens: 'all' }, late: true };
    const started = new Set<string>();
    await Promise.all(
      raisers.values.map(async raiser => {
        const warden = await reach.startedByWarden(raiser).catch(() => true);
        if (warden) started.add(raiser);
      }),
    );
    const wardens = raisers.values.filter(raiser => started.has(raiser));
    return { audience: { boards, wardens }, late };
  }

  /**
   * The candidates, by id, read in parallel chunks that are halved while one comes back too large for the worker's page. A chunk
   * that is late is skipped and the search says `late`; the chunks that answered are kept.
   */
  async #read(
    ids: readonly number[],
    deadline: Deadline,
  ): Promise<{ readonly rows: ReadonlyMap<number, Candidate>; readonly late: boolean }> {
    const rows = new Map<number, Candidate>();
    let late = false;
    const take = async (chunk: readonly number[]): Promise<void> => {
      const left = readBudgetMs(deadline);
      if (left <= 0) {
        late = true;
        return;
      }
      try {
        for (const row of await this.deps.store.rows<Candidate>({ ...candidatesOf(chunk), deadlineMs: left }))
          rows.set(row.id, row);
      } catch (error) {
        if (isTooLarge(error) && chunk.length > 1) {
          const half = Math.ceil(chunk.length / 2);
          await Promise.all([take(chunk.slice(0, half)), take(chunk.slice(half))]);
        } else if (isLate(error) || isTooLarge(error)) late = true;
        else throw error;
      }
    };
    const chunks: number[][] = [];
    for (let at = 0; at < ids.length; at += READ_AT_FIRST) chunks.push(ids.slice(at, at + READ_AT_FIRST));
    await Promise.all(chunks.map(take));
    return { rows, late };
  }

  /** Opens one live mask for the answer. The service bounds this with the rest of the store call. */
  async #masked<T>(body: (scope: RedactionScope) => Promise<T>): Promise<T> {
    let inner: { readonly value: T } | { readonly error: unknown } | undefined;
    try {
      await this.deps.redaction.read(async scope => {
        try {
          inner = { value: await body(scope) };
        } catch (error) {
          inner = { error };
        }
      });
    } catch {
      throw new AskUnavailableError({ kind: 'failed', message: 'the vault could not open to mask the answer' });
    }
    if (inner === undefined)
      throw new AskUnavailableError({ kind: 'failed', message: 'the vault did not run the read' });
    if ('error' in inner) throw inner.error;
    return inner.value;
  }
}

/** A Warden ask as a ferret in the target's lineage reads it: three fixed sentences, none of the ask's own words. */
const projected = (row: Candidate): Candidate => ({
  ...row,
  kind: 'notice',
  title: FERRET_NOTICE_SENTENCES.subject,
  why_head: FERRET_NOTICE_SENTENCES.why,
});
