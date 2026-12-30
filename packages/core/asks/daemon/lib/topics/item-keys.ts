/**
 * WHAT AN ITEM KNOWS OF THE ITEMS JOINED WITH IT, in the NEWEST `ask_versions` row's content beside `tidy` and `closed` (no table, no column: an
 * older build ignores the keys). Every version written after carries them on.
 *
 *   joinedFrom  the numbers of the items that closed into this one (each says so itself, in its own `tidy` fact: this is only where to look)
 *   beside      on an item that stayed OPEN: the item it was joined with, who did it, when, and the topic it stood on before
 *   besideFrom  the numbers of the items that name this one in `beside`
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import type { Plan } from '../store/queries.ts';

const KEYS = ['joinedFrom', 'beside', 'besideFrom'] as const;
type ItemKey = (typeof KEYS)[number];

/** An open item that names another: it was joined with it and still waits for the owner. */
export interface Beside {
  readonly into: number;
  /** `owner`, or the ferret that did it. */
  readonly by: string;
  readonly byName: string;
  readonly why?: string;
  readonly at: string;
  readonly until: string;
  /** The topic it stood on before and the one it was moved to; absent when it was not moved. */
  readonly topic?: { readonly was: number; readonly set: number };
}

interface ItemKeys {
  readonly joinedFrom: readonly number[];
  readonly beside: Beside | undefined;
  readonly besideFrom: readonly number[];
}

const newest = '(SELECT max(v) FROM ask_versions WHERE ask_id = ?)';

/** Copies the keys from the version before onto the one just written (nothing when there is none). `->` gives JSON text for every kind of value. */
export const carryItemKeys = (id: number, version: number): Statement[] =>
  KEYS.map(key => {
    const before = `(SELECT p.content_json -> '$.${key}' FROM ask_versions p
                  WHERE p.ask_id = ? AND p.v < ? AND json_valid(p.content_json) ORDER BY p.v DESC LIMIT 1)`;
    return {
      sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.${key}', json(${before}))
          WHERE ask_id = ? AND v = ? AND ${before} IS NOT NULL`,
      params: [id, version, id, version, id, version],
    };
  });

/** Writes one key into the newest words row; an empty list or `undefined` takes it out, so the row reads as before it was ever written. */
export const writeItemKey = (id: number, key: ItemKey, value: readonly number[] | Beside | undefined): Statement =>
  value === undefined || (Array.isArray(value) && value.length === 0)
    ? {
        sql: `UPDATE ask_versions SET content_json = json_remove(content_json, '$.${key}')
              WHERE ask_id = ? AND v = ${newest} AND json_valid(content_json)`,
        params: [id, id],
        expectChanges: 1,
      }
    : {
        sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.${key}', json(?))
              WHERE ask_id = ? AND v = ${newest} AND json_valid(content_json)`,
        params: [JSON.stringify(value), id, id],
        expectChanges: 1,
      };

interface KeysDb {
  readonly joined: string | null;
  readonly beside: string | null;
  readonly beside_from: string | null;
}

/** Only the keys: an item's words may weigh hundreds of thousands of characters. */
export const planItemKeys = (id: number): Plan => ({
  sql: `SELECT content_json -> '$.joinedFrom' AS joined, content_json -> '$.beside' AS beside, content_json -> '$.besideFrom' AS beside_from
        FROM ask_versions WHERE ask_id = ? AND json_valid(content_json) ORDER BY v DESC LIMIT 1`,
  params: [id],
});

/** `->` gives JSON text, or nothing. */
const parsed = (text: string | null | undefined): unknown => JSON.parse(text ?? 'null');
const numbers = (text: string | null | undefined): readonly number[] => {
  const list = parsed(text);
  return Array.isArray(list) ? list.filter((item): item is number => Number.isInteger(item)) : [];
};

/** The keys as a read found them; a wrong shape counts as none. */
export function itemKeysOf(row: unknown): ItemKeys {
  const found = row as Partial<KeysDb> | undefined;
  const beside = parsed(found?.beside) as Partial<Beside> | null | undefined;
  const shaped =
    beside !== null &&
    typeof beside === 'object' &&
    Number.isInteger(beside.into) &&
    typeof beside.by === 'string' &&
    typeof beside.byName === 'string' &&
    typeof beside.at === 'string' &&
    typeof beside.until === 'string';
  return {
    joinedFrom: numbers(found?.joined),
    beside: shaped ? (beside as Beside) : undefined,
    besideFrom: numbers(found?.beside_from),
  };
}

/**
 * The items joined since `since`, newest first: what the lines with Undo look at. The mark and not the time an item ended: one the owner answered
 * ended long before it was joined. Only the marked rows are walked (`ask_objects_verify`).
 */
export const planJoinedItems = (since: string, limit: number, ferret?: string): Plan => ({
  sql: `SELECT a.id AS id, a.version AS version, a.state AS state, a.title AS title, a.closed_at AS closed_at,
               (SELECT json_extract(v.content_json, '$.tidy') FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1) AS tidy
          FROM ask_objects o INDEXED BY ask_objects_verify CROSS JOIN asks a ON a.id = o.ask_id
         WHERE o.verify_pending IS NOT NULL AND o.verify_pending >= ? AND o.verify_pending < 'joined;' AND a.kind = 'agenda' AND a.state = 'archived'${ferret === undefined ? '' : ' AND a.from_ferret = ?'}
         ORDER BY o.verify_pending DESC, a.id DESC LIMIT ?`,
  params: [`joined:${since}`, ...(ferret === undefined ? [] : [ferret]), limit],
});
