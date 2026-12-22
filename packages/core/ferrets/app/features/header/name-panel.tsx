/**
 * `ferret.toolbar` › `name` — what this ferret IS: its task title, alone. The callsign is in the header's Info (and the
 * tooltip). Presentational over one ferret record; the bar around it is the host's.
 */

import type { ReactNode } from 'react';
import type { FerretSummary } from '../../../contract/index.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';

export function FerretName({
  ferret,
  startedBy,
}: {
  readonly ferret: FerretSummary;
  readonly compact: boolean;
  /** The line that links to the ferret that started this one; absent for a ferret nobody started or whose parent cannot be read. */
  readonly startedBy?: ReactNode;
}) {
  const { title } = ferretTitles(ferret);
  const name = displayCallsign(ferret.name) || ferret.id;
  return (
    <div className="fy-ferret-name" data-ferret-name="" title={title === name ? name : `${title} — ${name}`}>
      <h1 className="fy-ferret-name__title">{title}</h1>
      {startedBy}
    </div>
  );
}
