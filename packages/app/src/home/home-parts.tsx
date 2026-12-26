/**
 * THE PARTS A COMPUTER'S FIRST PAGE IS DRAWN WITH (`home.css`). The page owns the places; the plugins own the facts and draw them
 * with these, so a login, a check and an update read as one page. Each part says one thing. None of them reads anything.
 */
import type { ReactNode } from 'react';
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
  /** The button (or two) that settles it. */
  readonly children: ReactNode;
}) {
  const { ref, hidden } = useNeedLine(tone, keep);
  return (
    <div className="fy-need" data-tone={tone} hidden={hidden} ref={ref}>
      <span aria-hidden="true" className="fy-need__icon">
        {icon}
      </span>
      <span className="fy-need__words">
        <span className="fy-need__title">{title}</span>
        {why === undefined ? null : <span className="fy-need__why">{why}</span>}
      </span>
      <span className="fy-need__act">{children}</span>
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
