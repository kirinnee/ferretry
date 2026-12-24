/**
 * TOPICS: the topics you follow, each with the agendas open on it and a dot when its page changed since this device last opened
 * it. A row opens the topic's page. Counts come from the topic index (one read per topic, `lib/topic-index.ts`); a topic whose
 * count could not be read shows none rather than a wrong zero. A topic has no stored health yet, so none is drawn.
 */

import { summaryOf } from '../../lib/ask-view.ts';
import type { AskRow } from '../../../contract/index.ts';
import type { ShownAskList } from '../../hooks/use-ask-list.ts';
import { askAge } from '../../lib/ask-time.ts';
import type { TopicsSnapshot } from '../../lib/topic-index.ts';
import type { TopicSeen } from '../../lib/topic-seen.ts';
import { PlaceStatus } from './place-status.tsx';

export function TopicsPlace({
  topics,
  facts,
  seen,
  onOpen,
}: {
  readonly topics: ShownAskList;
  readonly facts: TopicsSnapshot;
  readonly seen: TopicSeen;
  readonly onOpen: (row: AskRow) => void;
}) {
  return (
    <section aria-label="Topics" className="fy-places__section" data-place-body="topics">
      <PlaceStatus empty="You follow no topics yet." list={topics.list} />
      <ul className="fy-asks__rows">
        {topics.list.rows.map(row => {
          const open = facts.facts.get(row.id)?.openAgendas;
          const changed = seen.changed(row.id, row.at);
          return (
            <li
              className="fy-ask-row fy-topic-row"
              data-ask={row.id}
              data-topic-changed={changed ? '' : undefined}
              key={row.id}
            >
              <button
                className="fy-ask-row__open"
                onClick={() => {
                  seen.markOpened(row.id, row.at);
                  onOpen(row);
                }}
                type="button"
              >
                <span className="fy-ask-row__title">
                  {changed ? (
                    <span aria-label="Changed since you last opened it" className="fy-topic-dot" role="img" />
                  ) : null}
                  {row.title}
                </span>
                {summaryOf(row) === undefined ? null : <span className="fy-ask-row__summary">{summaryOf(row)}</span>}
                <span className="fy-ask-row__meta">
                  {open === undefined ? null : (
                    <span data-topic-open="">
                      {open === 0 ? 'No open agendas' : `${open} open ${open === 1 ? 'agenda' : 'agendas'}`}
                    </span>
                  )}
                  <span className="fy-ask-row__age">{askAge(row.at)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {typeof topics.list.next === 'string' && !topics.list.held ? (
        <button
          className="fy-asks__more"
          data-asks-more=""
          disabled={topics.list.reading}
          onClick={topics.more}
          type="button"
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
