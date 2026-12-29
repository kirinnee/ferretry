/** What a row of the last weeks says. Pure and total. */
import type { Week } from '../../contract/index.ts';
import { lengthText } from './words.ts';

const day = (at: string): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** `Last 7 days`, then `Dec 15 to Dec 22`, on the reader's own clock. */
export const weekTitle = (week: Pick<Week, 'from' | 'to'>, back: number): string =>
  back === 0 ? 'Last 7 days' : `${day(week.from)} to ${day(week.to)}`;

/** The facts under the main line, each a sentence; a week with nothing in it has none. */
export function weekFacts(
  week: Pick<Week, 'finished' | 'approved' | 'cameBack' | 'repairs' | 'repairMedianMs'>,
): readonly string[] {
  const { finished, approved, cameBack, repairs, repairMedianMs } = week;
  if (finished === 0) return [];
  return [
    approved === finished ? 'Your yes is recorded for all of them.' : `Your yes is recorded for ${String(approved)}.`,
    cameBack === 0 ? 'None came back after it was built.' : `${String(cameBack)} came back after it was built.`,
    ...(repairMedianMs === null
      ? []
      : [
          repairs === 1
            ? `1 repair, in ${lengthText(repairMedianMs)}.`
            : `${String(repairs)} repairs, half of them within ${lengthText(repairMedianMs)}.`,
        ]),
  ];
}
