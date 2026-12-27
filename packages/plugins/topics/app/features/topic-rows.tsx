/** A list of topics, each in the height of an Inbox row: its mark, its words, and one quiet line with its number and when it was started. A row opens its topic. */
import { topicReference } from '@ferretry/core-asks/contract/v2';
import type { TopicList } from '../lib/topic-list.ts';
import { startedAgo } from '../lib/topic-model.ts';
import { TopicMark } from '../shell.ts';

export function TopicRows({
  rows,
  onOpen,
  now,
}: {
  readonly rows: TopicList['rows'];
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "started N ago". */
  readonly now?: number | undefined;
}) {
  return (
    <ul className="fy-topics">
      {rows.map(row => (
        <li key={row.id}>
          <button className="fy-topics__row" data-topic-row={row.id} onClick={() => onOpen(row.id)} type="button">
            <TopicMark size={16} />
            <span className="fy-topics__title">{row.title}</span>
            <span className="fy-topics__meta">
              {[topicReference(row.id), startedAgo(row.at, now ?? Date.now())].filter(each => each !== '').join(' · ')}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
