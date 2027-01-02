import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import {
  type AskChild,
  type AskChildQuery,
  type AskFindQuery,
  type AskId,
  AskIdSchema,
  type AskMessage,
  AskNotFoundError,
  AskQueryError,
  type AskRef,
  type AskRow,
  type AskState,
  type AskTab,
  type AskVersion,
  encodeCursor,
  encodeOffset,
  FIND_DEFAULT_LIMIT,
  FIND_MAX_LIMIT,
  FIND_SINCE_WINDOW,
  offsetOf,
  type Page,
  parseFindQuery,
  queryHash,
} from '../../contract/v2/index.ts';
import { readTabs } from './tabs.ts';
import { AskUnavailableError, type AsksStorePort, unwrap } from '../lib/store/ports.ts';
import { isWordSearch, SEARCH_WINDOW } from '../lib/store/queries.ts';
import { type AskListDb, idText, plainLine, summaryOf, toRow, waitingOf } from '../lib/store/rows.ts';
import { MAX_OPEN_PER_FERRET } from '../lib/store/statements.ts';
import { STANDS_MARKS } from '../lib/topics/standing-items.ts';
import {
  cursorKey,
  findsByKey,
  LIST_ROWS_PER_READ,
  MESSAGES_PER_READ,
  OPEN_TASK_LINKS_SQL,
  STANDING_OF_SQL,
  VERSIONS_PER_READ,
  type Keyset,
  planAskExists,
  planDelta,
  planMessages,
  planRange,
  planVersions,
  positionOf,
  STATE_ORDER,
} from './plans.ts';

/** A child page (tabs, messages, versions) stops before the row that would take it past this many bytes of masked JSON; a tab longer than that is served in parts (`tabs.ts`). */
const TAB_PAGE_BYTES = 192 * 1024;
/** The most messages a child page lists (read in statements of `MESSAGES_PER_READ`). */
const MESSAGE_PAGE_MAX = 100;
/** The most versions a child page lists (read in statements of `VERSIONS_PER_READ`). */
const VERSION_PAGE_MAX = 50;
/** Rows a list read takes at a time: sized by their worst-case JSON BYTES against the worker's page cap (see `plans.ts`). */
const READ_CHUNK = LIST_ROWS_PER_READ;

/** A list row as the reader reads it: the stored columns and the head of `why` its summary is made from. */
export type FoundDb = AskListDb & {
  readonly why_head: string;
  readonly got_it_rounds: number | null;
  readonly said_at: string | null;
  readonly open_acts: number;
  /** It stands on an item: no row of its own. */
  readonly on_item: number;
};

export interface FindReaderDeps {
  /** What a read needs of the database: the version, the indexed reads and the change log. */
  readonly store: Pick<AsksStorePort, 'version' | 'rows' | 'one' | 'db'>;
  readonly clock: { now(): string };
  /** The vault's read-scoped redaction: every title, summary and child text leaves this reader masked. */
  readonly redaction: Pick<Redaction, 'read'>;
  readonly pageBytes?: number;
}

/** The most pairs one read of {@link FindReader.openTaskLinks} gives. */
const OPEN_TASK_LINKS_PAGE = 200;

interface OpenTaskLinkRow {
  readonly id: number;
  readonly from_ferret: string | null;
  readonly waiting: 'owner' | 'ferret';
  readonly snoozed_until: string | null;
  readonly raised_by: 'agent' | 'daemon' | 'human';
  readonly may_rest: number;
  readonly task: string;
  readonly told: number;
}

/** One pair as the reader gives it: the item's number, the ferret that raised it, the task it names and who it waits on now. */
export interface OpenTaskLinkDb {
  readonly id: number;
  readonly from: string | null;
  readonly task: string;
  readonly waiting: 'owner' | 'ferret' | 'snoozed';
  /** Whether a ferret raised it: only such a question may be a helper's to its lead (the program's, in a helper's name, waits for the owner). */
  readonly byAgent: boolean;
  /** An item whose only action is Got it: it tells and asks nothing. */
  readonly told: boolean;
}

const idNumber = (id: string): number => Number(id.slice(1));

/**
 * Ask Find (A2): a page of summary rows (open first), a `since=` delta, and a child page — all reads of `asks.sqlite`,
 * every statement one indexed range. Stateless: it holds the ports it was given and nothing that grows.
 *
 * - **Open first.** Several states list as one range per state, in the order open, answered, dismissed, archived; a
 *   later state is read only when the earlier ones are used up, so the agenda page never touches closed rows.
 * - **Delta.** The asks that changed after `since`, inside the query's scope and in any state (the caller drops what
 *   left its states), plus the ids a tombstone named as `gone`. A `since` it cannot serve answers page one with `reset`.
 * - **Masked.** The whole read runs inside one `Redaction.read`; a vault that cannot open fails the read closed.
 */
export class FindReader {
  constructor(private readonly deps: FindReaderDeps) {}

  async find(caller: string, input: AskFindQuery): Promise<Page<AskRow>> {
    const query = parseFindQuery(input);
    return await this.#masked(async scope => {
      const { store, clock } = this.deps;
      const now = clock.now();
      const version = await store.version();
      if (query.since !== undefined) {
        const delta = await this.#delta(query, caller, query.since, version, scope, now);
        if (delta !== undefined) return delta;
      }
      const page = await this.#page(query, caller, version, scope, now);
      return query.since === undefined ? page : { ...page, reset: true as const };
    });
  }

  /**
   * The open agendas that wait on the owner and name one of these tasks, newest first: `in: me` with one condition more, so how many others
   * wait on the owner never matters. `next` only says that there are more than `limit`: it is no cursor of `find`.
   */
  async waitingAbout(caller: string, tasks: readonly string[], limit: number): Promise<Page<AskRow>> {
    const query = parseFindQuery({ type: ['agenda'], in: 'me', sort: '-at', limit });
    return await this.#masked(async scope => {
      const { store, clock } = this.deps;
      return await this.#page(query, caller, await store.version(), scope, clock.now(), tasks);
    });
  }

  /**
   * ONE read of every open agenda an agent raised, as (item, task) pairs, `limit` at a time after the pair the caller last held (`undefined`
   * starts). Never a read per task and never a document handed out. `next` is the pair to continue from, or null at the end.
   */
  async openTaskLinks(
    after: { readonly id: number; readonly task: string } | undefined,
    limit: number,
  ): Promise<{
    readonly rows: readonly OpenTaskLinkDb[];
    readonly next: { readonly id: number; readonly task: string } | null;
  }> {
    const { store, clock } = this.deps;
    const size = Math.max(1, Math.min(limit, OPEN_TASK_LINKS_PAGE));
    const part = [after?.id ?? 0, after?.task ?? '', size + 1];
    const read = await store.rows<OpenTaskLinkRow>({
      sql: OPEN_TASK_LINKS_SQL,
      params: [...part, ...part, ...part, STANDS_MARKS, ...part, size + 1],
    });
    const now = clock.now();
    const rows = read.slice(0, size).map(row => ({
      id: row.id,
      from: row.from_ferret,
      task: row.task,
      told: row.told === 1,
      // Only a ferret's own item with no Request may rest on its lead (the topic overview reads the same rule).
      byAgent: row.may_rest === 1,
      waiting: waitingOf({ state: 'open', waiting: row.waiting, snoozed_until: row.snoozed_until }, now),
    }));
    const last = rows.at(-1);
    return { rows, next: read.length > size && last !== undefined ? { id: last.id, task: last.task } : null };
  }

  /**
   * The items of a ferret that are asked WITH another ferret's open one, so none of them is open and each still waits for the owner. The one rule for
   * everybody who asks whether a ferret has a question open: a joined one is no reason to ask, tell or close anything in its place.
   */
  async standingItems(ferret: string): Promise<readonly AskId[]> {
    const { store } = this.deps;
    const rows = await store.rows<{ id: number }>({
      sql: STANDING_OF_SQL,
      params: [STANDS_MARKS, ferret, MAX_OPEN_PER_FERRET],
    });
    return rows.map(row => idText(row.id));
  }

  async #page(
    query: ReturnType<typeof parseFindQuery>,
    caller: string,
    version: number,
    scope: RedactionScope,
    now: string,
    tasks?: readonly string[],
  ): Promise<Page<AskRow>> {
    const states = STATE_ORDER.filter(state => (query.state ?? ['open']).includes(state));
    const start = positionOf(query, states);
    const found: FoundDb[] = [];
    let truncated = false;
    for (const state of states) {
      const rank = STATE_ORDER.indexOf(state);
      if (start !== undefined && rank < start.rank) continue;
      const after = start !== undefined && rank === start.rank ? start.keyset : undefined;
      const read = await this.#range(query, state, caller, now, after, query.limit + 1 - found.length, scope, tasks);
      found.push(...read.rows);
      truncated ||= read.truncated;
      if (found.length > query.limit) break;
    }
    const served = found.slice(0, query.limit);
    const last = served.at(-1);
    return {
      v: 1,
      entity: 'ask',
      rows: served.map(row => toRow(row, now)),
      next:
        last !== undefined && found.length > query.limit
          ? encodeCursor({
              h: queryHash(query),
              k: cursorKey(STATE_ORDER.indexOf(last.state), last.urgency, last.raised_at),
              id: `A${last.id}`,
            })
          : null,
      version,
      indexedAt: now,
      ...(truncated
        ? {
            stale: {
              reason: `truncated: only ${SEARCH_WINDOW} asks were searched from here; page on to search the next ones`,
            },
          }
        : {}),
    };
  }

  /**
   * `want` masked rows of one state's range after `after`, read a chunk at a time. A plain read takes exactly what the page
   * needs. A word search reads the range's rows IN ORDER, masks each, and keeps those whose MASKED title or summary holds
   * the words — at most {@link SEARCH_WINDOW} rows of the range (so `truncated` says when the window ended the search).
   * The words are never matched against raw text, so a search is no way to ask a vault secret one character at a time.
   */
  async #range(
    query: ReturnType<typeof parseFindQuery>,
    state: AskState,
    caller: string,
    now: string,
    after: Keyset | undefined,
    want: number,
    scope: RedactionScope,
    tasks?: readonly string[],
  ): Promise<{ rows: FoundDb[]; truncated: boolean }> {
    const { store } = this.deps;
    const words = isWordSearch(query) ? (query.search ?? '').toLowerCase() : undefined;
    const rows: FoundDb[] = [];
    let examined = 0;
    let cursor = after;
    let truncated = false;
    while (rows.length < want && !truncated) {
      const size =
        words === undefined
          ? Math.min(READ_CHUNK, want - rows.length)
          : Math.min(READ_CHUNK, SEARCH_WINDOW + 1 - examined);
      const read = await store.rows<FoundDb>(planRange(query, state, caller, now, cursor, size, tasks));
      for (const raw of read) {
        examined += 1;
        // One row past the window only proves there was more: it is never searched.
        if (words !== undefined && examined > SEARCH_WINDOW) {
          truncated = true;
          break;
        }
        const masked = maskRow(raw, scope);
        if (words === undefined || holdsWords(masked, words)) rows.push(masked);
        cursor = { urgency: raw.urgency, at: raw.raised_at, id: raw.id };
      }
      if (read.length < size) break;
    }
    return { rows: rows.slice(0, want), truncated: truncated && rows.length < want };
  }

  /** The delta page, or `undefined` when the caller must re-read page one (a `since` the store never issued, one older than its log, or too many changes to list). */
  async #delta(
    query: ReturnType<typeof parseFindQuery>,
    caller: string,
    since: number,
    version: number,
    scope: RedactionScope,
    now: string,
  ): Promise<Page<AskRow> | undefined> {
    const { store } = this.deps;
    if (since > version || version - since > FIND_SINCE_WINDOW) return undefined;
    const changed = unwrap(await store.db.changesSince(since, FIND_MAX_LIMIT + 1));
    if (changed.reset || changed.rows.length > FIND_MAX_LIMIT) return undefined;
    // The last word on an id wins: a tombstone after a change is a removal.
    const latest = new Map<string, boolean>();
    for (const change of changed.rows) if (change.entity === 'ask') latest.set(change.id, change.tombstone);
    const live = [...latest].filter(([, tombstone]) => !tombstone).map(([id]) => idNumber(id));
    const words = isWordSearch(query) ? (query.search ?? '').toLowerCase() : undefined;
    const rows: AskRow[] = [];
    const left: AskId[] = [];
    // A changed ask in the query's scope is a row only while it still matches the parts of the query a row's state does not
    // drop: `in: me` (it waits on the owner now) and a word search (its masked words). One that no longer does is `gone` —
    // which the caller removes — so the delta never adds to a list an ask that does not belong in it.
    for (let from = 0; from < live.length; from += READ_CHUNK)
      for (const raw of await store.rows<FoundDb>(planDelta(live.slice(from, from + READ_CHUNK), query, caller))) {
        const masked = maskRow(raw, scope);
        const row = toRow(masked, now);
        const waitsOnOwner = (query.in !== 'me' || row.waiting === 'owner') && (raw.on_item === 0 || findsByKey(query));
        const withFerret = query.reply === undefined || row.reply !== undefined;
        if (waitsOnOwner && withFerret && (words === undefined || holdsWords(masked, words))) rows.push(row);
        else left.push(row.id);
      }
    rows.sort((a, b) => idNumber(a.id) - idNumber(b.id));
    const gone = [...[...latest].filter(([, tombstone]) => tombstone).map(([id]) => id as AskId), ...left];
    return {
      v: 1,
      entity: 'ask',
      rows,
      ...(gone.length === 0 ? {} : { gone }),
      next: null,
      version: Math.max(version, changed.version),
      indexedAt: now,
    };
  }

  async child(
    ref: AskRef,
    which: AskChild,
    query: AskChildQuery = {},
  ): Promise<Page<AskTab | AskMessage | AskVersion>> {
    const parsed = AskIdSchema.safeParse(ref);
    if (!parsed.success) throw new AskNotFoundError(ref);
    const id = idNumber(parsed.data);
    const limit = Math.min(
      query.limit ?? FIND_DEFAULT_LIMIT,
      which === 'messages' ? MESSAGE_PAGE_MAX : which === 'versions' ? VERSION_PAGE_MAX : FIND_MAX_LIMIT,
    );
    if (!Number.isInteger(limit) || limit < 1) throw new AskQueryError('limit is 1 to 200');
    const after = which === 'tabs' || query.cursor === undefined ? undefined : offsetOf(query.cursor);
    return await this.#masked(async scope => {
      const { store, clock } = this.deps;
      if ((await store.one(planAskExists(id))) === undefined) throw new AskNotFoundError(ref);
      const read =
        which === 'tabs'
          ? await readTabs(
              { store: this.deps.store, scope, pageBytes: this.deps.pageBytes ?? TAB_PAGE_BYTES },
              id,
              limit,
              query.cursor,
            )
          : which === 'messages'
            ? await this.#keyed(
                (from, size) => planMessages(id, from, size),
                after ?? 0,
                limit,
                MESSAGES_PER_READ,
                'seq',
                row => ({
                  seq: row.seq as number,
                  who: scope.text(row.who as string),
                  text: scope.text(row.text as string),
                  at: row.at as string,
                }),
              )
            : await this.#keyed(
                (from, size) => planVersions(id, from, size),
                after ?? 0,
                limit,
                VERSIONS_PER_READ,
                'v',
                row => ({
                  v: row.v as number,
                  at: row.at as string,
                  // Masked before it is cut: the stored `summary` column is already cut, so a secret it split would leak a prefix.
                  summary: plainLine(summaryOf(scope.text(row.why_head as string))),
                }),
              );
      return {
        v: 1 as const,
        entity: `ask.${which}`,
        rows: read.rows,
        next: read.next,
        version: await store.version(),
        indexedAt: clock.now(),
      };
    });
  }

  /**
   * A child read by its primary key: `limit + 1` rows (the extra one only says more follow), `chunk` rows a statement so
   * that no statement's JSON goes over the worker's page cap, whatever the text in the rows.
   */
  async #keyed<Row extends AskMessage | AskVersion>(
    plan: (after: number, size: number) => ReturnType<typeof planMessages>,
    start: number,
    limit: number,
    chunk: number,
    key: 'seq' | 'v',
    shape: (row: Record<string, unknown>) => Row,
  ): Promise<{ rows: Row[]; next: string | null }> {
    const read: Record<string, unknown>[] = [];
    let after = start;
    while (read.length < limit + 1) {
      const size = Math.min(chunk, limit + 1 - read.length);
      const got = await this.deps.store.rows<Record<string, unknown>>(plan(after, size));
      read.push(...got);
      const last = got.at(-1);
      if (got.length < size || last === undefined) break;
      after = last[key] as number;
    }
    // The page counts what is SENT (masked, JSON-escaped) and stops BEFORE the row that would cross its budget, so a hundred
    // messages of 2,048 control characters are several pages, not one over the cap; the first row is always served.
    const { pageBytes = TAB_PAGE_BYTES } = this.deps;
    const rows: Row[] = [];
    let bytes = 0;
    for (const raw of read.slice(0, limit)) {
      const row = shape(raw);
      const size = Buffer.byteLength(JSON.stringify(row));
      if (rows.length > 0 && bytes + size > pageBytes) break;
      rows.push(row);
      bytes += size;
    }
    const last = rows.at(-1) as (Row & Record<'seq' | 'v', number>) | undefined;
    return { rows, next: last !== undefined && rows.length < read.length ? encodeOffset(last[key]) : null };
  }

  /**
   * Runs `body` inside one redaction read. An error of the body (a bad query, a missing ask, a database that did not
   * answer) is the caller's as it was; a vault that cannot open fails the read closed as `unavailable`.
   */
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

/**
 * A row with every free-text field masked BEFORE anything is cut: the title whole (`toRow`'s fit comes after), and the
 * summary made fresh from the masked head of `why` (the stored summary was cut at write time, and a vault matches whole
 * values only). `WHY_HEAD` is at least `MAX_WHY` (asserted in `plans.ts`), so the head is the whole `why` and a whole-value mask sees
 * the whole text; a secret longer than `why` can be is never whole inside one (the vault-wide rule, not this reader's).
 */
export const maskRow = (row: FoundDb, scope: RedactionScope): FoundDb => ({
  ...row,
  title: scope.text(row.title),
  summary: summaryOf(scope.text(row.why_head)),
  raiser: scope.text(row.raiser),
  about_ref: row.about_ref === null ? null : scope.text(row.about_ref),
  from_ferret: row.from_ferret === null ? null : scope.text(row.from_ferret),
});

/** Whether the MASKED title or summary holds the (lowered) words. */
const holdsWords = (row: Pick<FoundDb, 'title' | 'summary'>, words: string): boolean =>
  row.title.toLowerCase().includes(words) || row.summary.toLowerCase().includes(words);
