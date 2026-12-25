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

/**
 * "WORKS ALONE: ASKS THROUGH FERRETRY" beside the title of an Auto ferret nobody's ferret started (an Auto ferret a person made, or one
 * a program started): it cannot type to the person, it asks through Ferretry, and the person may still write to it in its chat. One quiet
 * line in the same place and look as {@link StartedBy}; on a phone (`compact`) the short form, with the whole words as its tooltip.
 */
export const WORKS_ALONE_WORDS = 'Works alone: asks through Ferretry';

export function WorksAlone({ compact = false }: { readonly compact?: boolean }) {
  if (compact)
    return (
      <span className="fy-ferret-startedby" data-compact="" data-ferret-works-alone="" title={WORKS_ALONE_WORDS}>
        Works alone
      </span>
    );
  return (
    <span className="fy-ferret-startedby" data-ferret-works-alone="" title={WORKS_ALONE_WORDS}>
      {WORKS_ALONE_WORDS}
    </span>
  );
}
