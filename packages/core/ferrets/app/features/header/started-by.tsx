/**
 * "STARTED BY <name>" beside a helper's title (owner, 22 Dec: "auto ferrets should be able to see their parents too"): a link
 * to the ferret that started this one, and for an auto ferret the words "Auto ferret" first, so a reader knows at once that nobody
 * typed to it. Presentational: the header panel reads the parent and builds the address.
 *
 * It can SHRINK: the title next to it is the one thing the bar is for, so the line gives way (its link ends in an ellipsis) before the
 * title does. On a phone (`compact`) it is the short form — an arrow and the parent's title; the words are its label and tooltip.
 */

import { RouteLink } from '../../ui.ts';

export function StartedBy({
  auto,
  name,
  href,
  compact = false,
}: {
  /** The ferret runs on its own (an auto ferret), so the line says so. */
  readonly auto: boolean;
  /** What the parent is called: its title. */
  readonly name: string;
  /** Where the parent's chat is. */
  readonly href: string;
  /** A phone's slim bar: the short form. */
  readonly compact?: boolean;
}) {
  const words = `${auto ? 'Auto ferret, started' : 'Started'} by ${name}`;
  if (compact)
    return (
      <span className="fy-ferret-startedby" data-compact="" data-ferret-started-by="">
        <span aria-hidden="true">↑</span>
        <RouteLink
          aria-label={words}
          className="fy-ferret-startedby__link"
          data-ferret-started-by-link=""
          title={words}
          to={href}
        >
          {name}
        </RouteLink>
      </span>
    );
  return (
    <span className="fy-ferret-startedby" data-ferret-started-by="">
      {auto ? <b className="fy-ferret-startedby__auto">Auto ferret</b> : null}
      <span>started by </span>
      <RouteLink className="fy-ferret-startedby__link" data-ferret-started-by-link="" title={words} to={href}>
        {name}
      </RouteLink>
    </span>
  );
}
