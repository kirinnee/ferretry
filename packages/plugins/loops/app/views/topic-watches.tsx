/**
 * THE WATCHES TAB (Work E16, slot `agenda.topic-watches`): the watches running on the topic's tasks, each with its quiet count, its last
 * check and what the window says. Read-only: starting, approving and stopping a watch is the lead's, by `fy watch`.
 */

import { RouteLink } from '@ferretry/app/ui';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { quietLine, readTopicWatches, type TopicWatch } from '../lib/topic-watches.ts';

type State =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly watches: readonly TopicWatch[] }
  | { readonly kind: 'failed' };

const pacific = (instant: string): string =>
  new Date(instant).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  });

const WINDOW_WORDS = {
  running: 'The window is open.',
  'passed-quiet': 'The window passed quietly.',
  'passed-with-wakes': 'The window passed, with wakes.',
  stopped: 'Stopped.',
} as const;

function WatchRowView({ item }: { readonly item: TopicWatch }) {
  const head = (
    <h3 className="fy-watch__title">
      <RouteLink to={`/task/${encodeURIComponent(item.task.id)}`}>{item.task.id}</RouteLink> {item.task.title}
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
        {watch.state === 'active' ? 'Active' : watch.state === 'stopped' ? 'Stopped' : 'Ended'}
        {watch.approval === 'pending' ? ', waiting for approval' : ''}. {WINDOW_WORDS[watch.window.state]}
      </p>
      <p className="fy-watch__line" data-quiet="">
        {quietLine(watch, pacific)}
      </p>
      <p className="fy-watch__line" data-last="">
        {last === undefined
          ? 'No check on record.'
          : `Last check ${pacific(last.at)}: ${last.outcome === 'wake' ? 'woke the lead' : 'quiet'}.`}
      </p>
    </li>
  );
}

export const topicWatches = (client: Pick<PluginClient, 'call'>): AppComponent<PanelProps> =>
  function TopicWatches({ subject }: PanelProps): ReactNode {
    const ask = subject ?? '';
    const [state, setState] = useState<State>({ kind: 'reading' });
    useEffect(() => {
      let live = true;
      readTopicWatches(client, ask).then(
        watches => live && setState({ kind: 'ready', watches }),
        () => live && setState({ kind: 'failed' }),
      );
      return () => {
        live = false;
      };
    }, [ask]);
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
          <WatchRowView item={item} key={item.task.id} />
        ))}
      </ol>
    );
  };
