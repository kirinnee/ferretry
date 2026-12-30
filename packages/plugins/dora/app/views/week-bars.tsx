/**
 * THE WEEKS SIDE BY SIDE, over the list of the last weeks: how many were finished and how long half of them took at most, the oldest week left.
 * A press leads to the week's own row.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { Week } from '../../contract/index.ts';
import { medianText, shortLength, weekEnd, weekTitle } from '../lib/week-words.ts';

function Bar({ value, most, text }: { readonly value: number; readonly most: number; readonly text: string }) {
  const share = most === 0 ? 0 : value / most;
  return (
    <span className="fy-weekbars__bar" style={{ '--share': share } as CSSProperties}>
      {text}
    </span>
  );
}

const words = (week: Week, back: number): string =>
  `${weekTitle(week, back)}: ${
    week.medianMs === null
      ? 'nothing was finished'
      : `${String(week.finished)} finished, ${medianText(week.finished, week.medianMs)}`
  }`;

export function WeekBars({
  weeks,
  onOpen,
}: {
  /** The newest first, as the list has them. */
  readonly weeks: readonly Week[];
  readonly onOpen: (back: number) => void;
}): ReactNode {
  // One week has nothing to be compared with.
  if (weeks.length < 2) return null;
  const finished = Math.max(...weeks.map(week => week.finished));
  const longest = Math.max(...weeks.map(week => week.medianMs ?? 0));
  return (
    <nav aria-label="Compare the weeks" className="fy-weekbars">
      <p>Finished</p>
      <p>Half of them within</p>
      {weeks
        .map((week, back) => (
          <button aria-label={words(week, back)} key={week.to} onClick={() => onOpen(back)} type="button">
            <Bar most={finished} text={String(week.finished)} value={week.finished} />
            <Bar
              most={longest}
              text={week.medianMs === null ? '–' : shortLength(week.medianMs)}
              value={week.medianMs ?? 0}
            />
            <span>{weekEnd(week, back)}</span>
          </button>
        ))
        .reverse()}
    </nav>
  );
}
