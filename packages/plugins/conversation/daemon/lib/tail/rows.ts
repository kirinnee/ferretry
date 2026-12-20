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

/** The tail's own mark for missing records: `gap:<reason>`, then `:<record id>` when something stands in for them. */
const GAP = /^gap:(reconnect|too-large|source-rotated)(?::(.+))?$/su;

export type ConversationRow = { readonly [key: string]: JsonValue };

export const jsonBytes = (value: JsonValue): number => new TextEncoder().encode(JSON.stringify(value)).length;

function gapRow(record: TailRecord): ConversationRow | undefined {
  if (record.kind !== 'turn' || !record.recordId.startsWith('gap:')) return undefined;
  const found = GAP.exec(record.text ?? '');
  if (found === null) return undefined;
  const [, reason = '', filledBy] = found;
  return { id: record.recordId, kind: 'gap', reason, ...(filledBy === undefined ? {} : { filledBy }) };
}

/** A row over the bound keeps the start of its words and says it was `clipped`; the whole of it is read by a request. */
function bounded(row: ConversationRow, text: string | undefined, maxBytes: number): ConversationRow {
  if (text === undefined || jsonBytes(row) <= maxBytes) return row;
  let kept = text;
  let clipped: ConversationRow = { ...row, clipped: true };
  while (kept.length > 0 && jsonBytes(clipped) > maxBytes) {
    // Shrink by the share that is over, and never leave half of a surrogate pair at the end.
    kept = kept.slice(0, Math.floor((kept.length * maxBytes) / jsonBytes(clipped))).replace(/[\uD800-\uDBFF]$/u, '');
    clipped = { ...clipped, text: kept };
  }
  return clipped;
}

export function rowOf(record: TailRecord, maxBytes: number = ROW_MAX_BYTES): ConversationRow {
  const gap = gapRow(record);
  if (gap !== undefined) return gap;
  const row: ConversationRow = {
    id: record.recordId,
    kind: record.kind,
    ...(record.text === undefined ? {} : { text: record.text }),
    ...(record.tool === undefined ? {} : { tool: { name: record.tool.name, id: record.tool.id } }),
    ...(record.at === undefined ? {} : { at: record.at }),
  };
  return bounded(row, record.text, maxBytes);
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
