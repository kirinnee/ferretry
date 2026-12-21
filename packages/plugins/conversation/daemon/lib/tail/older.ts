/**
 * SCROLL BACK, the chat's side: the rows before the ones the chat holds, and one whole record, both read from the Tail's log
 * through Ferrets' port. Pure over what it is given: the port's two reads and what the window holds. A row is the same row the
 * live source gives (`rowOf`), so a row read from the log and a row read from the window look alike.
 *
 * A page is cut to a byte budget from its NEWEST side; the rows cut are the next page's, because the cursor is the version of the
 * oldest row given. So a cut never loses a row, and a cursor never moves past one it did not give.
 *
 * THE ORDER IS THE POINT: stored text is MASKED first (with the secrets known now, a secret added after the row was stored
 * included), and only then projected, clipped and counted. A cut made before the mask can fall inside a secret and leave part of
 * it in view; a count made before it is wrong once a marker is longer than what it replaces. So every byte budget below is
 * measured on the FINAL answer, its envelope included, and the answer is never masked again.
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
import { maskedValue } from '../../seams/masked-body.ts';
import { type ConversationRow, jsonBytes, pageOf, ROW_MAX_BYTES, rowOf } from './rows.ts';

/** The most a page of rows weighs as JSON, MASKED, envelope included: a share of what one frame carries once escaped again. */
export const OLDER_PAGE_BYTES = 192 * 1024;
/**
 * The most one whole record's answer weighs as JSON, masked, envelope included. The log stores at most 128 KiB of a record's words,
 * but a mask can lengthen them and escaping can multiply them (a quote is two bytes, a control character six).
 */
export const WHOLE_RECORD_BYTES = 256 * 1024;

/**
 * The read-time mask of ONE read, as the route's redaction scope gives it. `heldBack`: how many trailing characters of a text could be
 * the start of a secret a longer text would complete (absent: nothing can be said, and a text the log itself shortened is not shown).
 */
export interface StoredMasks {
  readonly text: (text: string) => Promise<string>;
  readonly heldBack?: (text: string) => number;
}

/** The longest tail of a stored text that is asked about: more than any secret is long, and under the redaction's own limit. */
const HELD_WINDOW = 32 * 1024;

/** How many trailing characters of a text that the log shortened are held back: where it ends a secret may have been cut off. */
function heldOf(text: string, masks: StoredMasks): number {
  if (masks.heldBack === undefined) return text.length;
  return Math.min(text.length, masks.heldBack(text.length > HELD_WINDOW ? text.slice(-HELD_WINDOW) : text));
}

/**
 * A stored record with every word masked. The log's own cut (`clipped`) can fall inside a secret, which no mask can then match, so
 * a text it shortened loses the tail that could still be the start of one before it is masked.
 */
async function maskedRecord(record: TailRecord, masks: StoredMasks): Promise<TailRecord> {
  const { text, ...rest } = record;
  const words = (await maskedValue(rest, masks.text)) as Omit<TailRecord, 'text'>;
  if (text === undefined) return words as TailRecord;
  const shown = record.clipped === undefined ? text : text.slice(0, text.length - heldOf(text, masks));
  return { ...words, text: await masks.text(shown.replace(/[\uD800-\uDBFF]$/u, '')) };
}

const maskedRecords = async (records: readonly TailRecord[], masks: StoredMasks): Promise<TailRecord[]> => {
  const masked: TailRecord[] = [];
  for (const record of records) masked.push(await maskedRecord(record, masks));
  return masked;
};

/** The longest a cursor can be (`<epoch>.<seq>` of two safe integers), so an envelope is measured at its worst. */
const WORST_CURSOR = `${Number.MAX_SAFE_INTEGER}.${Number.MAX_SAFE_INTEGER}`;
const WORST_HEAD = { epoch: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER };

/** What an answer weighs with no rows in it: its keys, its cursors at their longest and its brackets. */
const envelopeBytes = (shape: { readonly [key: string]: JsonValue }): number => jsonBytes({ ...shape, rows: [] });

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

export async function olderOf(
  deps: OlderDeps,
  ferret: string,
  query: OlderQuery,
  masks: StoredMasks,
): Promise<OlderResult<OlderRows>> {
  const before = query.beforeId === undefined ? query.before : { recordId: query.beforeId };
  const answer = await deps.page(ferret, before, query.max);
  if (!answer.ok) return answer;
  const { below, head } = answer.value;
  const records = await maskedRecords(answer.value.records, masks);
  const envelope = envelopeBytes({ next: WORST_CURSOR, below: 'start', head: head === null ? null : WORST_HEAD });
  const { rows, whole } = pageOf(records, OLDER_PAGE_BYTES - envelope + 2);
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
  /**
   * The row as the page gives it (ONE projection, `rowOf`: every field a row has), with the stored words, MASKED. A text the log
   * shortened says so in `clippedFrom` (the harness's file is never read for the rest); a text the final cap of this answer
   * shortened says `shortened: true`.
   */
  readonly row: { readonly [key: string]: JsonValue };
}

/** The first characters of `text` that fit with the rest of `row` inside `cap` as the answer's JSON; `shortened` marks a cut. */
function fitted(row: ConversationRow, text: string, cap: number): ConversationRow {
  const whole = { ...row, text };
  if (jsonBytes({ row: whole }) <= cap) return whole;
  let kept = text;
  let cut: ConversationRow = { ...row, text: kept, shortened: true };
  while (kept.length > 0 && jsonBytes({ row: cut }) > cap) {
    // Shrink by the share that is over, and never leave half of a surrogate pair at the end.
    kept = kept.slice(0, Math.floor((kept.length * cap) / jsonBytes({ row: cut }))).replace(/[\uD800-\uDBFF]$/u, '');
    cut = { ...cut, text: kept };
  }
  return cut;
}

/** One record with its stored words, masked: no bound of the row's (the person asked for exactly this one), only the final cap of the answer. */
export async function wholeOf(
  deps: OlderDeps,
  ferret: string,
  recordId: string,
  masks: StoredMasks,
): Promise<OlderResult<WholeRow>> {
  const answer = await deps.record(ferret, recordId);
  if (!answer.ok) return answer;
  const { record } = answer.value;
  if (record === undefined || record === null) return UNKNOWN_ROW;
  const masked = await maskedRecord(record, masks);
  // The row's own fields all pass (`rowOf`); only the words are not bounded by the row's bound.
  const row = rowOf({ ...masked, text: undefined });
  return { ok: true, value: { row: masked.text === undefined ? row : fitted(row, masked.text, WHOLE_RECORD_BYTES) } };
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
function fromOldest(
  records: readonly TailRecord[],
  envelope: number,
): {
  readonly rows: ConversationRow[];
  readonly kept: TailRecord[];
  readonly cut: boolean;
} {
  const rows: ConversationRow[] = [];
  const kept: TailRecord[] = [];
  const seen = new Set<string>();
  let bytes = envelope;
  for (const record of records) {
    if (seen.has(record.recordId)) continue;
    seen.add(record.recordId);
    const row = rowOf(record, Math.min(ROW_MAX_BYTES, OLDER_PAGE_BYTES - envelope));
    bytes += jsonBytes(row) + (rows.length === 0 ? 0 : 1);
    if (bytes > OLDER_PAGE_BYTES) return { rows, kept, cut: true };
    rows.push(row);
    kept.push(record);
  }
  return { rows, kept, cut: false };
}

/** The rows AFTER a version, cut to the budget from the far (newest) side: the cut rows are the next page's, never lost. */
export async function afterOf(
  deps: OlderDeps,
  ferret: string,
  query: AfterQuery,
  masks: StoredMasks,
): Promise<OlderResult<AfterRows>> {
  const at = query.afterId === undefined ? query.after : { recordId: query.afterId };
  // No cursor at all reads from the very start of the log, which no version is below.
  const answer = await deps.after(ferret, at ?? { epoch: 0, seq: 0 }, query.max);
  if (!answer.ok) return answer;
  const { above, head } = answer.value;
  const records = await maskedRecords(answer.value.records, masks);
  const envelope = envelopeBytes({ next: WORST_CURSOR, above: 'more', head: head === null ? null : WORST_HEAD });
  const { rows, kept, cut } = fromOldest(records, envelope);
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
 * The page AROUND a place. The hit is the WHOLE line at the place (every row it gave, in order), then the budget grows outwards, one
 * row below then one above in turn, so the nearest neighbours are always given; what does not fit is the next page's in that
 * direction (`below` / `above` say `more`). A line the budget cuts is `above: more` and nothing above it is given.
 */
export async function aroundOf(
  deps: OlderDeps,
  ferret: string,
  query: AroundQuery,
  masks: StoredMasks,
): Promise<OlderResult<AroundRows>> {
  const answer = await deps.around(
    ferret,
    { identity: query.identity, offset: query.offset },
    query.before,
    query.after,
  );
  if (!answer.ok) return answer;
  const { hit, below, above, head } = answer.value;
  const { records } = answer.value;
  const masked = await maskedRecords(records, masks);
  const hitId = await masks.text(hit);
  const rows = masked.map(record => rowOf(record, Math.min(ROW_MAX_BYTES, OLDER_PAGE_BYTES - 2)));
  const at = Math.max(
    0,
    records.findIndex(record => record.recordId === hit),
  );
  const envelope = envelopeBytes({
    hit: hitId,
    first: WORST_CURSOR,
    last: WORST_CURSOR,
    below: 'start',
    above: 'more',
    head: head === null ? null : WORST_HEAD,
  });
  let from = at;
  let to = at;
  let bytes = envelope + jsonBytes(rows[at] as ConversationRow);
  // The rest of the line at the place: its rows come with the hit, in order, while they fit.
  let lineCut = false;
  for (let index = at + 1; index < records.length; index += 1) {
    const source = records[index]?.source;
    if (source?.identity !== query.identity || source.offset !== query.offset) break;
    const row = rows[index] as ConversationRow;
    if (bytes + jsonBytes(row) + 1 > OLDER_PAGE_BYTES) {
      lineCut = true;
      break;
    }
    bytes += jsonBytes(row) + 1;
    to = index;
  }
  // One row below, then one above, again and again while the next one fits; a side whose next row does not fit stops there.
  for (let grew = true; grew; ) {
    grew = false;
    for (const side of ['below', 'above'] as const) {
      if (side === 'above' && lineCut) continue;
      const index = side === 'below' ? from - 1 : to + 1;
      const row = rows[index];
      if (row === undefined || bytes + jsonBytes(row) + 1 > OLDER_PAGE_BYTES) continue;
      bytes += jsonBytes(row) + 1;
      if (side === 'below') from = index;
      else to = index;
      grew = true;
    }
  }
  const first = masked[from]?.version;
  const last = masked[to]?.version;
  return {
    ok: true,
    value: {
      rows: rows.slice(from, to + 1),
      hit: hitId,
      first: cursorOf(first as TailVersion),
      last: cursorOf(last as TailVersion),
      below: from > 0 ? 'more' : below,
      above: lineCut || to < rows.length - 1 ? 'more' : above,
      head,
    },
  };
}
