/**
 * THE PARTS A COMPUTER'S FIRST PAGE IS DRAWN WITH (`home.css`). The page owns the places; the plugins own the facts and draw them
 * with these, so a login, a check and an update read as one page. Each part says one thing. None of them reads anything.
 */
import { plainWords } from '@ferretry/std';
import { type ReactNode, useLayoutEffect } from 'react';
import { RouteLink } from '../ui/route-link.tsx';
import { type NeedTone, useNeedLine } from './needs-board.tsx';
import './home.css';

/** A card with its title, how many (when that matters) and at most one link to the whole story. */
export function HomeCard({
  title,
  count,
  link,
  children,
}: {
  readonly title: string;
  readonly count?: number;
  readonly link?: { readonly label: string; readonly to: string };
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="fy-home-card">
      <div className="fy-hm__head">
        <h2 className="fy-hm__title">
          {title}
          {count === undefined || count === 0 ? null : <span className="fy-hm__count">{count}</span>}
        </h2>
        {link === undefined ? null : (
          <RouteLink className="fy-hm__link" to={link.to}>
            {link.label}
          </RouteLink>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * A line is a WHOLE ROW on a phone (home.css, J15) when its only action just OPENS something: exactly one real button or link, not disabled or
 * busy, and not marked as one that ACTS (`data-need-acts`: "Try again", or `data-install-dismiss`: a touch while scrolling must never do
 * that). Decided here once, so the stylesheet has one short place to look: `.fy-need[data-whole-row]`.
 */
const opensOnly = (row: HTMLElement): boolean => {
  const actions = row.querySelector(':scope > .fy-need__act')?.children;
  const only = actions?.length === 1 ? actions[0] : undefined;
  return (
    only !== undefined &&
    only.matches('button, a') &&
    !only.matches(':disabled, [aria-disabled="true"], [aria-busy="true"], [data-need-acts], [data-install-dismiss]')
  );
};

/** Words on one line hold no marks; what a caller drew stays as it is. */
const oneLine = (said: ReactNode): ReactNode => (typeof said === 'string' ? plainWords(said) : said);

/** One thing that needs the person: what, why in plain words, and its own button. */
export function NeedLine({
  tone,
  icon,
  title,
  why,
  keep = false,
  children,
}: {
  readonly tone: NeedTone;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  /** Absent when there is nothing to add to the title (a notice whose words only repeat it). */
  readonly why?: ReactNode;
  /** Never folded away on a busy day: a device the person may not know. */
  readonly keep?: boolean;
  /** The button (or two) that settles it; absent where something else on the page does. */
  readonly children?: ReactNode;
}) {
  const { ref, hidden } = useNeedLine(tone, keep);
  // After every render: the button may have become busy or disabled.
  useLayoutEffect(() => {
    const row = ref.current;
    if (row === null) return;
    if (opensOnly(row)) row.setAttribute('data-whole-row', '');
    else row.removeAttribute('data-whole-row');
  });
  return (
    <div className="fy-need" data-tone={tone} hidden={hidden} ref={ref}>
      <span aria-hidden="true" className="fy-need__icon">
        {icon}
      </span>
      <span className="fy-need__words">
        <span className="fy-need__title">{oneLine(title)}</span>
        {why === undefined ? null : <span className="fy-need__why">{oneLine(why)}</span>}
      </span>
      {children === undefined ? null : <span className="fy-need__act">{children}</span>}
    </div>
  );
}

/** One fact of the quiet line at the foot: a dot, a few words, and the page that says more. */
export function QuietFact({
  tone = 'ok',
  to,
  children,
}: {
  /** `off`: neither good nor wrong, the person switched it off. Its dot has no colour. */
  readonly tone?: 'ok' | 'warn' | 'off';
  readonly to: string;
  readonly children: ReactNode;
}) {
  return (
    <RouteLink className="fy-quiet" data-tone={tone} to={to}>
      <span aria-hidden="true" className="fy-quiet__dot" />
      <span>{children}</span>
    </RouteLink>
  );
}

/** Three or four short facts side by side: a word and a figure each. */
export function FactRow({
  facts,
}: {
  readonly facts: readonly { readonly label: string; readonly value: string; readonly tone?: 'warn' }[];
}) {
  return (
    <dl className="fy-facts">
      {facts.map(fact => (
        <div data-tone={fact.tone} key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Seven days as small bars, today last and strongest. The numbers are in each bar's own words. */
export function WeekBars({
  days,
}: {
  readonly days: readonly {
    readonly key: string;
    readonly letter: string;
    readonly value: number;
    readonly words: string;
  }[];
}) {
  const most = Math.max(...days.map(day => day.value), 0);
  return (
    <div className="fy-week">
      {days.map((day, index) => (
        <span
          className="fy-week__day"
          data-today={index === days.length - 1 ? '' : undefined}
          key={day.key}
          title={day.words}
        >
          <span
            aria-label={day.words}
            className="fy-week__bar"
            role="img"
            style={{ height: `${String(most === 0 ? 0 : Math.round((day.value / most) * 100))}%` }}
          />
          <span aria-hidden="true">{day.letter}</span>
        </span>
      ))}
    </div>
  );
}
