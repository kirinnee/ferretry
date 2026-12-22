/**
 * The Unified Conversation as a chat's ROWS (FT-14): one row per record id, and a `gap` row, in its place, where the
 * tail says records are missing. A gap is a row rather than a side statement so that it keeps its position, and so that a
 * device which takes a fresh page still sees the hole. Pure.
 */
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';

/**
 * A row is at most this many bytes of JSON. One rule for the live change and the reset page, so a row reads the same either
 * way; and small enough that a row of nothing but quotes, escaped again when carried, still fits one sync frame. A reset page
 * is cut to the room `snapshot` is given, never to a number held here: a row alone larger than that room is clipped to it.
 */
export const ROW_MAX_BYTES = 16 * 1024;

/**
 * The tail's own mark for missing records is the record's ID, made by the tail alone: `gap:<reason>:<digest>` on a `turn` record.
 * The reason is read from it, never from the record's words (the words may be a sentence, e.g. "the end of the earlier transcript
 * could not be read"). When something stands in for what is missing the words are `gap:<reason>:<record id>`, which says only that.
 */
const GAP_ID = /^gap:(reconnect|too-large|source-rotated):[^:]+$/su;

export type ConversationRow = { readonly [key: string]: JsonValue };

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

export const jsonBytes = (value: JsonValue): number => utf8Bytes(JSON.stringify(value));

function gapRow(record: TailRecord): ConversationRow | undefined {
  if (record.kind !== 'turn') return undefined;
  const reason = GAP_ID.exec(record.recordId)?.[1];
  if (reason === undefined) return undefined;
  const filledBy =
    record.text?.startsWith(`gap:${reason}:`) === true ? record.text.slice(`gap:${reason}:`.length) : undefined;
  return {
    id: record.recordId,
    version: { ...record.version },
    kind: 'gap',
    reason,
    ...(filledBy === undefined || filledBy === '' ? {} : { filledBy }),
  };
}

/** A row over the bound keeps the start of its words and says it was `clipped`; the whole of it is read by a request. */
function bounded(row: ConversationRow, text: string | undefined, maxBytes: number): ConversationRow {
  if (text === undefined || jsonBytes(row) <= maxBytes) return row;
  let kept = text;
  let clipped: ConversationRow = { ...row, clipped: true };
  while (kept.length > 0 && jsonBytes(clipped) > maxBytes) {
    // Shrink by the share that is over, and never leave half of a surrogate pair at the end.
    kept = kept.slice(0, Math.floor((kept.length * maxBytes) / jsonBytes(clipped))).replace(/[\uD800-\uDBFF]$/u, '');
    clipped = {
      ...clipped,
      text: kept,
      ...(typeof row.omitted === 'number' ? { omitted: row.omitted + utf8Bytes(text) - utf8Bytes(kept) } : {}),
    };
  }
  return clipped;
}

/** The start of a result, bounded in UTF-8 bytes without splitting a code point. */
function resultPreview(text: string): string {
  const bytes = new TextEncoder().encode(text.slice(0, 2_048));
  let end = Math.min(bytes.length, 2_048);
  while (end > 0 && (bytes[end] ?? 0) >> 6 === 2) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/** A result keeps a 2 KiB preview; `omitted` counts the remaining bytes, read in full on opening. */
export function rowOf(record: TailRecord, maxBytes: number = ROW_MAX_BYTES): ConversationRow {
  const gap = gapRow(record);
  if (gap !== undefined) return gap;
  const result = record.kind === 'tool-result';
  const text = result && record.text !== undefined ? resultPreview(record.text) : record.text;
  const omitted = result && record.text !== undefined ? utf8Bytes(record.text) - utf8Bytes(text ?? '') : 0;
  const row: ConversationRow = {
    id: record.recordId,
    version: { ...record.version },
    kind: record.kind,
    ...(text === undefined ? {} : { text }),
    ...(omitted > 0 ? { omitted } : {}),
    ...(record.tool === undefined ? {} : { tool: { name: record.tool.name, id: record.tool.id } }),
    ...(record.at === undefined ? {} : { at: record.at }),
    // The row contract: what the line is besides its words. `clippedFrom` is how long the whole text was before the tail shortened it; `clipped` below is only this row's own bound.
    ...(record.by === undefined ? {} : { by: record.by }),
    ...(record.source === undefined ? {} : { source: { ...record.source } }),
    ...(record.clipped === undefined ? {} : { clippedFrom: record.clipped }),
    ...(record.images === undefined ? {} : { images: [...record.images] }),
    ...(record.failed === undefined ? {} : { failed: record.failed }),
    ...(record.app === undefined ? {} : { app: structuredClone(record.app) as unknown as ConversationRow }),
  };
  return bounded(row, text, maxBytes);
}

export interface ConversationPage {
  /** Oldest first. */
  readonly rows: readonly ConversationRow[];
  /** Every record given is in the page. */
  readonly whole: boolean;
}

/** The newest rows of `records` that fit `maxBytes` of JSON, one per record id (the first sighting keeps the place). */
export function pageOf(records: readonly TailRecord[], maxBytes: number): ConversationPage {
  const seen = new Set<string>();
  const unique = records.filter(record => {
    if (seen.has(record.recordId)) return false;
    seen.add(record.recordId);
    return true;
  });
  const rows: ConversationRow[] = [];
  // The list's brackets; every row after the first also costs its comma.
  let bytes = 2;
  for (const record of unique.reverse()) {
    const row = rowOf(record, Math.min(ROW_MAX_BYTES, maxBytes - 2));
    bytes += jsonBytes(row) + (rows.length === 0 ? 0 : 1);
    if (bytes > maxBytes) return { rows, whole: false };
    rows.unshift(row);
  }
  return { rows, whole: true };
}
