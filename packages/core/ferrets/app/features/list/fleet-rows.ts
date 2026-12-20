/**
 * THE FLEET DOCUMENT, READ BY THE LIST: `fleet:rows` (Device Sync) is an object of ferret id → one lean row (the contract's
 * `FleetRow`, which also says what a left-out value means), a window over the live ferrets. This file proves the document
 * before anything draws from it (parse, don't validate) and says what it cannot say.
 *
 * NEVER BLANK. A row that does not parse is skipped and counted; a document that is not an object is `undefined`, and the
 * caller keeps what it drew and treats the link as lost. The list is never emptied by a bad frame.
 */

import { FerretIdSchema, FleetRowSchema, fromFleetRow, type ListedFerret } from '../../../contract/index.ts';

/** The fleet document as the list reads it. */
export interface FleetRead {
  /** The rows that parsed, in the document's own order. */
  readonly ferrets: readonly ListedFerret[];
  /** How many rows did not parse and are not drawn. */
  readonly skipped: number;
}

/**
 * The ferrets a `fleet:rows` document holds, or `undefined` when the document is not one (an object of rows) or none of its
 * rows can be read (an empty object is an empty fleet; a full one that parses to nothing is not).
 */
export function readFleet(document: unknown): FleetRead | undefined {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return undefined;
  const ferrets: ListedFerret[] = [];
  let skipped = 0;
  for (const [key, raw] of Object.entries(document)) {
    const id = FerretIdSchema.safeParse(key);
    const row = FleetRowSchema.safeParse(raw);
    if (!id.success || !row.success) skipped += 1;
    else ferrets.push(fromFleetRow(id.data, row.data));
  }
  // Rows that ALL fail to parse are a document this page cannot read, not an empty fleet: nothing to draw from, say so.
  if (ferrets.length === 0 && skipped > 0) return undefined;
  return { ferrets, skipped };
}

/**
 * WHETHER THE WINDOW HOLDS EVERY RUNNING FERRET. The daemon ranks live ferrets before stopped ones, so a document that
 * is cut (`more`) and holds at least one stopped ferret has room for every live one. One that is cut and holds none may
 * have left a running ferret out: the list must not draw it as the whole list (a running ferret may never be missing).
 */
export const holdsEveryLive = (ferrets: readonly ListedFerret[], more: boolean): boolean =>
  !more || ferrets.some(ferret => ferret.state === 'stopped');

/**
 * The rows as they were drawn, with the SAME object kept for every row whose values did not change: a row that is the same
 * object draws nothing again (`sameRow`), so one change in a list of three hundred draws one row.
 */
export function stableRows(before: readonly ListedFerret[], after: readonly ListedFerret[]): readonly ListedFerret[] {
  const known = new Map(before.map(ferret => [ferret.id, ferret] as const));
  const next = after.map(ferret => {
    const old = known.get(ferret.id);
    return old !== undefined && JSON.stringify(old) === JSON.stringify(ferret) ? old : ferret;
  });
  return next.length === before.length && next.every((ferret, at) => ferret === before[at]) ? before : next;
}
