/**
 * THE AGENDA'S WAY IN FROM A NAVIGATION COLUMN (`shell.navPanels['needs-you']`, S4): which ferrets wait on the owner is this
 * half's fact, so the part that says it is this half's, and the shell draws it under the nav entries.
 *
 * - {@link NeedsYouGroup}: the column form: every ferret with an ask on the owner's turn, newest first. A ROW IS ONLY A WAY IN:
 *   it says what was asked and how many, and opens the ask page at the oldest. Nothing on a row answers or clears anything.
 * - {@link NeedsYouRail}: the rail form (`useNavForm`): one dot-badged icon per ferret, the same way in.
 */

import { Inbox } from 'lucide-react';
import { agendaWords, UnreadBadge } from '../../components/unread-badge.tsx';
import type { NeedsYouFerret } from '../../lib/needs-you-rows.ts';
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

interface NeedsYouProps {
  readonly rows: readonly NeedsYouRow[];
  readonly isActive: (row: NeedsYouRow) => boolean;
  readonly onNavigate: (to: string) => void;
}

const rowKey = (row: NeedsYouRow): string => `${row.daemonId}:${row.ferret}`;

export function NeedsYouGroup({ rows, isActive, onNavigate }: NeedsYouProps) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Needs you" className="fy-sbar__group fy-sbar__needs" data-sbar-needs-you-group="">
      <h2 className="fy-sbar__project">
        <span className="truncate">Needs you</span>
        <span className="fy-sbar__count">{rows.length}</span>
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
      </ul>
    </section>
  );
}

/** The narrow rail's form of the group: an icon per ferret with the count as a dot, and nothing when none waits. */
export function NeedsYouRail({ rows, isActive, onNavigate }: NeedsYouProps) {
  if (rows.length === 0) return null;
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
      </ul>
    </section>
  );
}
