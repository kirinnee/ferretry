import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { ftsMatch, holdsTerms, searchTerms } from '@ferretry/std';
import {
  type AskSearchAnswer,
  type AskSearchHit,
  type AskSearchParsed,
  AskSearchQuerySchema,
  type AskSearchQuery,
} from '../../contract/v2/index.ts';
import { AskUnavailableError, type AsksStorePort } from '../lib/store/ports.ts';
import type { Plan } from '../lib/store/queries.ts';
import { toRow } from '../lib/store/rows.ts';
import { FIND_COLUMNS, LIST_ROWS_PER_READ } from './plans.ts';
import { type FoundDb, maskRow } from './reader.ts';

/** How long one search statement may take before the search answers "more" instead. */
export const ASK_SEARCH_BUDGET_MS = 400;
/** The most matches a search counts. */
const COUNT_CAP = 1000;
/** Candidate texts one read takes: a text row is at most 16 KiB of characters, six JSON bytes each, against the worker's page cap. */
const TEXTS_PER_READ = 2;

export interface AskSearchDeps {
  readonly store: Pick<AsksStorePort, 'version' | 'rows'>;
  readonly clock: { now(): string };
  /** The vault's read-scoped redaction: every text leaves this search masked. */
  readonly redaction: Pick<Redaction, 'read'>;
  readonly budgetMs?: number;
}

const NONE: AskSearchAnswer = { hits: [], total: 0, more: false };

interface Text {
  readonly id: number;
  readonly title: string;
  readonly body: string;
  readonly tabs: string;
}

/** The statements of a search: the best matches (by rank) and how many there are (capped). Every one names `asks_fts`'s `MATCH`. */
// read-scoped: none — builds SQL text from the query's words; it reads no row and shows no text
export function searchPlans(query: AskSearchParsed, match: string, budgetMs: number): { page: Plan; count: Plan } {
  const where = ['asks_fts MATCH ?'];
  const params: unknown[] = [match];
  if (query.open) where.push('open = 1');
  else if (query.closedSince !== undefined) {
    where.push('(open = 1 OR updated >= ?)');
    params.push(query.closedSince);
  }
  if (query.topic !== undefined) {
    where.push('rowid = ?');
    params.push(Number(query.topic.slice(1)));
  }
  const from = `FROM asks_fts WHERE ${where.join(' AND ')}`;
  return {
    page: {
      sql: `SELECT rowid AS id ${from} ORDER BY bm25(asks_fts, 20, 10, 3, 2, 0, 0) LIMIT ?`,
      params: [...params, query.limit + 1],
      deadlineMs: budgetMs,
    },
    count: {
      sql: `SELECT count(*) AS n FROM (SELECT 1 ${from} LIMIT ${COUNT_CAP + 1}) LIMIT 1`,
      params,
      deadlineMs: budgetMs,
    },
  };
}

/** The ask rows and the indexed texts of these ids (by primary key and rowid). */
const rowsOf = (ids: readonly number[]): Plan => ({
  sql: `SELECT ${FIND_COLUMNS} FROM asks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});
const textsOf = (ids: readonly number[]): Plan => ({
  sql: `SELECT rowid AS id, title, body, tabs FROM asks_fts WHERE rowid IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
};

/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from `asks_fts`, in a bounded read.
 *
 * - The index finds asks whose STORED text holds the words; it is never the answer. Each candidate's text is read, masked
 *   by the vault inside one read-scoped redaction, and kept only while its MASKED text still holds every word, so a search is
 *   no way to ask a secret one character at a time (the rule of every read of this store).
 * - Bounded: a candidate cap, and a deadline on the index statements. A read that is late or finds the worker busy answers
 *   no hits and `more`, never an error. Anything else the store says is the store's own `unavailable`.
 */
export class AskSearch {
  constructor(private readonly deps: AskSearchDeps) {}

  // read-scoped: none — the scope is opened inside (#masked): every title, body and tab leaves this search masked and judged on the masked text
  async search(input: AskSearchQuery): Promise<AskSearchAnswer> {
    const query = AskSearchQuerySchema.parse(input);
    const match = ftsMatch(searchTerms(query.q));
    if (match === undefined) return NONE;
    const { store, clock } = this.deps;
    const plans = searchPlans(query, match, this.deps.budgetMs ?? ASK_SEARCH_BUDGET_MS);
    let found: readonly { id: number }[];
    let counted: readonly { n: number }[];
    try {
      [found, counted] = await Promise.all([
        store.rows<{ id: number }>(plans.page),
        store.rows<{ n: number }>(plans.count),
      ]);
    } catch (error) {
      if (error instanceof AskUnavailableError && (error.failure.kind === 'timeout' || error.failure.kind === 'busy'))
        return { hits: [], total: 0, more: true };
      throw error;
    }
    const ids = found.slice(0, query.limit).map(row => row.id);
    const matches = counted[0]?.n ?? 0;
    const more = found.length > query.limit || matches > COUNT_CAP;
    const total = Math.min(matches, COUNT_CAP);
    const now = clock.now();
    const hits = await this.#masked(async scope => {
      const rows = new Map<number, FoundDb>();
      for (const chunk of chunks(ids, LIST_ROWS_PER_READ))
        for (const row of await store.rows<FoundDb>(rowsOf(chunk))) rows.set(row.id, row);
      const texts = new Map<number, Text>();
      for (const chunk of chunks(ids, TEXTS_PER_READ))
        for (const text of await store.rows<Text>(textsOf(chunk))) texts.set(text.id, text);
      const terms = searchTerms(query.q);
      const kept: AskSearchHit[] = [];
      for (const id of ids) {
        const row = rows.get(id);
        const text = texts.get(id);
        if (row === undefined || text === undefined) continue;
        const masked = maskRow(row, scope);
        const body = scope.text(text.body);
        const tabs = scope.text(text.tabs);
        // The words are judged on what the owner may read, never on the stored text that found the ask.
        if (!holdsTerms(`A${id} ${masked.title} ${body} ${tabs}`, terms)) continue;
        kept.push({ ask: toRow(masked, now), body, tabs });
      }
      return kept;
    });
    return { hits, total, more };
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
