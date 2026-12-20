/**
 * SCROLL BACK, the chat's side: the rows before the ones the chat holds, and one whole record, both read from the Tail's log
 * through Ferrets' port. Pure over what it is given: the port's two reads and what the window holds. A row is the same row the
 * live source gives (`rowOf`), so a row read from the log and a row read from the window look alike.
 *
 * A page is cut to a byte budget from its NEWEST side; the rows cut are the next page's, because the cursor is the version of the
 * oldest row given. So a cut never loses a row, and a cursor never moves past one it did not give.
 */
import type {
  TailAfterView,
  TailAroundView,
  TailBefore,
  TailOlderFailure,
  TailOlderResult,
  TailPageView,
  TailRecord,
  TailRecordView,
  TailVersion,
} from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { type ConversationRow, jsonBytes, pageOf, ROW_MAX_BYTES, rowOf } from './rows.ts';

/** The most a page of rows weighs as JSON: a share of what one frame carries once masked and escaped again. */
export const OLDER_PAGE_BYTES = 192 * 1024;

export interface OlderDeps {
  readonly after: (ferret: string, after: TailBefore, max: number) => Promise<TailOlderResult<TailAfterView>>;
  readonly around: (
    ferret: string,
    place: { readonly identity: string; readonly offset: number },
    before: number,
    after: number,
  ) => Promise<TailOlderResult<TailAroundView>>;
  readonly page: (
    ferret: string,
    before: TailBefore | undefined,
    max: number,
  ) => Promise<TailOlderResult<TailPageView>>;
  readonly record: (ferret: string, recordId: string) => Promise<TailOlderResult<TailRecordView>>;
}

export type OlderResult<T> = TailOlderResult<T>;

export interface OlderRows {
  /** Oldest first. */
  readonly rows: readonly ConversationRow[];
  /** The version of the oldest row given, `epoch.seq`: what the next, older page asks for. `null`: there is no row. */
  readonly next: string | null;
  readonly below: TailPageView['below'];
  readonly head: TailVersion | null;
}

export interface OlderQuery {
  /** A log version. */
  readonly before?: TailVersion;
  /** A record id the LOG looks up (a row the window let go of long ago still works): the page ends at it. */
  readonly beforeId?: string;
  readonly max: number;
}

const UNKNOWN_ROW: TailOlderFailure = {
  ok: false,
  why: 'unknown-row',
  sentence: 'The conversation log does not hold that row.',
};

export async function olderOf(deps: OlderDeps, ferret: string, query: OlderQuery): Promise<OlderResult<OlderRows>> {
  const before = query.beforeId === undefined ? query.before : { recordId: query.beforeId };
  const answer = await deps.page(ferret, before, query.max);
  if (!answer.ok) return answer;
  const { records, below, head } = answer.value;
  const { rows, whole } = pageOf(records, OLDER_PAGE_BYTES);
  const oldest = records.find(record => record.recordId === rows[0]?.id)?.version;
  return {
    ok: true,
    value: {
      rows,
      next: oldest === undefined ? null : `${oldest.epoch}.${oldest.seq}`,
      below: whole ? below : 'more',
      head,
    },
  };
}

export interface WholeRow {
  /** The row as the page gives it (ONE projection, `rowOf`: every field a row has), with ALL the stored words. A cut text says so in `clippedFrom` (the harness's file is never read for the rest). */
  readonly row: { readonly [key: string]: JsonValue };
}

/** One record with ALL its stored words: no bound of the row's, since the person asked for exactly this one. */
export async function wholeOf(deps: OlderDeps, ferret: string, recordId: string): Promise<OlderResult<WholeRow>> {
  const answer = await deps.record(ferret, recordId);
  if (!answer.ok) return answer;
  const { record } = answer.value;
  if (record === undefined || record === null) return UNKNOWN_ROW;
  // The row's own fields all pass (`rowOf`); only the words are not bounded, since the person asked for exactly this record.
  const row = rowOf({ ...record, text: undefined });
  return { ok: true, value: { row: { ...row, ...(record.text === undefined ? {} : { text: record.text }) } } };
}

/** A cursor as the routes spell it: `<epoch>.<seq>`. */
const cursorOf = (version: TailVersion): string => `${version.epoch}.${version.seq}`;

export interface AfterRows {
  /** Oldest first. */
  readonly rows: readonly ConversationRow[];
  /** The version of the NEWEST row given: what the next page, further down, asks for as `after`. `null`: there is no row. */
  readonly next: string | null;
  readonly above: TailAfterView['above'];
  readonly head: TailVersion | null;
}

export interface AfterQuery {
  readonly after?: TailVersion;
  readonly afterId?: string;
  readonly max: number;
}

/** Up to `max` rows from the OLDEST side of `records` that fit the budget, one row per record id; `cut`: some newer ones did not fit. */
function fromOldest(records: readonly TailRecord[]): {
  readonly rows: ConversationRow[];
  readonly kept: TailRecord[];
  readonly cut: boolean;
} {
  const rows: ConversationRow[] = [];
  const kept: TailRecord[] = [];
  const seen = new Set<string>();
  let bytes = 2;
  for (const record of records) {
    if (seen.has(record.recordId)) continue;
    seen.add(record.recordId);
    const row = rowOf(record, Math.min(ROW_MAX_BYTES, OLDER_PAGE_BYTES - 2));
    bytes += jsonBytes(row) + (rows.length === 0 ? 0 : 1);
    if (bytes > OLDER_PAGE_BYTES) return { rows, kept, cut: true };
    rows.push(row);
    kept.push(record);
  }
  return { rows, kept, cut: false };
}

/** The rows AFTER a version, cut to the budget from the far (newest) side: the cut rows are the next page's, never lost. */
export async function afterOf(deps: OlderDeps, ferret: string, query: AfterQuery): Promise<OlderResult<AfterRows>> {
  const at = query.afterId === undefined ? query.after : { recordId: query.afterId };
  // No cursor at all reads from the very start of the log, which no version is below.
  const answer = await deps.after(ferret, at ?? { epoch: 0, seq: 0 }, query.max);
  if (!answer.ok) return answer;
  const { records, above, head } = answer.value;
  const { rows, kept, cut } = fromOldest(records);
  const newest = kept.at(-1)?.version;
  return {
    ok: true,
    value: { rows, next: newest === undefined ? null : cursorOf(newest), above: cut ? 'more' : above, head },
  };
}

export interface AroundRows {
  /** Oldest first: the hit's neighbours below it, the hit and the rest of its line, and the neighbours above. */
  readonly rows: readonly ConversationRow[];
  /** The id of the first record of the line at the place. */
  readonly hit: string;
  /** The versions of the oldest and the newest row given: `before` and `after` for the next page in either direction. */
  readonly first: string;
  readonly last: string;
  readonly below: TailAroundView['below'];
  readonly above: TailAroundView['above'];
  readonly head: TailVersion | null;
}

export interface AroundQuery {
  readonly identity: string;
  /** Where the line STARTS in its file, as a search hit and a fork answer it. */
  readonly offset: number;
  readonly before: number;
  readonly after: number;
}

/**
 * The page AROUND a place. The budget grows from the hit outwards, one row below then one above in turn, so the hit and its nearest
 * neighbours are always given; what does not fit is the next page's in that direction (`below` / `above` say `more`).
 */
export async function aroundOf(deps: OlderDeps, ferret: string, query: AroundQuery): Promise<OlderResult<AroundRows>> {
  const answer = await deps.around(
    ferret,
    { identity: query.identity, offset: query.offset },
    query.before,
    query.after,
  );
  if (!answer.ok) return answer;
  const { records, hit, below, above, head } = answer.value;
  const rows = records.map(record => rowOf(record, Math.min(ROW_MAX_BYTES, OLDER_PAGE_BYTES - 2)));
  const at = Math.max(
    0,
    records.findIndex(record => record.recordId === hit),
  );
  let from = at;
  let to = at;
  let bytes = 2 + jsonBytes(rows[at] as ConversationRow);
  // One row below, then one above, again and again while the next one fits; a side whose next row does not fit stops there.
  for (let grew = true; grew; ) {
    grew = false;
    for (const side of ['below', 'above'] as const) {
      const index = side === 'below' ? from - 1 : to + 1;
      const row = rows[index];
      if (row === undefined || bytes + jsonBytes(row) + 1 > OLDER_PAGE_BYTES) continue;
      bytes += jsonBytes(row) + 1;
      if (side === 'below') from = index;
      else to = index;
      grew = true;
    }
  }
  const first = records[from]?.version;
  const last = records[to]?.version;
  return {
    ok: true,
    value: {
      rows: rows.slice(from, to + 1),
      hit,
      first: cursorOf(first as TailVersion),
      last: cursorOf(last as TailVersion),
      below: from > 0 ? 'more' : below,
      above: to < rows.length - 1 ? 'more' : above,
      head,
    },
  };
}
