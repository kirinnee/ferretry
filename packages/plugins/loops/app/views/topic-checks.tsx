/**
 * THE LOG TAB'S CHECKS (Work E16, slot `agenda.topic-checks`): the recent checks of the watches on the topic's tasks, newest first, each with
 * the task it ran on, when, and whether it was quiet or found something. Read-only. Nothing is drawn while reading, when the read failed
 * or when no watch has checked yet: the Log's own words say what else is there.
 */

import { plainWords } from '@ferretry/std';
import { viewerMoment } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { useTopicWatches } from '../hooks/use-topic-watches.ts';
import { topicChecks } from '../lib/topic-watches.ts';
import { TaskLink } from './task-link.tsx';
import '../components/watch-facts.css';

export const topicChecksPanel = (client: Pick<PluginClient, 'call'>): AppComponent<PanelProps> =>
  function TopicChecks({ subject }: PanelProps): ReactNode {
    const ask = subject ?? '';
    const state = useTopicWatches(client, ask);
    if (state.kind !== 'ready') return null;
    const { checks, more } = topicChecks(state.watches);
    if (checks.length === 0) return null;
    return (
      <section className="fy-watch__checks" data-topic-checks={ask}>
        <h2 className="fy-watch__title">Watch checks</h2>
        <ol className="fy-watch__list">
          {checks.map(({ task, check }) => (
            <li
              className="fy-watch kt-panel"
              data-check={task.id}
              data-outcome={check.outcome}
              key={`${task.id}:${check.tickAt}`}
            >
              <p className="fy-watch__line">
                <TaskLink client={client} id={task.id} /> {plainWords(task.title)}
              </p>
              <p className="fy-watch__line">
                {viewerMoment(check.at)}: {check.outcome === 'wake' ? 'found something' : 'quiet'}
              </p>
            </li>
          ))}
        </ol>
        {more ? (
          <p className="fy-watch__more" role="status">
            Older checks are not listed here.
          </p>
        ) : null}
      </section>
    );
  };
