/** A list of topics: each one's words, what it is about and when it was started. A row opens its topic. */
import type { TopicList } from '../lib/topic-list.ts';
import { startedAgo } from '../lib/topic-model.ts';

export function TopicRows({
  rows,
  onOpen,
  now,
}: {
  readonly rows: TopicList['rows'];
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "Started N ago". */
  readonly now?: number | undefined;
}) {
  return (
    <ul className="fy-topics">
      {rows.map(row => (
        <li key={row.id}>
          <button className="fy-topics__row" data-topic-row={row.id} onClick={() => onOpen(row.id)} type="button">
            <span className="fy-topics__title">{row.title}</span>
            {row.summary === undefined || row.summary === row.title ? null : (
              <span className="fy-topics__summary">{row.summary}</span>
            )}
            <span className="fy-topics__meta">{startedAgo(row.at, now ?? Date.now())}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
