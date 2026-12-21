/**
 * STATE CHANGES: who started, opened a PR, merged, went to its prompt or finished, newest first, each at the time ITS OWN source
 * gave (`GET …/pack/events`). Under it, "Right now": what is true of a ferret today but has no time of its own — a failing check,
 * a question waiting on you — said as a present-tense line with no time, never as an event.
 */
import type { PackEvent, PackEvents, PackStatus } from '../../../contract/index.ts';
import { heldBack, LOG_LIMIT, sinceWords } from '../../lib/pack-model.ts';

const TONE: Readonly<Record<PackEvent['kind'], string>> = {
  started: 'working',
  ended: 'done',
  'pr-opened': 'idle',
  merged: 'done',
  idle: 'idle',
};
const STATUS_TONE: Readonly<Record<PackStatus['kind'], string>> = {
  asked: 'needs',
  'ci-failing': 'failed',
  'pr-open': 'idle',
  'pr-merged': 'done',
};

export type EventsRead =
  | { readonly kind: 'ready'; readonly events: PackEvents }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'loading' };

export function StateLog({ read, nowMs }: { readonly read: EventsRead; readonly nowMs: number }) {
  if (read.kind === 'loading') return <p className="fy-pk-empty">Reading state changes…</p>;
  if (read.kind === 'failed')
    return (
      <p className="fy-pk-empty" data-pack-log="" role="alert">
        State changes could not be read: {read.message}
      </p>
    );
  const shown = read.events.events.slice(0, LOG_LIMIT);
  const status = read.events.status;
  const note = heldBack(shown.length, read.events.total, 'changes');
  const statusNote = heldBack(status.length, read.events.statusTotal, 'lines');
  if (shown.length === 0 && status.length === 0)
    return (
      <p className="fy-pk-empty" data-pack-log="">
        Nothing has changed in this pack yet.
      </p>
    );
  return (
    <div className="fy-pk-log" data-pack-log="">
      {status.length === 0 ? null : (
        <section aria-label="Right now" data-pack-status="">
          <h3 className="fy-pk-log-h">Right now</h3>
          <ul>
            {status.map(line => (
              <li key={`${line.ferret}-${line.kind}`}>
                <span aria-hidden="true" className="fy-pk-dot" data-tone={STATUS_TONE[line.kind]} />
                <span className="fy-pk-log-text">{line.text}</span>
              </li>
            ))}
          </ul>
          {statusNote === undefined ? null : <p className="fy-pk-note">{statusNote}.</p>}
        </section>
      )}
      {shown.length === 0 ? (
        <p className="fy-pk-empty">No change with a known time yet.</p>
      ) : (
        <section aria-label="Changes" data-pack-changes="">
          {status.length === 0 ? null : <h3 className="fy-pk-log-h">Changes</h3>}
          <ul>
            {shown.map(event => (
              <li key={`${event.at}-${event.ferret}-${event.kind}`}>
                <span aria-hidden="true" className="fy-pk-dot" data-tone={TONE[event.kind]} />
                <span className="fy-pk-log-text">{event.text}</span>
                <time className="fy-pk-when" dateTime={event.at}>
                  {sinceWords(event.at, nowMs)}
                </time>
              </li>
            ))}
          </ul>
          {note === undefined ? null : <p className="fy-pk-note">{note}.</p>}
        </section>
      )}
    </div>
  );
}
