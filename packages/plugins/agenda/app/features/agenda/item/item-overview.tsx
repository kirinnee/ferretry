/**
 * THE LINES OVER THE TABS OF AN ITEM (owner, 28 Dec 2026: "it should show overview (at most 3 items ...) to be at the top for overview, so content immeidately
 * comes afterwards"). The ferret picks them; each is a short label and one short line. Words only: nothing here is pressed.
 */
import type { OverviewLine } from '@ferretry/core-asks/contract/v2';
import { WorkProse } from '../../../shell.ts';
import './item-overview.css';

export function ItemOverview({ id, lines }: { readonly id: string; readonly lines: readonly OverviewLine[] }) {
  if (lines.length === 0) return null;
  return (
    <dl className="fy-item-overview" data-item-overview="">
      {lines.map(({ label, text }) => (
        <div className="fy-item-overview__line" key={label}>
          <dt>{label}</dt>
          <dd>
            <WorkProse docKey={`agenda:${id}:overview:${label}`} text={text} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
