/** STATE CHANGES: who started, asked, opened a PR, failed CI, merged or finished, newest first, from `GET …/pack/events`. */
import type { PackEvent, PackEvents } from '../../../contract/index.ts';
import { heldBack, LOG_LIMIT, sinceWords } from '../../lib/pack-model.ts';

const TONE: Readonly<Record<PackEvent['kind'], string>> = {
  started: 'working',
  ended: 'done',
  asked: 'needs',
  'pr-opened': 'idle',
  'ci-failed': 'failed',
  merged: 'done',
  idle: 'idle',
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
  const note = heldBack(shown.length, read.events.total, 'changes');
  if (shown.length === 0)
    return (
      <p className="fy-pk-empty" data-pack-log="">
        Nothing has changed in this pack yet.
      </p>
    );
  return (
    <div className="fy-pk-log" data-pack-log="">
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
    </div>
  );
}
