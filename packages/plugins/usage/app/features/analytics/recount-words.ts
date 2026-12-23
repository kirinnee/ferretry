/**
 * "ABOUT THESE NUMBERS": what the daemon says about sessions whose figures in a total are not the ones this build would count.
 *
 * - NOT COUNTED AGAIN YET. After an update the index counts its stored sessions again in the background, newest first. Until a
 *   session is counted again its OLD figures stand in every total, too high for Claude (`scope.countedOldWay`). No factor is
 *   promised: about 1.8 times was measured on ONE conversation.
 * - KEEPS ITS OLD PRICE. A session whose conversation can no longer be read keeps the figures and the price it was stored with; a
 *   stored number is never dropped because its source is gone (`scope.keepsOldPrice`).
 *
 * A count that a daemon does not send is "not reported", never 0: a machine that does not say is not counted as having none, so a
 * line says "At least" when it names a number and some machine is silent, and there is no line when no machine reported any (or all
 * reported 0). Pure and total.
 */

/** One machine's count for the period; `undefined` when it does not say. */
export type RecountReport = number | undefined;

/** What the machines said, added up: the number, and whether some machine did not say. */
export interface CountedReports {
  readonly total: number;
  readonly silent: boolean;
}

export const addReports = (reports: readonly RecountReport[]): CountedReports => {
  const said = reports.filter((report): report is number => report !== undefined);
  return { total: said.reduce((sum, count) => sum + count, 0), silent: said.length < reports.length };
};

const atLeast = (counted: CountedReports): string => (counted.silent ? 'At least ' : '');

export function recountLine(reports: readonly RecountReport[]): string | null {
  const counted = addReports(reports);
  if (counted.total === 0) return null;
  const one = counted.total === 1;
  return `${atLeast(counted)}${String(counted.total)} ${one ? 'session is' : 'sessions are'} not counted again yet: ${
    one ? 'its old number is in here and is' : 'their old numbers are in here and are'
  } too high for Claude.`;
}

export function keepsOldPriceLine(reports: readonly RecountReport[]): string | null {
  const counted = addReports(reports);
  if (counted.total === 0) return null;
  const one = counted.total === 1;
  return `${atLeast(counted)}${String(counted.total)} ${one ? 'session keeps its' : 'sessions keep their'} old price: ${
    one ? 'its' : 'their'
  } conversation cannot be read, or the model has no price now.`;
}

/** "3 sessions are counted at least: part of their figures is not known." (the floor the totals then carry as "at least"). */
export function atLeastLine(reports: readonly RecountReport[]): string | null {
  const counted = addReports(reports);
  if (counted.total === 0) return null;
  const one = counted.total === 1;
  return `${atLeast(counted)}${String(counted.total)} ${one ? 'session is' : 'sessions are'} counted at least: part of ${
    one ? 'its figures is' : 'their figures is'
  } not known.`;
}

/** What the closed "About these numbers" says in its heading: the counts, short. `null` when there is nothing to say. */
export function notesSummary(parts: {
  readonly recount: readonly RecountReport[];
  readonly keeps: readonly RecountReport[];
  readonly floor: readonly RecountReport[];
  readonly justEnded: number;
}): string | null {
  const recount = addReports(parts.recount);
  const keeps = addReports(parts.keeps);
  const floor = addReports(parts.floor);
  const least = (counted: CountedReports): string => (counted.silent ? 'at least ' : '');
  const words = [
    ...(recount.total > 0 ? [`${least(recount)}${String(recount.total)} not counted again yet`] : []),
    ...(keeps.total > 0
      ? [`${least(keeps)}${String(keeps.total)} ${keeps.total === 1 ? 'keeps' : 'keep'} an old price`]
      : []),
    ...(floor.total > 0 ? [`${least(floor)}${String(floor.total)} counted at least`] : []),
    ...(parts.justEnded > 0 ? [`${String(parts.justEnded)} just ended`] : []),
  ];
  if (words.length === 0) return null;
  const first = words[0]!;
  return [`${first.charAt(0).toUpperCase()}${first.slice(1)}`, ...words.slice(1)].join(' · ');
}
