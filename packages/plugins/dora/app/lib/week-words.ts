/** What a row of the last weeks says. Pure and total. */
import type { Week } from '../../contract/index.ts';
import { lengthText } from './words.ts';

const day = (at: string): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** `Last 7 days`, then `Dec 15 to Dec 22`, on the reader's own clock. */
export const weekTitle = (week: Pick<Week, 'from' | 'to'>, back: number): string =>
  back === 0 ? 'Last 7 days' : `${day(week.from)} to ${day(week.to)}`;

/** Under a bar: the day the week ended, the month over the day (a phone has 44 dots for it). */
export const weekEnd = (week: Pick<Week, 'to'>, back: number): string =>
  back === 0 ? 'Today' : day(week.to).replace(' ', '\n');

/** Over a bar, where there is room for five letters: `45m`, `5h`, `1.2d`, `12d`. */
export function shortLength(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${String(Math.max(1, minutes))}m`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${String(hours)}h`;
  const days = ms / 86_400_000;
  return `${days < 9.95 ? String(Number(days.toFixed(1))) : String(Math.round(days))}d`;
}

/** The weeks worth a row: up to the oldest one in which something was finished, and the newest always. */
export const weeksShown = <W extends Pick<Week, 'finished'>>(weeks: readonly W[]): readonly W[] =>
  weeks.slice(0, Math.max(1, weeks.findLastIndex(({ finished }) => finished > 0) + 1));

/** How long they took: the one itself, else the middle one. */
export const medianText = (count: number, ms: number): string =>
  count === 1 ? `in ${lengthText(ms)}` : `half of them within ${lengthText(ms)}`;

/** The facts under the main line, each a sentence; a week with nothing in it has none. */
export function weekFacts(
  week: Pick<Week, 'finished' | 'approved' | 'cameBack' | 'repairs' | 'repairMedianMs'>,
): readonly string[] {
  const { finished, approved, cameBack, repairs, repairMedianMs } = week;
  if (finished === 0) return [];
  return [
    finished === 1 && approved === 1
      ? 'Your yes is recorded.'
      : approved === finished
        ? 'Your yes is recorded for all of them.'
        : `Your yes is recorded for ${String(approved)}.`,
    cameBack === 0
      ? `${finished === 1 ? 'It never' : 'None'} came back after it was built.`
      : `${String(cameBack)} came back after it was built.`,
    ...(repairMedianMs === null
      ? []
      : [`${String(repairs)} ${repairs === 1 ? 'repair' : 'repairs'}, ${medianText(repairs, repairMedianMs)}.`]),
  ];
}
