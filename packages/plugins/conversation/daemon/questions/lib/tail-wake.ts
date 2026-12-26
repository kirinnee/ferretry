/** The tools that ask a person a question: a Tail row that calls one wakes the question watch. */
const QUESTION_TOOL = /^(askuserquestion|request_user_input)$/iu;

/** The part of a Tail row the wake reads. */
export interface WakeRow {
  readonly version: { readonly epoch: number; readonly seq: number };
  readonly kind: string;
  readonly tool?: { readonly name: string };
}

/** A row's version as the short text the watch remembers. */
export const versionKey = (version: WakeRow['version']): string => `${version.epoch}:${version.seq}`;

/** Why a look is due: a row calls a question tool (`asks`), or the Tail moved in a way it cannot be told from (`moved`). */
export type Wake = 'asks' | 'moved';

/**
 * Whether a look is due now, against `since` (the newest row the last look began with):
 * - `asks`: a row AFTER `since` calls a question tool (every row after it is looked through, not only the last);
 * - `moved`: the Tail holds a row where it held none, or `since` has left the window (a slid or rebuilt window says nothing
 *   of what came in between): one look, no more;
 * - nothing: a new row of chatter, a result or a turn wakes nothing.
 */
export function tailWakes(rows: readonly WakeRow[], since: string | undefined): Wake | undefined {
  if (since === undefined) return rows.length > 0 ? 'moved' : undefined;
  const newest = rows.at(-1);
  if (newest === undefined || versionKey(newest.version) === since) return undefined;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i] as WakeRow;
    if (versionKey(row.version) === since) return undefined;
    if (row.kind === 'tool-call' && row.tool !== undefined && QUESTION_TOOL.test(row.tool.name)) return 'asks';
  }
  return 'moved';
}
