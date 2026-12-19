/**
 * A keyset page that adapts to the worker's read limit (Work wiring E1). A page of 51 rows is not always one answer the
 * worker will give: legacy rows may weigh up to their per-field limits and Work rows more than they did, so a mixed page
 * can pass the 1 MiB read cap. The reader never makes a row smaller; it asks for fewer at a time.
 *
 * `gatherRows` reads `wanted` rows in as few statements as the cap allows: the whole page first, and on a `too-large`
 * answer it halves the batch (down to one row) and carries on from the last row it holds, so the rows, their order and the
 * outer page size are exactly what one big statement would have answered. A single row that is still too large is the
 * worker's own refusal, and it comes back unchanged.
 */
import type { DbResult } from '@ferretry/kernel/worker-db';

export const gatherRows = async <Row, Cursor>(options: {
  /** How many rows the page needs (the page size plus the one that tells whether another follows). */
  readonly wanted: number;
  /** The keyset position the page starts after, `undefined` for the first page. */
  readonly start: Cursor | undefined;
  /** One statement: up to `limit` rows after `after`, in the page's order. */
  readonly read: (after: Cursor | undefined, limit: number) => Promise<DbResult<readonly Row[]>>;
  /** The keyset position a row stands at. */
  readonly cursorOf: (row: Row) => Cursor;
}): Promise<DbResult<readonly Row[]>> => {
  const rows: Row[] = [];
  let after = options.start;
  let size = options.wanted;
  while (rows.length < options.wanted) {
    const ask = Math.min(size, options.wanted - rows.length);
    const answer = await options.read(after, ask);
    if (!answer.ok) {
      if (answer.error.kind === 'too-large' && ask > 1) {
        size = Math.max(1, Math.floor(ask / 2));
        continue;
      }
      return answer;
    }
    rows.push(...answer.value);
    const last = answer.value.at(-1);
    // A short answer is the end of the index; so is an empty one.
    if (last === undefined || answer.value.length < ask) break;
    after = options.cursorOf(last);
  }
  return { ok: true, value: rows };
};
