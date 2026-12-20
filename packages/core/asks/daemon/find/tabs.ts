import type { RedactionScope } from '@ferretry/kernel/contract';
import { AskQueryError, type AskTab } from '../../contract/v2/index.ts';
import type { AsksStorePort } from '../lib/store/ports.ts';
import { decodeTabParts, planTabChunk, planTabFrom, TAB_CHUNK_BYTES } from './plans.ts';

/**
 * A page of tabs, sized by the BYTES sent (masked, JSON-escaped), whatever the text in them.
 *
 * - A tab that fits in the room the page has left is one row; one that does not waits for the next page (it starts there);
 *   so a tab that fits a page is never split.
 * - A tab longer than a whole page is served as PARTS, one row per part, each at most the page's bytes, in order, each
 *   carrying its `offset` into the masked body. A reader joins them back. No tab is unreadable and none goes over the cap:
 *   200,000 control characters (1.2 MB of JSON) are several pages, not a permanent `too-large`.
 * - The body is read in chunks of {@link TAB_CHUNK_BYTES} bytes, decoded once after they are joined (so a statement never goes over the worker's cap), joined,
 *   MASKED WHOLE, and only then cut: a vault value that crosses a cut is still masked. A vault that changes between two
 *   pages of one tab can move the cut; the part is still masked, it may just start a few characters off.
 * - Cost: every page of a tab re-reads and re-masks that tab's WHOLE body (the cut is found in the masked text), so a walk of
 *   a tab of N pages is O(N x body); it is bounded by the 200,000-character cap on a tab.
 * - The body is masked through the scope's `textAsync`: the real Vault's synchronous `text` THROWS above 64 KiB, and a tab is
 *   up to 200,000 characters. A scope without `textAsync` has an unbounded `text` (the contract says so), so that is used
 *   whole. The body is never masked in chunks: a chunk boundary could cut a vault value in two and leak both halves.
 */
export interface TabReads {
  readonly store: Pick<AsksStorePort, 'one'>;
  readonly scope: RedactionScope;
  /** The most JSON bytes of rows one page carries. */
  readonly pageBytes: number;
}

/** Where a walk of tabs stands: the tab (by its `ord`, the first at or after it) and the UTF-16 offset into its masked body. */
interface TabPosition {
  readonly ord: number;
  readonly at: number;
}

const START: TabPosition = { ord: -1, at: 0 };

const encodeTabCursor = (position: TabPosition): string =>
  Buffer.from(JSON.stringify({ o: position.ord, c: position.at })).toString('base64url');

/** The position a cursor names, or a refusal: a cursor that is not from a tabs read. */
const decodeTabCursor = (cursor: string | undefined): TabPosition => {
  if (cursor === undefined) return START;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown; c?: unknown };
    if (Number.isInteger(parsed.o) && Number.isInteger(parsed.c) && (parsed.c as number) >= 0)
      return { ord: parsed.o as number, at: parsed.c as number };
  } catch {
    // Falls through to the refusal.
  }
  throw new AskQueryError('that cursor is not from this read: re-read the first page');
};

/** The JSON bytes of one code point inside a string (quotes and escapes counted); a lone surrogate is a six-byte escape. */
const codePointBytes = (code: number): number => {
  if (code === 0x22 || code === 0x5c) return 2;
  if (code < 0x20) return code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code < 0x10000 ? 3 : 4;
};

/** The end of the longest run of `text` from `from` whose JSON string body takes at most `room` bytes (always at least one code point). */
const cutAt = (text: string, from: number, room: number): number => {
  let bytes = 0;
  let index = from;
  while (index < text.length) {
    const code = text.codePointAt(index) as number;
    const take = codePointBytes(code);
    if (bytes + take > room && index > from) break;
    bytes += take;
    index += code > 0xffff ? 2 : 1;
  }
  return index;
};

/** The JSON bytes of `text` as a string's body (what {@link cutAt} counts). */
const bodyBytes = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;

/** `text` of any size, masked: the scope's sliced `textAsync` when it has one (the real Vault's `text` refuses above 64 KiB), else its unbounded `text`. */
const maskLong = async (scope: RedactionScope, text: string): Promise<string> =>
  scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/** One tab's whole body, read as bytes in chunks that each fit a statement and decoded once (`length` is in bytes). */
async function bodyOf(store: TabReads['store'], id: number, ord: number, length: number): Promise<string> {
  const parts: string[] = [];
  for (let from = 1; from <= length; from += TAB_CHUNK_BYTES)
    parts.push((await store.one<{ part: string }>(planTabChunk(id, ord, from, TAB_CHUNK_BYTES)))?.part ?? '');
  return decodeTabParts(parts);
}

export async function readTabs(
  reads: TabReads,
  id: number,
  limit: number,
  cursor: string | undefined,
): Promise<{ rows: AskTab[]; next: string | null }> {
  const { store, scope, pageBytes } = reads;
  const rows: AskTab[] = [];
  let position = decodeTabCursor(cursor);
  let bytes = 0;
  while (rows.length < limit) {
    const head = await store.one<{ tab: string; ord: number; len: number }>(planTabFrom(id, position.ord));
    if (head === undefined) return { rows, next: null };
    const name = scope.text(head.tab);
    const resumed = head.ord === position.ord ? position.at : 0;
    const body = await maskLong(scope, await bodyOf(store, id, head.ord, head.len));
    const rest = resumed === 0 ? body : body.slice(resumed);
    // The row's own bytes beyond the text: its keys, the tab's name, the quotes and the offset.
    const frame = Buffer.byteLength(
      JSON.stringify({ tab: name, body: '', ...(resumed === 0 ? {} : { offset: resumed }) }),
    );
    const room = pageBytes - bytes - frame;
    if (bodyBytes(rest) <= room) {
      rows.push({ tab: name, body: rest, ...(resumed === 0 ? {} : { offset: resumed }) });
      bytes += frame + bodyBytes(rest);
      position = { ord: head.ord + 1, at: 0 };
      continue;
    }
    // It does not fit what the page has left: a tab that would fit a page of its own starts the next one.
    if (rows.length > 0) return { rows, next: encodeTabCursor({ ord: head.ord, at: resumed }) };
    const end = cutAt(rest, 0, room);
    rows.push({ tab: name, body: rest.slice(0, end), ...(resumed === 0 ? {} : { offset: resumed }) });
    return { rows, next: encodeTabCursor({ ord: head.ord, at: resumed + end }) };
  }
  const more = await store.one(planTabFrom(id, position.ord));
  return { rows, next: more === undefined ? null : encodeTabCursor(position) };
}
