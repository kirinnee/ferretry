/** LAST REPORTED: what each ferret last said, newest first. A line is the daemon's one-line cut (100 characters); "Open chat" has the rest. */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { FEED_LIMIT, heldBack, reportsOf, toneOf } from '../../lib/pack-model.ts';
import { relativeTime } from '../../ui.ts';
import { ModelName, StateDot } from './pack-parts.tsx';

type Member = PackRow | PackSelfRow;

export function LastReported({ members, nowMs }: { readonly members: readonly Member[]; readonly nowMs: number }) {
  const reports = reportsOf(members);
  const shown = reports.slice(0, FEED_LIMIT);
  const note = heldBack(shown.length, reports.length, 'reports');
  if (reports.length === 0)
    return (
      <p className="fy-pk-empty" data-pack-feed="">
        No ferret in this pack has reported yet. A note on its task, or a message to the lead of this pack, appears here
        as soon as it is written.
      </p>
    );
  return (
    <div className="fy-pk-feed" data-pack-feed="">
      <ul>
        {shown.map(member => (
          <li data-needs={toneOf(member) === 'needs' ? '' : undefined} key={member.id}>
            <div className="fy-pk-feed-h">
              <StateDot member={member} />
              <b className="fy-pk-name" title={member.name}>
                {member.name}
              </b>
              <ModelName model={member.model} />
              <time className="fy-pk-when" dateTime={member.last.at}>
                {relativeTime(member.last.at, nowMs)}
              </time>
            </div>
            <p>{member.last.text}</p>
          </li>
        ))}
      </ul>
      {note === undefined ? null : <p className="fy-pk-note">{note}. Open a ferret's chat to read what it said.</p>}
    </div>
  );
}
