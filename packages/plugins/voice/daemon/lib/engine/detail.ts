/**
 * The raw reason behind a plain sentence. What an engine said when it would not start (a library name, a path, an operating-system
 * message) is never a line a person reads: the line says what runs or what to do, and these words ride beside it as `detail` for the
 * (i) and the log. Shared by the speech engine and the reply voice, which tell the same story about their native and built-in engines.
 */

/** The longest `detail` the wire carries (the schema's own limit); the log keeps the whole reason. */
const DETAIL_LIMIT = 600;

/** A reason cut to what the wire carries. */
export const capped = (reason: string): string => reason.slice(0, DETAIL_LIMIT);

/** The `detail` of a runtime or a failure: the reasons that were found, one sentence each, or nothing when there are none. */
export function detailOf(reasons: readonly (string | undefined)[]): { detail?: string } {
  const found = reasons.filter((reason): reason is string => reason !== undefined && reason !== '');
  if (found.length === 0) return {};
  return { detail: capped(found.map(reason => (/[.!?]$/u.test(reason) ? reason : `${reason}.`)).join(' ')) };
}
