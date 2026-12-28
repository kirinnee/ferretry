/**
 * THE AGENDA'S WAY IN FROM A NAVIGATION COLUMN (`shell.navPanels['needs-you']`, S4): which ferrets wait on the owner is this
 * half's fact, so the part that says it is this half's, and the shell draws it under the nav entries.
 *
 * - {@link NeedsYouGroup}: the column form: every ferret with an ask on the owner's turn, newest first. A ROW IS ONLY A WAY IN:
 *   it says what was asked and how many, and opens the ask page at the oldest. Nothing on a row answers or clears anything.
 * - {@link NeedsYouRail}: the rail form (`useNavForm`): one dot-badged icon per ferret, the same way in.
 *
 * Only the newest items of a machine are read here. A machine with more behind them has one more row, into its Agenda, and the number in the
 * heading is a floor (`3+`): nobody is left out in silence.
 */

import { Ellipsis, Inbox } from 'lucide-react';
import { agendaWords, UnreadBadge } from '../../components/unread-badge.tsx';
import type { NeedsYouFerret } from '../../lib/needs-you-rows.ts';
import { countLabel } from '../../lib/places.ts';
import { RouteLink } from '../../shell.ts';

export interface NeedsYouRow extends NeedsYouFerret {
  readonly daemonId: string;
  /** The ferret's name as the list says it. */
  readonly name: string;
  /** Names the machine on the row. Absent on a single machine's list, where the heading says it. */
  readonly machine?: string;
  /** Where a tap goes: the oldest ask's own page. */
  readonly to: string;
}

/** A machine with more waiting items than were read: the way into its Agenda. */
export type NeedsYouMore = Pick<NeedsYouRow, 'daemonId' | 'machine' | 'to'>;

interface NeedsYouProps {
  readonly rows: readonly NeedsYouRow[];
  readonly more?: readonly NeedsYouMore[];
  readonly isActive: (row: NeedsYouRow) => boolean;
  readonly onNavigate: (to: string) => void;
}

const rowKey = (row: NeedsYouRow): string => `${row.daemonId}:${row.ferret}`;
const MORE = 'More in the Agenda';

export function NeedsYouGroup({ rows, more = [], isActive, onNavigate }: NeedsYouProps) {
  if (rows.length === 0 && more.length === 0) return null;
  return (
    <section aria-label="Needs you" className="fy-sbar__group fy-sbar__needs" data-sbar-needs-you-group="">
      <h2 className="fy-sbar__project">
        <span className="truncate">Needs you</span>
        {rows.length === 0 ? null : <span className="fy-sbar__count">{countLabel(rows.length, more.length > 0)}</span>}
      </h2>
      <ul>
        {rows.map(row => (
          <li key={rowKey(row)}>
            <RouteLink
              aria-current={isActive(row) ? 'page' : undefined}
              className="fy-sbar__row"
              data-sbar-needs-you={row.ferret}
              onNavigate={onNavigate}
              to={row.to}
            >
              <span className="fy-sbar__name truncate">{row.name}</span>
              <span className="fy-sbar__ask truncate">! {row.ask}</span>
              {row.machine === undefined ? null : <span className="fy-sbar__machine">{row.machine}</span>}
              <UnreadBadge count={row.count} />
            </RouteLink>
          </li>
        ))}
        {more.map(({ daemonId, machine, to }) => (
          <li key={daemonId}>
            <RouteLink className="fy-sbar__row" data-sbar-needs-more="" onNavigate={onNavigate} to={to}>
              <span className="fy-sbar__name truncate">{MORE}</span>
              {machine === undefined ? null : <span className="fy-sbar__machine">{machine}</span>}
            </RouteLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The narrow rail's form of the group: an icon per ferret with the count as a dot, and nothing when none waits. */
export function NeedsYouRail({ rows, more = [], isActive, onNavigate }: NeedsYouProps) {
  if (rows.length === 0 && more.length === 0) return null;
  return (
    <section aria-label="Needs you" className="fy-sbar__needs-rail" data-sbar-needs-you-rail="">
      <ul>
        {rows.map(row => {
          const label = `${row.name} — ${agendaWords(row.count)}`;
          return (
            <li key={rowKey(row)}>
              <RouteLink
                aria-current={isActive(row) ? 'page' : undefined}
                aria-label={label}
                className="fy-sbar__icon"
                data-sbar-needs-you={row.ferret}
                onNavigate={onNavigate}
                title={label}
                to={row.to}
              >
                <Inbox aria-hidden="true" size={16} />
                <UnreadBadge announce={false} className="fy-unread-badge--dot" count={row.count} />
              </RouteLink>
            </li>
          );
        })}
        {more.map(({ daemonId, machine, to }) => {
          const label = machine === undefined ? MORE : `${MORE}: ${machine}`;
          return (
            <li key={daemonId}>
              <RouteLink
                aria-label={label}
                className="fy-sbar__icon"
                data-sbar-needs-more=""
                onNavigate={onNavigate}
                title={label}
                to={to}
              >
                <Ellipsis aria-hidden="true" size={16} />
              </RouteLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
