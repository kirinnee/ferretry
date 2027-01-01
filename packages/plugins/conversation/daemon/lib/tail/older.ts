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
 * measured on the FINAL answer, its envelope included, and the answer is never masked again. The budget bounds the COMPLETE
 * projected row (tool, source, app and the rest), not only its words: a row that cannot fit stands as a compact row of the
 * same id, `shortened: true`, so a page is never empty-with-more and a cursor always rests on a row that was given.
 */
import type {
  TailAfterView,
  TailAroundPlace,
  TailAroundView,
  TailBefore,
  TailOlderFailure,
  TailOlderResult,
  TailPageView,
  TailRecord,
  TailRecordView,
  TailSearchQuery,
  TailSearchView,
  TailVersion,
} from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { replyHitParts } from '../../../contract/reply-line.ts';
import { quietVoiceText } from '../../../contract/voice-markers.ts';
import { searchPattern } from '../../../contract/search-pattern.ts';
import { maskedValue } from '../../seams/masked-body.ts';
import { type ConversationRow, jsonBytes, ROW_MAX_BYTES, rowOf } from './rows.ts';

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
  /**
   * How many LEADING characters of a text could be the END of a secret whose start a cut took away (the part after a cut of the log's
   * own head-and-tail shortening). Absent: nothing can be said, and the whole part after such a cut is not shown.
   */
  readonly leadingHeld?: (text: string) => number;
}

/** The log's own mark between the head and the tail of a text it shortened (the writer's format). */
const CUT = '\n…\n';

/** The mark at the end of a tool's text that its harness's record shortened: the text goes on, and nobody here knows how. */
const GOES_ON = '…[truncated]';

/** The longest tail of a stored text that is asked about: more than any secret is long, and under the redaction's own limit. */
const HELD_WINDOW = 32 * 1024;

/** How many trailing characters of a text that the log shortened are held back: where it ends a secret may have been cut off. */
function heldOf(text: string, masks: StoredMasks): number {
  if (masks.heldBack === undefined) return text.length;
  return Math.min(text.length, masks.heldBack(text.length > HELD_WINDOW ? text.slice(-HELD_WINDOW) : text));
}

/** How many leading characters of a part that follows a cut are held back: where a secret may have been cut off at its start. */
function leadingOf(text: string, masks: StoredMasks): number {
  if (masks.leadingHeld === undefined) return text.length;
  return Math.min(text.length, masks.leadingHeld(text.length > HELD_WINDOW ? text.slice(0, HELD_WINDOW) : text));
}

/** Whether a complete secret lies across `at` of `text`: masking the two sides apart is not masking the whole. */
async function straddles(text: string, at: number, whole: string, masks: StoredMasks): Promise<boolean> {
  return (await masks.text(text.slice(0, at))) + (await masks.text(text.slice(at))) !== whole;
}

/**
 * `text[from, to)` masked, the secrets found on the WHOLE of `text` and the slice taken afterwards: a bound that would fall inside a
 * complete secret moves INWARDS (the end back, the start forward, so the slice only ever gets smaller: the safe direction), so a secret
 * is masked whole or hidden whole, never cut open.
 */
async function maskedWithin(text: string, from: number, to: number, masks: StoredMasks): Promise<string> {
  if (from >= to) return '';
  const whole = await masks.text(text);
  let last = to;
  for (let step = 1; last > from && (await straddles(text, last, whole, masks)); step *= 2)
    last = Math.max(from, last - step);
  let first = from;
  for (let step = 1; first < last && (await straddles(text, first, whole, masks)); step *= 2)
    first = Math.min(last, first + step);
  return await masks.text(
    text
      .slice(first, last)
      .replace(/^[\uDC00-\uDFFF]/u, '')
      .replace(/[\uD800-\uDBFF]$/u, ''),
  );
}

/**
 * A stored text with every secret masked. The log's own cut (`clipped`) can fall inside a secret, which no mask can then match, so a
 * text it shortened loses what could be the start of a secret before each cut and what could be the end of one after it: the end of
 * every part (the held-back tail) and the start of every part that follows a cut (the head-and-tail format). So does one that says
 * at its end that it goes on.
 */
async function maskedText(text: string, shortened: boolean, masks: StoredMasks): Promise<string> {
  const mark = text.endsWith(GOES_ON) ? GOES_ON : '';
  if (!shortened && mark === '') return await masks.text(text);
  const parts: string[] = [];
  const whole = text.slice(0, text.length - mark.length);
  const pieces = shortened ? whole.split(CUT) : [whole];
  for (const [index, part] of pieces.entries()) {
    const from = index === 0 ? 0 : leadingOf(part, masks);
    parts.push(await maskedWithin(part, from, part.length - heldOf(part, masks), masks));
  }
  return parts.join(CUT) + mark;
}

/** A stored record with every word masked, the text included (see {@link maskedText}). */
async function maskedRecord(record: TailRecord, masks: StoredMasks): Promise<TailRecord> {
  const { text, ...rest } = record;
  const words = (await maskedValue(rest, masks.text)) as Omit<TailRecord, 'text'>;
  if (text === undefined) return words as TailRecord;
  return { ...words, text: await maskedText(text, record.clipped !== undefined, masks) };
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

/** What a compact row keeps of a tool's name and id: enough to tell the call apart, never the room metadata took. */
const COMPACT_TOOL_CHARS = 80;
/** The room a compact row leaves for the `shortened` mark. */
const SHORTENED_MARK = '"shortened":true,'.length;

/**
 * The compact row of a record that cannot fit whole: the SAME id, kind, time and place, the words cut to what is left, the tool
 * named in short, and `shortened: true`; the app, the pictures and the rest of the metadata are left off. It is read from the stored
 * record, so its version (the cursor) is the record's own.
 */
function compactRow(record: TailRecord, cap: number): ConversationRow {
  const { tool, app: _app, images: _images, ...bare } = record;
  const short =
    tool === undefined
      ? {}
      : { tool: { name: tool.name.slice(0, COMPACT_TOOL_CHARS), id: tool.id.slice(0, COMPACT_TOOL_CHARS) } };
  const row = { ...rowOf({ ...bare, ...short }, cap - SHORTENED_MARK), shortened: true };
  // Last resort (a place or an id that is itself over the cap): the row's identity and nothing else.
  return jsonBytes(row) <= cap ? row : { id: record.recordId.slice(0, 512), kind: record.kind, shortened: true };
}

/**
 * ONE row of the answer, the COMPLETE projection (words, tool, source, app, pictures) inside `cap` bytes of JSON: the row as the page
 * gives it when it fits, else its compact row. So one row always fits an empty answer, and a cursor can rest on it.
 */
function rowFitting(record: TailRecord, cap: number): ConversationRow {
  const row = rowOf(record, cap);
  return jsonBytes(row) <= cap ? row : compactRow(record, cap);
}

/** The most one row of a page weighs: the row bound, and never more than an answer has room for after its envelope. */
const roomOf = (envelope: number): number => Math.min(ROW_MAX_BYTES, OLDER_PAGE_BYTES - envelope - 1);

export interface OlderDeps {
  readonly after: (ferret: string, after: TailBefore, max: number) => Promise<TailOlderResult<TailAfterView>>;
  readonly around: (
    ferret: string,
    place: TailAroundPlace,
    before: number,
    after: number,
  ) => Promise<TailOlderResult<TailAroundView>>;
  readonly search: (ferret: string, query: TailSearchQuery) => Promise<TailOlderResult<TailSearchView>>;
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

/** Up to the budget of rows from the NEWEST side of `records`, oldest first, one row per record id (the first sighting keeps the place). */
function fromNewest(
  records: readonly TailRecord[],
  envelope: number,
): { readonly rows: ConversationRow[]; readonly kept: TailRecord[]; readonly whole: boolean } {
  const seen = new Set<string>();
  const unique = records.filter(record => {
    if (seen.has(record.recordId)) return false;
    seen.add(record.recordId);
    return true;
  });
  const rows: ConversationRow[] = [];
  const kept: TailRecord[] = [];
  let bytes = envelope;
  for (const record of unique.reverse()) {
    const row = rowFitting(record, roomOf(envelope));
    bytes += jsonBytes(row) + (rows.length === 0 ? 0 : 1);
    if (bytes > OLDER_PAGE_BYTES) return { rows, kept, whole: false };
    rows.unshift(row);
    kept.unshift(record);
  }
  return { rows, kept, whole: true };
}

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
  const { rows, kept, whole } = fromNewest(records, envelope);
  const oldest = kept[0]?.version;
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
  // The row's own fields all pass (`rowOf`); only the words are not bounded by the row's bound. Metadata that alone takes more than
  // half the cap stands as the compact row (shortened), so the words always have room and the answer always fits.
  const whole = rowOf({ ...masked, text: undefined });
  const row =
    jsonBytes({ row: whole }) <= WHOLE_RECORD_BYTES / 2
      ? whole
      : compactRow({ ...masked, text: undefined }, WHOLE_RECORD_BYTES / 2);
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
    const row = rowFitting(record, roomOf(envelope));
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

/**
 * What came after a row, for somebody who wants the LAST of it: the rows after it when one page holds them all, and the newest page
 * of the log when it does not, or when the log does not hold that row any more. One way there and back instead of two, and nothing
 * new is nothing sent. The newest page says `below` and the other one `above`: so a reader knows which it got.
 */
export async function newestAfterOf(
  deps: OlderDeps,
  ferret: string,
  query: AfterQuery,
  masks: StoredMasks,
): Promise<OlderResult<AfterRows | OlderRows>> {
  const next = await afterOf(deps, ferret, query, masks);
  if (next.ok ? next.value.above === 'head' : next.why !== 'unknown-row') return next;
  return await olderOf(deps, ferret, { max: query.max }, masks);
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

export type AroundQuery = (
  | {
      readonly identity: string;
      /** Where the line STARTS in its file, as a fork answers it. */
      readonly offset: number;
    }
  | {
      /** One record by its id, as a search hit answers it. */
      readonly recordId: string;
    }
) & {
  readonly before: number;
  readonly after: number;
};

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
  const place: TailAroundPlace =
    'recordId' in query ? { recordId: query.recordId } : { identity: query.identity, offset: query.offset };
  const answer = await deps.around(ferret, place, query.before, query.after);
  if (!answer.ok) return answer;
  const { hit, below, above, head } = answer.value;
  const { records } = answer.value;
  const masked = await maskedRecords(records, masks);
  const hitId = await masks.text(hit);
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
  const rows = masked.map(record => rowFitting(record, roomOf(envelope)));
  let from = at;
  let to = at;
  let bytes = envelope + jsonBytes(rows[at] as ConversationRow);
  // The line at the place: asked by a place, it is that place; asked by a record, it is the line the record itself came from.
  const line = 'recordId' in query ? records[at]?.source : { identity: query.identity, offset: query.offset };
  // The rest of the line at the place: its rows come with the hit, in order, while they fit.
  let lineCut = false;
  for (let index = at + 1; line !== undefined && index < records.length; index += 1) {
    const source = records[index]?.source;
    if (source === undefined || source.identity !== line.identity || source.offset !== line.offset) break;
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

/** Which rows of the chat a search looks through: the person's words, the agent's, or both; and whether tool calls and results count. */
export type SearchWho = 'me' | 'agent' | 'all';

export interface SearchQuery {
  /** The words: a substring, case-insensitive. */
  readonly q: string;
  readonly who: SearchWho;
  readonly tools: boolean;
  /** Where to start: the `more` of an earlier answer. */
  readonly before?: TailVersion;
}

/** One place the words were found: the row's id and version, and about {@link SNIPPET_CHARS} characters of its MASKED words around the first match. */
interface SearchHit {
  readonly recordId: string;
  readonly version: TailVersion;
  readonly kind: TailRecord['kind'];
  readonly snippet: string;
  readonly at?: string;
}

export interface SearchRows {
  readonly v: 1;
  readonly ferret: string;
  /** Newest first. */
  readonly hits: readonly SearchHit[];
  /** `<epoch>.<seq>`: where the next page starts (send it as `before`); `null`: the start of the log (or what retention kept) was reached. */
  readonly more: string | null;
  /** How many rows were looked through to answer. */
  readonly scanned: number;
}

/** About how many characters of a row's words a hit shows around the first match. */
export const SNIPPET_CHARS = 160;
/** The most host looks one request follows while it has no hit: each is a bounded read (see the Tail log's search), so this bounds the cost too. */
export const SEARCH_LOOKS = 6;

const KINDS_OF: Readonly<Record<SearchWho, readonly ('user' | 'assistant-text')[]>> = {
  me: ['user'],
  agent: ['assistant-text'],
  all: ['user', 'assistant-text'],
};

/**
 * A mask as the read-time redaction writes it: a run of `*` as long as the secret (4 to 512 of them), or a `[secret:NAME]` marker. A
 * snippet's edge never falls inside one, so a mask is shown whole or not at all.
 */
const MARKER = /\[secret:[^\]\n]*\]|\*{4,512}/gu;

/** The runs of markers in `text`, as `[from, to)`: markers that touch (two secrets side by side) are ONE run, so no edge falls between them. */
function markerRuns(text: string): readonly (readonly [number, number])[] {
  const runs: [number, number][] = [];
  for (const found of text.matchAll(MARKER)) {
    const from = found.index;
    const to = from + found[0].length;
    const last = runs.at(-1);
    if (last !== undefined && last[1] === from) last[1] = to;
    else runs.push([from, to]);
  }
  return runs;
}

/** Moves `edge` out of any run of markers it falls inside or between (`towards` -1: to the run's start, 1: to its end), and off the middle of a surrogate pair. */
function clear(text: string, edge: number, towards: -1 | 1): number {
  let at = edge;
  for (const [from, to] of markerRuns(text)) {
    if (at > from && at < to) at = towards === -1 ? from : to;
  }
  const code = text.charCodeAt(at);
  if (at > 0 && at < text.length && code >= 0xdc00 && code <= 0xdfff) at += towards === -1 ? -1 : 1;
  return at;
}

/**
 * About {@link SNIPPET_CHARS} characters of MASKED `text` around the match at `at` (`length` long): cut on code points, never inside a
 * secret's marker, and with an ellipsis where it was cut. A match longer than the budget is shown whole.
 */
export function snippetOf(text: string, at: number, length: number): string {
  const spare = Math.max(0, SNIPPET_CHARS - length);
  const from = clear(text, Math.max(0, at - Math.floor(spare / 3)), -1);
  const to = clear(text, Math.min(text.length, Math.max(at + length, from + SNIPPET_CHARS)), 1);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

/**
 * What a hit in the OWNER's message shows. A reply to an agenda item is long (the item's question and all its choices stand in it for the ferret):
 * a match in the words the person typed is shown from those words, and a match only in the question or a choice is still found, shown as that line
 * with the item's title before it, so it is never read as the person's own words. Any other message is cut around the match, as it always was.
 */
function ownerSnippet(words: string, found: RegExpExecArray, pattern: RegExp): string {
  const reply = replyHitParts(words, found.index);
  if (reply === undefined) return snippetOf(words, found.index, found[0].length);
  const typed = pattern.exec(reply.words);
  if (typed !== null) return snippetOf(reply.words, typed.index, typed[0].length);
  const start = found.index === 0 ? 0 : words.lastIndexOf('\n', found.index - 1) + 1;
  const end = words.indexOf('\n', found.index);
  const line = words.slice(start, end === -1 ? words.length : end);
  const at = found.index - start;
  const cut = snippetOf(line, at, Math.min(found[0].length, line.length - at));
  return reply.title === '' ? cut : `${reply.title}: ${cut}`;
}

/**
 * Search the chat on the Tail's log. The host narrows rows with a cheap text test on what is STORED; this masks each candidate with the
 * secrets known NOW (the way the chat's own rows are masked) and only then decides: a row is a hit only if the words are in the
 * MASKED text, so searching for a secret's value finds nothing, and no snippet holds one.
 */
// read-scoped: none — masks every candidate row through maskedRecord before it matches or builds a snippet, so no unmasked text is read or shown
export async function searchOf(
  deps: OlderDeps,
  ferret: string,
  query: SearchQuery,
  masks: StoredMasks,
): Promise<OlderResult<SearchRows>> {
  const kinds = [...KINDS_OF[query.who], ...(query.tools ? (['tool-call', 'tool-result'] as const) : [])];
  const pattern = searchPattern(query.q);
  const hits: SearchHit[] = [];
  let before = query.before;
  let scanned = 0;
  let more: string | null = null;
  for (let look = 0; look < SEARCH_LOOKS; look += 1) {
    const answer = await deps.search(ferret, { text: query.q, kinds, before });
    if (!answer.ok) return answer;
    scanned += answer.value.scanned;
    for (const record of answer.value.records) {
      const masked = await maskedRecord(record, masks);
      // A person's spoken turn is searched and quoted as its words: a voice marker is typed, never text a match lands in.
      const words = masked.text === undefined || masked.kind !== 'user' ? masked.text : quietVoiceText(masked.text);
      const found = words === undefined ? null : pattern.exec(words);
      if (found === null || words === undefined) continue;
      hits.push({
        recordId: masked.recordId,
        version: { epoch: masked.version.epoch, seq: masked.version.seq },
        kind: masked.kind,
        snippet:
          masked.kind === 'user' ? ownerSnippet(words, found, pattern) : snippetOf(words, found.index, found[0].length),
        ...(masked.at === undefined ? {} : { at: masked.at }),
      });
    }
    const next = answer.value.more;
    more = next === null ? null : cursorOf(next);
    // A look with no hit (the host's test keeps rows the mask then clears) goes on below, a few looks at most.
    if (hits.length > 0 || next === null) break;
    before = next;
  }
  return { ok: true, value: { v: 1, ferret, hits, more, scanned } };
}
