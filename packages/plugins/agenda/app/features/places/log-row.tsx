/** ONE LINE OF THE LOG: what happened, how it ended, when (Pacific). A closed agenda or an archived topic opens its page, a line of task history opens its task; a security record only reads. */

import { pacificMoment } from '../../lib/ask-time.ts';
import type { LogEntry } from '../../lib/places-log.ts';

export function LogRow({
  entry,
  onOpen,
  onOpenCard,
}: {
  readonly entry: LogEntry;
  readonly onOpen: (ask: string, ferret: string) => void;
  readonly onOpenCard: (id: string) => void;
}) {
  const open = entry.open;
  const card = entry.card;
  const body = (
    <>
      <span className="fy-ask-row__title">{entry.title}</span>
      <span className="fy-ask-row__meta">
        {entry.detail === undefined ? null : <span>{entry.detail}</span>}
        <span className="fy-ask-row__age">{pacificMoment(entry.at)}</span>
      </span>
    </>
  );
  return (
    <li className="fy-ask-row fy-log-row" data-log={entry.kind}>
      {card !== undefined ? (
        <button className="fy-ask-row__open" onClick={() => onOpenCard(card)} type="button">
          {body}
        </button>
      ) : open === undefined ? (
        <div className="fy-ask-row__open">{body}</div>
      ) : (
        <button className="fy-ask-row__open" onClick={() => onOpen(open.ask, open.ferret)} type="button">
          {body}
        </button>
      )}
    </li>
  );
}
