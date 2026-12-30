/**
 * THE WATCHES TAB (Work E16, slot `agenda.topic-watches`): the watches running on the topic's tasks, each with its quiet count, its last
 * check, what the window says and Stop. Its yes is asked for on its agenda item.
 */

import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { WatchFacts } from '../components/watch-facts.tsx';
import { useTopicWatches } from '../hooks/use-topic-watches.ts';
import { rereadTopicWatches } from '../lib/topic-share.ts';
import type { TopicWatch } from '../lib/topic-watches.ts';
import { TaskLink } from './task-link.tsx';

function WatchRowView({
  client,
  item,
  again,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly item: TopicWatch;
  readonly again: () => void;
}) {
  const head = (
    <h3 className="fy-watch__title">
      <TaskLink client={client} id={item.task.id} /> {item.task.title}
    </h3>
  );
  if (item.kind !== 'running')
    return (
      <li className="fy-watch kt-panel" data-watch={item.task.id} data-kind={item.kind}>
        {head}
        <p className="fy-watch__line">
          {item.kind === 'unstarted' ? 'No watch has been started on this task.' : 'This watch could not be read.'}
        </p>
      </li>
    );
  return (
    <li className="fy-watch kt-panel" data-watch={item.task.id} data-kind="running" data-state={item.watch.state}>
      {head}
      <WatchFacts again={again} client={client} watch={item.watch} />
    </li>
  );
}

export const topicWatches = (client: Pick<PluginClient, 'call'>): AppComponent<PanelProps> =>
  function TopicWatches({ subject }: PanelProps): ReactNode {
    const ask = subject ?? '';
    const state = useTopicWatches(client, ask);
    if (state.kind === 'reading') return <p role="status">Reading the watches…</p>;
    if (state.kind === 'failed') return <p role="alert">The watches of this topic could not be read.</p>;
    if (state.watches.length === 0)
      return (
        <p className="fy-watch__line" data-empty="topic-watches" role="status">
          No watch is running on this topic.
        </p>
      );
    return (
      <ol className="fy-watch__list" data-topic-watches={ask}>
        {state.watches.map(item => (
          <WatchRowView
            again={() => rereadTopicWatches(client, ask)}
            client={client}
            item={item}
            key={item.task.id}
          />
        ))}
      </ol>
    );
  };
