/** A list of topics, each in the height of an Inbox row: its mark, its words, and its small number beside it, and one quiet line with when it was started. A row opens its topic. */
import { plainWords } from '@ferretry/std';
import { topicReference } from '@ferretry/core-asks/contract/v2';
import type { TopicList } from '../lib/topic-list.ts';
import { startedAgo } from '../lib/topic-model.ts';
import { ItemNumber, TopicMark } from '../shell.ts';

export function TopicRows({
  rows,
  onOpen,
  now,
  stands = 'Open',
}: {
  readonly rows: TopicList['rows'];
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "started N ago". */
  readonly now?: number | undefined;
  /** What a screen reader says of where each topic stands: Open on the list, Archived under Closed and Earlier. */
  readonly stands?: 'Open' | 'Archived';
}) {
  return (
    <ul className="fy-topics">
      {rows.map(row => (
        <li key={row.id}>
          <button className="fy-topics__row" data-topic-row={row.id} onClick={() => onOpen(row.id)} type="button">
            <TopicMark size={16} />
            <span className="fy-topics__head">
              <span className="fy-topics__title">{plainWords(row.title)}</span>
              <ItemNumber facts={{ stands }} kind="topic" text={topicReference(row.id)} within />
            </span>
            <span className="fy-topics__meta">{startedAgo(row.at, now ?? Date.now())}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
