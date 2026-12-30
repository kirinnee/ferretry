/**
 * THE LINE OF A TIDY-UP (the owner, 2026-12-29: "allow them to close topics, delete topics, merge ..."). A ferret that closes, deletes or joins a
 * topic by itself leaves ONE fact on the old thing: a single key, `tidy`, in the NEWEST `ask_versions` row's content, beside `closed` (no table,
 * no column, no schema statement: a store whose schema a build does not know is refused whole, so the fact lives in what every build has).
 *
 * The fact counts only while the thing is still at the version the act made (`v`): any later write by anybody, an Undo included, moves the version
 * and ends it by itself. An older build ignores the key and shows an ordinary archived topic: nothing lost, nothing opened, no crash.
 *
 * The lists that must hide a deleted topic read the key for the ids of ONE page. The lines with Undo look only at the archived topics of the last
 * 30 days, by the time they ended: never the whole store.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import { clipText, isOwner, type TidyLinesView } from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { planJoinedItems } from './item-keys.ts';

/** What the act was. A later kind is a new word here, never a new place. */
type TidyKind = 'closed' | 'deleted' | 'joined';

/** What a ferret's act was done to. */
type TidyWhat = 'topic' | 'item';

/** Undo is there this long, in milliseconds (30 days). */
const TIDY_UNDO_MS = 30 * 24 * 60 * 60 * 1000;

/** The most the reason of a ferret stored on a fact: it is read whole by the owner, and no word of an item or topic goes in. */
const TIDY_WHY_MAX = 400;

/** The one key. */
export interface TidyFact {
  readonly kind: TidyKind;
  readonly what: TidyWhat;
  /** The ferret that acted, or `owner`. */
  readonly by: string;
  /** How a sentence says it (the call name, never the id). */
  readonly byName: string;
  readonly why?: string;
  readonly at: string;
  /** Undo is there until this instant: `at` + 30 days. */
  readonly until: string;
  /** The asks.version the act made: the fact counts only while the row is still at it. */
  readonly v: number;
  /** For a join: where it went, as `A9`. */
  readonly into?: string;
  /** For a join: what moved, by number and kind only (never text); Undo reads it. */
  readonly moved?: unknown;
  /** For a join: the question of the item stands with the other's, up to which act of the owner its ferret heard, and whether it only tells (`standing-items.ts`). */
  readonly stands?: { readonly heard: number; readonly tells?: true; readonly done?: true };
}

/** The instant Undo ends, from the instant of the act. */
const undoUntil = (at: string): string => new Date(Date.parse(at) + TIDY_UNDO_MS).toISOString();

/** Makes the fact of an act. `v` is the version the act makes. */
export const tidyFact = (input: Omit<TidyFact, 'until'>): TidyFact => ({
  ...input,
  ...(input.why === undefined ? {} : { why: clipText(input.why, TIDY_WHY_MAX) }),
  until: undoUntil(input.at),
});

/** The statement that writes the fact into the newest words row: in the SAME commit as the act itself. */
export const writeTidy = (ask: number, fact: TidyFact): Statement => ({
  sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy', json(?))
        WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
  params: [JSON.stringify(fact), ask, ask],
  expectChanges: 1,
});

/** Reads a fact out of the text of the key; a wrong shape counts as no fact at all. */
function tidyOf(text: string | null | undefined): TidyFact | undefined {
  if (text === null || text === undefined || text === '') return undefined;
  let found: Partial<TidyFact> | null;
  try {
    found = JSON.parse(text) as Partial<TidyFact> | null;
  } catch {
    return undefined;
  }
  if (found === null || typeof found !== 'object') return undefined;
  const shaped =
    (found.kind === 'closed' || found.kind === 'deleted' || found.kind === 'joined') &&
    (found.what === 'topic' || found.what === 'item') &&
    typeof found.by === 'string' &&
    typeof found.byName === 'string' &&
    typeof found.at === 'string' &&
    typeof found.until === 'string' &&
    typeof found.v === 'number';
  return shaped ? (found as TidyFact) : undefined;
}

/** What a read of the facts of some asks answers: the row's version and state, and the text of its key. */
interface FactRead {
  readonly id: number;
  readonly version: number;
  readonly state: string;
  readonly title: string;
  readonly closed_at: string | null;
  readonly tidy: string | null;
}

/** The newest words row's `tidy` key, for these asks only (a page of ids). */
const factsOfIds = (ids: readonly number[]): Plan => ({
  sql: `SELECT a.id AS id, a.version AS version, a.state AS state, a.title AS title, a.closed_at AS closed_at,
               (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1) AS tidy
          FROM asks a WHERE a.id IN (${ids.map(() => '?').join(',')})`,
  params: [...ids],
});

/**
 * The archived topics that ended since `since` AND carry the key, newest end first: the window the lines with Undo look at (the index walks only
 * the topics). The key is asked for BEFORE the limit, so the many small topics that are put away by themselves never push a line out of its 30
 * days. A join writes the time of the join as the old topic's `closed_at`, so the window is the time of the act.
 */
const recentArchived = (since: string, limit: number, ferret?: string): Plan => ({
  sql: `SELECT a.id AS id, a.version AS version, a.state AS state, a.title AS title, a.closed_at AS closed_at,
               (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1) AS tidy
          FROM asks a INDEXED BY asks_topics
         WHERE a.kind = 'topic' AND a.state = 'archived' AND a.closed_at >= ?${ferret === undefined ? '' : ' AND a.from_ferret = ?'}
           AND (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1) IS NOT NULL
         ORDER BY a.closed_at DESC LIMIT ?`,
  params: [since, ...(ferret === undefined ? [] : [ferret]), limit],
});

/** The fact that counts for a row: archived, and still at the version the act made. */
const standing = (row: FactRead): TidyFact | undefined => {
  if (row.state !== 'archived') return undefined;
  const fact = tidyOf(row.tidy);
  return fact !== undefined && fact.v === row.version ? fact : undefined;
};

/** The facts that count now for these asks. */
export async function tidyFactsOf(
  ctx: { readonly deps: Pick<TopicsContext['deps'], 'store'> },
  ids: readonly number[],
): Promise<ReadonlyMap<number, TidyFact>> {
  const found = new Map<number, TidyFact>();
  if (ids.length === 0) return found;
  for (const row of await ctx.deps.store.rows<FactRead>(factsOfIds(ids))) {
    const fact = standing(row);
    if (fact !== undefined) found.set(row.id, fact);
  }
  return found;
}

/** The fact that counts for one ask, or none. */
export async function tidyFactOf(ctx: TopicsContext, id: number): Promise<TidyFact | undefined> {
  return (await tidyFactsOf(ctx, [id])).get(id);
}

/** The window of the lines with Undo: the topics that ended in the last 30 days. */
const TIDY_WINDOW_MAX = 200;

/** Every fact of the last 30 days that counts now, newest end first, with the ask it belongs to. */
async function recentFacts(
  ctx: TopicsContext,
  limit: number,
  ferret?: string,
): Promise<readonly { readonly row: FactRead; readonly fact: TidyFact }[]> {
  const since = new Date(Date.parse(ctx.deps.clock.now()) - TIDY_UNDO_MS).toISOString();
  const most = Math.min(limit, TIDY_WINDOW_MAX);
  const rows = [
    ...(await ctx.deps.store.rows<FactRead>(recentArchived(since, most, ferret))),
    ...(await ctx.deps.store.rows<FactRead>(planJoinedItems(since, most, ferret))),
  ];
  return rows
    .flatMap(row => {
      const fact = standing(row);
      return fact === undefined ? [] : [{ row, fact }];
    })
    .sort((left, right) => (left.fact.at < right.fact.at ? 1 : left.fact.at > right.fact.at ? -1 : 0));
}

/** What `GET /v1/tidy` reads: the lines of the last 30 days, newest end first, each with whether Undo can still take it back. */
export async function readLines(
  ctx: TopicsContext,
  query: { readonly ask?: number; readonly limit?: number; readonly ferret?: string; readonly by?: string },
): Promise<TidyLinesView | FerretLines> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), TIDY_WINDOW_MAX);
  const now = ctx.deps.clock.now();
  if (query.ferret !== undefined) return await linesForFerret(ctx, query.ferret, query.by, now);
  if (query.ask !== undefined) {
    const fact = await tidyFactOf(ctx, query.ask);
    const row = (await ctx.deps.store.rows<FactRead>(factsOfIds([query.ask])))[0];
    return {
      lines: fact === undefined || row === undefined ? [] : [lineOf(row, fact, now)],
    };
  }
  return { lines: (await recentFacts(ctx, limit)).slice(0, limit).map(({ row, fact }) => lineOf(row, fact, now)) };
}

/** The answer of a read for one ferret: the lines, and how many more there are. The contract's own type is not widened (`fy` reads `more` by a small schema of its own). */
type FerretLines = TidyLinesView & { readonly more: number };

/** What a ferret reads of what OTHER ferrets did to its own things: as long as Undo lasts (a ferret stopped for weeks still finds it), at most this many lines, then how many more. */
const FERRET_LINES = 5;
const FERRET_WINDOW_MS = TIDY_UNDO_MS;

/**
 * The lines about the things of ONE ferret that another ferret closed, deleted or joined in the last 30 days (what was taken back is no fact any
 * more, so it is not there). A ferret asks for itself or for those below it; another's, and any other caller's, is answered with nothing. The owner's
 * own acts have their own line and are not in it.
 */
async function linesForFerret(
  ctx: TopicsContext,
  ferret: string,
  by: string | undefined,
  now: string,
): Promise<FerretLines> {
  const allowed =
    by !== undefined && (isOwner(by) || by === ferret || (await ctx.deps.isLeadOf?.(by, ferret)) === true);
  if (!allowed) return { lines: [], more: 0 };
  const since = new Date(Date.parse(now) - FERRET_WINDOW_MS).toISOString();
  // The cut of the newest 200 is made among this ferret's own things only (the SQL asks for them), never among everybody's.
  const lines = (await recentFacts(ctx, TIDY_WINDOW_MAX, ferret))
    .filter(({ fact }) => fact.by !== 'owner' && fact.by !== ferret && fact.at >= since)
    .map(({ row, fact }) => lineOf(row, fact, now));
  return { lines: lines.slice(0, FERRET_LINES), more: Math.max(0, lines.length - FERRET_LINES) };
}

const lineOf = (row: FactRead, fact: TidyFact, now: string): TidyLinesView['lines'][number] => ({
  id: row.id,
  ask: idText(row.id),
  title: row.title,
  kind: fact.kind,
  what: fact.what,
  ...(fact.into === undefined ? {} : { into: fact.into }),
  byName: fact.byName,
  ...(fact.why === undefined ? {} : { why: fact.why }),
  at: fact.at,
  until: fact.until,
  live: fact.until > now,
});
