import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { type Deadline, deadlineIn, ftsMatch, holdsTerms, searchTerms } from '@ferretry/std';
import { FERRET_NOTICE_SENTENCES } from '../../contract/ferret-notice.ts';
import {
  type AskSearchAnswer,
  type AskSearchHit,
  type AskSearchParsed,
  AskSearchQuerySchema,
  type AskSearchQuery,
} from '../../contract/v2/index.ts';
import { type Cover, coverOf, type FerretReach, onBoard } from '../lib/routes/visibility.ts';
import { AskUnavailableError, type AsksStorePort } from '../lib/store/ports.ts';
import type { Plan } from '../lib/store/queries.ts';
import { toRow } from '../lib/store/rows.ts';
import { FIND_COLUMNS } from './plans.ts';
import { type FoundDb, maskRow } from './reader.ts';

/** How long one search may take, from its first read to its last, before it answers what it has and says so. */
const ASK_SEARCH_BUDGET_MS = 400;
/** An ask stands on a ferret's board when it was raised by a ferret or is about one (the two boards `#cover` judges). */
const ON_A_BOARD =
  "EXISTS (SELECT 1 FROM asks WHERE asks.id = asks_fts.rowid AND (from_ferret IS NOT NULL OR (about_kind = 'ferret' AND about_ref IS NOT NULL)))";
/** The candidates one window takes at least when a FERRET asks: most of the agenda is not its own, so a small page would walk many windows. */
const FERRET_WINDOW = 100;
/** The candidates one read takes at first: a read that comes back too large is halved until it fits the worker's page. */
const READ_AT_FIRST = 50;

export interface AskSearchDeps {
  readonly store: Pick<AsksStorePort, 'version' | 'rows'>;
  readonly clock: { now(): string };
  /** The vault's read-scoped redaction: every text leaves this search masked. */
  readonly redaction: Pick<Redaction, 'read'>;
  /** Who is in whose lineage and who the Warden started: what a FERRET caller's visibility is judged by. Absent: a ferret sees nothing. */
  readonly reach?: FerretReach;
  /** The budget of a search that is not handed a deadline of its own. */
  readonly budgetMs?: number;
}

const NONE: AskSearchAnswer = { hits: [], more: false, partial: false };
const LATE: AskSearchAnswer = { hits: [], more: true, partial: true };

/** A candidate as read: the list columns, when it closed, and the INDEXED text it was found by. */
type Candidate = FoundDb & { readonly closed_at: string | null; readonly fbody: string; readonly ftabs: string };

/**
 * The statements of a search: one WINDOW of the matches in rank order (`size` rows from `offset`), and the one ask a query names
 * by id. The order is total (rank, then the newest id), so the windows of one search are disjoint and read the matches in turn.
 * Every statement names `asks_fts`'s `MATCH`.
 */
// read-scoped: none — builds SQL text from the query's words; it reads no row and shows no text
export function searchPlans(
  query: AskSearchParsed,
  match: string,
  window: { readonly offset: number; readonly size: number } = { offset: 0, size: query.limit + 1 },
): { page: Plan; named?: Plan } {
  const where = ['asks_fts MATCH ?'];
  const params: unknown[] = [match];
  if (query.state === 'open') where.push('open = 1');
  else if (query.state === 'closed') where.push('open = 0');
  // An ask on no ferret's board is read by no ferret: it is left out in SQL, so the machine's own asks never fill a ferret's window.
  if (query.caller !== undefined) where.push(ON_A_BOARD);
  const topicNumber = query.topic === undefined ? undefined : Number(query.topic.slice(query.topic.indexOf('/') + 2));
  if (topicNumber !== undefined) {
    where.push('rowid = ?');
    params.push(topicNumber);
  }
  const fixed = [...params];
  const closed: string[] = [];
  if (query.closedSince !== undefined) {
    closed.push(query.olderOnly ? '(open = 0 AND updated < ?)' : '(open = 1 OR updated >= ?)');
    params.push(query.closedSince);
  }
  const from = (conditions: readonly string[]): string => `FROM asks_fts WHERE ${conditions.join(' AND ')}`;
  return {
    page: {
      sql: `SELECT rowid AS id ${from([...where, ...closed])} ORDER BY bm25(asks_fts, 20, 10, 3, 2, 0, 0), rowid DESC LIMIT ? OFFSET ?`,
      params: [...params, window.size, window.offset],
    },
    ...(query.named === undefined
      ? {}
      : {
          // The window never applies to an id: it names one ask, whatever its age.
          named: {
            sql: `SELECT rowid AS id ${from([...where, 'rowid = ?'])} LIMIT 1`,
            params: [...fixed, Number(query.named.slice(1))],
          },
        }),
  };
}

/** The ask rows and the indexed texts of these ids (by primary key and rowid). */
const candidatesOf = (ids: readonly number[]): Plan => ({
  sql: `SELECT ${FIND_COLUMNS}, closed_at, (SELECT body FROM asks_fts WHERE rowid = asks.id) AS fbody, (SELECT tabs FROM asks_fts WHERE rowid = asks.id) AS ftabs FROM asks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

const isLate = (error: unknown): boolean =>
  error instanceof AskUnavailableError && (error.failure.kind === 'timeout' || error.failure.kind === 'busy');
const isTooLarge = (error: unknown): boolean =>
  error instanceof AskUnavailableError && error.failure.kind === 'too-large';

/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from `asks_fts`, in a bounded read.
 *
 * - **Who may read it comes first.** The index finds asks whose STORED text holds the words; before anything is matched, counted or
 *   shown, each candidate is read through the caller's visibility and projection (the rule of the per-ferret board reads): a FERRET
 *   caller finds only asks on a board it may read, a Warden notice it may know of reads as the three fixed sentences and nothing else,
 *   and every other Warden ask is not there. The owner and a device (no `caller`) read every ask whole. This is judged BEFORE the
 *   page is cut: asks on no ferret's board are left out in SQL, and the windows of the rest are read and judged in turn until the
 *   page is full or the matches end, so asks a ferret may not read never crowd out the ones it may.
 * - Each candidate's text is then masked by the vault inside one read-scoped redaction, and kept only while its MASKED text still
 *   holds every word, so a search is no way to ask a secret one character at a time (the rule of every read of this store).
 * - Bounded: a candidate window, and ONE deadline every read shares. A read that is late or finds the worker busy keeps what the
 *   earlier reads gave and answers `partial`, never an error. Anything else the store says is the store's own `unavailable`.
 */
export class AskSearch {
  constructor(private readonly deps: AskSearchDeps) {}

  // read-scoped: none — the scope is opened inside (#masked): every title, body and tab leaves this search masked and judged on the masked text
  async search(input: AskSearchQuery, options: { readonly deadline?: Deadline } = {}): Promise<AskSearchAnswer> {
    const query = AskSearchQuerySchema.parse(input);
    const terms = searchTerms(query.q);
    const match = ftsMatch(terms);
    if (match === undefined) return NONE;
    const deadline = options.deadline ?? deadlineIn(this.deps.budgetMs ?? ASK_SEARCH_BUDGET_MS);
    const size = query.caller === undefined ? query.limit + 1 : Math.max(query.limit + 1, FERRET_WINDOW);
    const plans = searchPlans(query, match, { offset: 0, size });
    const [first, named] = await Promise.all([
      this.#ids(plans.page, deadline),
      plans.named === undefined ? Promise.resolve({ ids: [], late: false }) : this.#ids(plans.named, deadline),
    ]);
    if (first.ids.length === 0 && named.ids.length === 0) return first.late || named.late ? LATE : NONE;
    // Who may read an ask is judged BEFORE the page is cut: a window is read, judged, and the next one read, until the page
    // holds `limit` asks the caller may read (and one more, to know there is more) or the matches are all read. A ferret whose
    // own ask ranks below hundreds it may not read still finds it.
    const cache = new Map<string, Promise<boolean>>();
    const judged = new Set<number>();
    const kept: AskSearchHit[] = [];
    let late = first.late || named.late;
    let window = first;
    let pending = named.ids;
    let offset = 0;
    for (;;) {
      const fresh = [...new Set([...pending, ...window.ids])].filter(id => !judged.has(id));
      for (const id of fresh) judged.add(id);
      if (fresh.length > 0) {
        const read = await this.#read(fresh, deadline);
        late ||= read.late;
        kept.push(...(await this.#judged(fresh, read.rows, query, terms, cache)));
      }
      if (window.late || late || window.ids.length < size || kept.length > query.limit) break;
      pending = [];
      offset += size;
      window = await this.#ids(searchPlans(query, match, { offset, size }).page, deadline);
      late ||= window.late;
    }
    // The matches were read to their end only when the last window came back short (a window that was late did not).
    const exhausted = !window.late && window.ids.length < size;
    return { hits: kept.slice(0, query.limit), more: kept.length > query.limit || !exhausted, partial: late };
  }

  /** The candidates, in the order of `ids`, that the caller may read and whose MASKED text still holds every word. */
  async #judged(
    ids: readonly number[],
    rows: ReadonlyMap<number, Candidate>,
    query: AskSearchParsed,
    terms: readonly string[],
    cache: Map<string, Promise<boolean>>,
  ): Promise<AskSearchHit[]> {
    const now = this.deps.clock.now();
    return await this.#masked(async scope => {
      const kept: AskSearchHit[] = [];
      for (const id of ids) {
        const row = rows.get(id);
        if (row === undefined) continue;
        if (query.topic !== undefined && !onBoard(row, query.topic.slice(0, query.topic.indexOf('/')))) continue;
        const cover = await this.#cover(query.caller, row, cache);
        if (cover === 'omit') continue;
        const shown = cover === 'project' ? projected(row) : row;
        const masked = maskRow(shown, scope);
        const body = scope.text(shown.fbody);
        const tabs = scope.text(shown.ftabs);
        // The words are judged on what the reader may read, never on the stored text that found the ask. Text the vault left
        // exactly as stored is what the index matched, so only text the mask changed (or a projection replaced) is judged again.
        const unchanged = cover === 'plain' && masked.title === row.title && body === row.fbody && tabs === row.ftabs;
        if (!unchanged && !holdsTerms(`A${id} ${masked.title} ${body} ${tabs}`, terms)) continue;
        kept.push({ ask: toRow(masked, now), body, tabs, updatedAt: row.closed_at ?? row.raised_at });
      }
      return kept;
    });
  }

  /** The ids a statement names, in its order; a statement that is late or finds the worker busy names none and says so. */
  async #ids(plan: Plan, deadline: Deadline): Promise<{ readonly ids: readonly number[]; readonly late: boolean }> {
    const left = deadline.remainingMs();
    if (left <= 0) return { ids: [], late: true };
    try {
      const rows = await this.deps.store.rows<{ id: number }>({ ...plan, deadlineMs: left });
      return { ids: rows.map(row => row.id), late: false };
    } catch (error) {
      if (isLate(error)) return { ids: [], late: true };
      throw error;
    }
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
      const left = deadline.remainingMs();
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

  /**
   * What the caller may read of this ask. The owner and a device read it whole. A ferret reads it when the ask stands on a board it
   * may read (raised by, or about, a ferret in its lineage); a Warden ask then reads as three sentences or not at all. A machine ask,
   * and a caller without a reach to judge by, are not there for a ferret.
   */
  async #cover(caller: string | undefined, row: Candidate, cache: Map<string, Promise<boolean>>): Promise<Cover> {
    if (caller === undefined) return 'plain';
    const reach = this.deps.reach;
    if (reach === undefined) return 'omit';
    const boards = [row.from_ferret, row.about_kind === 'ferret' ? row.about_ref : null].filter(
      (board): board is string => board !== null,
    );
    for (const board of boards) {
      const key = `${caller}\n${board}`;
      let readable = cache.get(key);
      if (readable === undefined) {
        readable = reach.mayTouch(caller, board).catch(() => false);
        cache.set(key, readable);
      }
      if (await readable) return await coverOf(reach, caller, board, row);
    }
    return 'omit';
  }

  /** Runs `body` inside one redaction read; a vault that cannot open fails the search closed as `unavailable`. */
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
  fbody: `${FERRET_NOTICE_SENTENCES.why} ${FERRET_NOTICE_SENTENCES.howToResolve}`,
  ftabs: '',
});
