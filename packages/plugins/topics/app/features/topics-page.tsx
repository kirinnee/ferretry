/** THE TOPICS OF A MACHINE (`/topics`): each open topic, what it is about and when it last moved. A row opens the topic's page. */
import { useLiveRead } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { readTopics } from '../lib/topic-list.ts';
import { updatedAgo } from '../lib/topic-model.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button } from '../shell.ts';

export interface TopicsPageProps {
  readonly runtime: TopicRuntime;
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "Updated N ago". */
  readonly now?: number;
}

export function TopicsPage({ runtime, onOpen, now }: TopicsPageProps) {
  const { state, reload } = useLiveRead(runtime.client, runtime.daemon, readTopics, AsksChangedV2);
  return (
    <main className="fy-topic" data-topics="">
      <h1 className="fy-topic__title">Topics</h1>
      {state.kind === 'reading' ? <p role="status">Reading…</p> : null}
      {state.kind === 'failed' || state.kind === 'gone' ? (
        <p role="alert">
          The topics could not be read.{' '}
          <Button onClick={reload} size="sm" type="button" variant="quiet">
            Try again
          </Button>
        </p>
      ) : null}
      {state.kind === 'ready' && state.value.rows.length === 0 ? (
        <p className="fy-topic__muted" role="status">
          No topic is open.
        </p>
      ) : null}
      {state.kind === 'ready' && state.value.rows.length > 0 ? (
        <ul className="fy-topics">
          {state.value.rows.map(row => (
            <li key={row.id}>
              <button className="fy-topics__row" data-topic-row={row.id} onClick={() => onOpen(row.id)} type="button">
                <span className="fy-topics__title">{row.title}</span>
                {row.summary === undefined || row.summary === row.title ? null : (
                  <span className="fy-topics__summary">{row.summary}</span>
                )}
                <span className="fy-topics__meta">{updatedAgo([row.at], now ?? Date.now())}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {state.kind === 'ready' && state.value.cut ? (
        <p className="fy-topic__muted">More topics are open than are shown here.</p>
      ) : null}
    </main>
  );
}
