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
  fitRow,
  offsetOf,
  type Page,
  parseFindQuery,
  queryHash,
} from '../../contract/v2/index.ts';
import { AskUnavailableError, type AsksStorePort, unwrap } from '../lib/store/ports.ts';
import { isWordSearch, SEARCH_WINDOW } from '../lib/store/queries.ts';
import { type AskListDb, toRow } from '../lib/store/rows.ts';
import {
  cursorKey,
  planAskExists,
  planDelta,
  planMessages,
  planRange,
  planSearchWindow,
  planTab,
  planTabAfter,
  planVersions,
  positionOf,
  STATE_ORDER,
} from './plans.ts';

/** A page of tabs stops once it holds this many bytes of bodies (a tab is at most 64 KiB, six of them are 384 KiB). */
const TAB_PAGE_BYTES = 192 * 1024;
/** 100 messages of at most 2 KiB stay under the worker's 256 KiB page cap. */
const MESSAGE_PAGE_MAX = 100;

export interface FindReaderDeps {
  /** What a read needs of the database: the version, the indexed reads and the change log. */
  readonly store: Pick<AsksStorePort, 'version' | 'rows' | 'one' | 'db'>;
  readonly clock: { now(): string };
  /** The vault's read-scoped redaction: every title, summary and child text leaves this reader masked. */
  readonly redaction: Pick<Redaction, 'read'>;
  readonly pageBytes?: number;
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
      if (query.search !== undefined && isWordSearch(query) && scope.text(query.search) !== query.search)
        throw new AskQueryError('that search holds a secret: it is not searched');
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

  async #page(
    query: ReturnType<typeof parseFindQuery>,
    caller: string,
    version: number,
    scope: RedactionScope,
    now: string,
  ): Promise<Page<AskRow>> {
    const { store } = this.deps;
    const states = STATE_ORDER.filter(state => (query.state ?? ['open']).includes(state));
    const start = positionOf(query, states);
    const found: AskListDb[] = [];
    const visited: AskState[] = [];
    for (const state of states) {
      const rank = STATE_ORDER.indexOf(state);
      if (start !== undefined && rank < start.rank) continue;
      const after = start !== undefined && rank === start.rank ? start.keyset : undefined;
      const need = query.limit + 1 - found.length;
      visited.push(state);
      found.push(...(await store.rows<AskListDb>(planRange(query, state, caller, now, after, need))).slice(0, need));
      if (found.length > query.limit) break;
    }
    const served = found.slice(0, query.limit);
    const last = served.at(-1);
    let truncated = false;
    if (isWordSearch(query))
      for (const state of visited)
        if ((await store.one<{ n: number }>(planSearchWindow(query, state, caller, now)))?.n === SEARCH_WINDOW + 1)
          truncated = true;
    return {
      v: 1,
      entity: 'ask',
      rows: served.map(row => maskRow(toRow(row, now), scope)),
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
      ...(truncated ? { stale: { reason: `truncated: only the newest ${SEARCH_WINDOW} asks were searched` } } : {}),
    };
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
    const gone = [...latest].filter(([, tombstone]) => tombstone).map(([id]) => id as AskId);
    const live = [...latest].filter(([, tombstone]) => !tombstone).map(([id]) => idNumber(id));
    const rows = live.length === 0 ? [] : await store.rows<AskListDb>(planDelta(live, query, caller));
    return {
      v: 1,
      entity: 'ask',
      rows: rows.map(row => maskRow(toRow(row, now), scope)),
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
    const limit = Math.min(query.limit ?? FIND_DEFAULT_LIMIT, which === 'messages' ? MESSAGE_PAGE_MAX : FIND_MAX_LIMIT);
    if (!Number.isInteger(limit) || limit < 1) throw new AskQueryError('limit is 1 to 200');
    const after = query.cursor === undefined ? undefined : offsetOf(query.cursor);
    return await this.#masked(async scope => {
      const { store, clock } = this.deps;
      if ((await store.one(planAskExists(id))) === undefined) throw new AskNotFoundError(ref);
      const read =
        which === 'tabs'
          ? await this.#tabs(id, limit, after ?? -1, scope)
          : which === 'messages'
            ? await this.#keyed(planMessages(id, after ?? 0, limit + 1), limit, 'seq', row => ({
                seq: row.seq as number,
                who: row.who as string,
                text: scope.text(row.text as string),
                at: row.at as string,
              }))
            : await this.#keyed(planVersions(id, after ?? 0, limit + 1), limit, 'v', row => ({
                v: row.v as number,
                at: row.at as string,
                summary: scope.text(row.summary as string),
              }));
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

  /** Tabs a row at a time, in their order, until the page holds its limit or its byte budget. */
  async #tabs(
    id: number,
    limit: number,
    afterOrd: number,
    scope: RedactionScope,
  ): Promise<{ rows: AskTab[]; next: string | null }> {
    const { store, pageBytes = TAB_PAGE_BYTES } = this.deps;
    const rows: AskTab[] = [];
    let last = afterOrd;
    let bytes = 0;
    let exhausted = false;
    while (rows.length < limit && bytes < pageBytes) {
      const tab = await store.one<{ tab: string; ord: number; body: string }>(planTab(id, last));
      if (tab === undefined) {
        exhausted = true;
        break;
      }
      rows.push({ tab: tab.tab, body: scope.text(tab.body) });
      bytes += Buffer.byteLength(tab.body);
      last = tab.ord;
    }
    const more = !exhausted && (await store.one(planTabAfter(id, last))) !== undefined;
    return { rows, next: more ? encodeOffset(last) : null };
  }

  /** A child read by its primary key: `limit + 1` rows, the extra one only says more follow. */
  async #keyed<Row extends AskMessage | AskVersion>(
    plan: ReturnType<typeof planMessages>,
    limit: number,
    key: 'seq' | 'v',
    shape: (row: Record<string, unknown>) => Row,
  ): Promise<{ rows: Row[]; next: string | null }> {
    const read = await this.deps.store.rows<Record<string, unknown>>(plan);
    const rows = read.slice(0, limit).map(shape);
    const last = rows.at(-1) as (Row & Record<'seq' | 'v', number>) | undefined;
    return { rows, next: last !== undefined && read.length > limit ? encodeOffset(last[key]) : null };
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

/** A row with its title and summary masked, and still within its 512 B (a marker can be longer than what it hides). */
const maskRow = (row: AskRow, scope: RedactionScope): AskRow =>
  fitRow({
    ...row,
    title: scope.text(row.title),
    ...(row.summary === undefined ? {} : { summary: scope.text(row.summary) }),
  });
