/**
 * "STARTED BY <name>" under a helper's title (owner, 22 Dec: "auto ferrets should be able to see their parents too"): a link
 * to the ferret that started this one, and for an auto ferret the word "Auto" first, so a reader knows at once that nobody
 * typed to it. Presentational: the header panel reads the parent and builds the address.
 */

import { RouteLink } from '../../ui.ts';

export function StartedBy({
  auto,
  name,
  href,
}: {
  /** The ferret runs on its own (an auto ferret), so the line says so. */
  readonly auto: boolean;
  /** What the parent is called: its title. */
  readonly name: string;
  /** Where the parent's chat is. */
  readonly href: string;
}) {
  return (
    <span className="fy-ferret-startedby" data-ferret-started-by="">
      {auto ? <b className="fy-ferret-startedby__auto">Auto ferret</b> : null}
      <span>started by </span>
      <RouteLink className="fy-ferret-startedby__link" data-ferret-started-by-link="" to={href}>
        {name}
      </RouteLink>
    </span>
  );
}
