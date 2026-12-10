/**
 * A Find's cursor: opaque to a client, bound to the query that made it, so a cursor from another lane or another filter
 * is refused (`invalid`) instead of silently paging the wrong rows.
 *
 * The text is base64url of `{ s: <the query's signature>, k: <where the page after starts> }`: a few hundred bytes at
 * most (the wire caps it at 512).
 */
import { BoardError } from '../lib/board/index.ts';
import type { FindQuery } from '../../contract/index.ts';

/** What makes two Finds the same listing: the scope and every filter that changes which tasks are in it. */
const signatureOf = (query: FindQuery): string =>
  [
    query.project ?? '',
    query.lane ?? '',
    query.parent ?? '',
    (query.ferrets ?? []).join(','),
    query.ferret ?? '',
    query.state,
    query.kind ?? '',
    query.prState ?? '',
    query.activity ?? '',
    query.visibility ?? '',
  ].join('|');

const toText = (bytes: string): string => btoa(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromText = (text: string): string => atob(text.replaceAll('-', '+').replaceAll('_', '/'));
const utf8 = (text: string): string => String.fromCharCode(...new TextEncoder().encode(text));
const unutf8 = (bytes: string): string => new TextDecoder().decode(Uint8Array.from(bytes, char => char.charCodeAt(0)));

/** The cursor of the page that starts after `key`. */
export const encodeCursor = (query: FindQuery, key: unknown): string =>
  toText(utf8(JSON.stringify({ s: signatureOf(query), k: key })));

const REFUSED = 'the cursor is not one this listing issued; start from the first page';

/** The key a cursor names, or `undefined` for no cursor. A cursor for another listing, or none we issued, is the caller's mistake. */
export const decodeCursor = (query: FindQuery, text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(unutf8(fromText(text)));
  } catch {
    throw new BoardError('invalid', REFUSED);
  }
  const record = parsed as { s?: unknown; k?: unknown } | null;
  if (record === null || typeof record !== 'object' || record.s !== signatureOf(query) || record.k === undefined)
    throw new BoardError('invalid', REFUSED);
  return record.k;
};
