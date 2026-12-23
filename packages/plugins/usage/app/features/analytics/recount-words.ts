/**
 * "NOT COUNTED AGAIN YET": after an update the index counts its stored sessions again in the background, newest first. Until a session
 * is counted again its OLD figures (for a Claude session too high) stand in every total. The daemon says how many
 * sessions of the asked period are such (`scope.countedOldWay`); this is the one line that says so. It promises no factor (about 1.8 times was measured on ONE conversation). Pure and total.
 *
 * Absent from a daemon is "not reported", never 0: a machine that does not say is not counted as having none, so the line says "at
 * least" when it names a number and some machine is silent, and says nothing at all when no machine reported any (or all reported 0).
 */

/** One machine's count for the period; `undefined` when it does not say. */
export type RecountReport = number | undefined;

export function recountLine(reports: readonly RecountReport[]): string | null {
  const said = reports.filter((report): report is number => report !== undefined);
  const total = said.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  const one = total === 1;
  const silent = said.length < reports.length;
  return `${silent ? 'At least ' : ''}${String(total)} ${one ? 'session is' : 'sessions are'} not counted again yet: ${
    one ? 'its old number is in here and is' : 'their old numbers are in here and are'
  } too high for Claude.`;
}
