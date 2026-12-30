/**
 * THE WATCHES TAB (Work E16, slot `agenda.topic-watches`): the watches running on the topic's tasks, each with its quiet count, its last
 * check and what the window says. Read-only: its yes is asked for on its agenda item.
 */

import { viewerMoment } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { MAX_WATCH_MESSAGES } from '../../contract/watch-wire.ts';
import { useTopicWatches } from '../hooks/use-topic-watches.ts';
import { messageWords } from '../lib/ask-words.ts';
import { quietLine, type TopicWatch } from '../lib/topic-watches.ts';
import { TaskLink } from './task-link.tsx';
import './topic-watches.css';

const STATE_WORDS = { active: 'Active', stopped: 'Stopped', ended: 'Ended' } as const;
const WINDOW_WORDS = {
  running: 'The window is open.',
  'passed-quiet': 'The window passed quietly.',
  'passed-with-wakes': 'The window passed, with wakes.',
  stopped: 'Stopped.',
} as const;

function WatchRowView({ client, item }: { readonly client: Pick<PluginClient, 'call'>; readonly item: TopicWatch }) {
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
  const { watch } = item;
  const last = watch.recent[0];
  return (
    <li className="fy-watch kt-panel" data-watch={item.task.id} data-kind="running" data-state={watch.state}>
      {head}
      <p className="fy-watch__line">
        {watch.state === 'active' && watch.approval === 'pending'
          ? 'Not watching yet: it waits for your yes.'
          : `${STATE_WORDS[watch.state]}. ${WINDOW_WORDS[watch.window.state]}`}
      </p>
      <p className="fy-watch__line" data-quiet="">
        {quietLine(watch, viewerMoment)}
      </p>
      <p className="fy-watch__line" data-last="">
        {last === undefined
          ? 'No check on record.'
          : `Last check ${viewerMoment(last.at)}: ${last.outcome === 'wake' ? 'found something' : 'quiet'}.`}
      </p>
      {watch.state === 'active' && (watch.messagesToday ?? 0) >= MAX_WATCH_MESSAGES ? (
        <p className="fy-watch__line" data-messages-full="">
          {messageWords(watch)}
        </p>
      ) : null}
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
          <WatchRowView client={client} item={item} key={item.task.id} />
        ))}
      </ol>
    );
  };
