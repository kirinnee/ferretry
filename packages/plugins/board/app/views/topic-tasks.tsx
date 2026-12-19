/**
 * THE TOPIC PAGE'S TWO BOARD PANELS (Work E16), mounted in the slots the Agenda's topic page offers:
 *
 *   `agenda.topic-tasks`   the topic's tasks in the nine Work lanes, each as the board's own task face
 *   `agenda.topic-health`  one line for the header: On track, At risk or Off track, with why and when a task last moved
 *
 * Both read the same route (`GET /v1/board/topics/:ask`), so the lanes and the line always agree. The tab is read-only like the board:
 * a task opens on its own page, and nothing here moves or asks.
 */

import { useNow } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTopicTasks } from '../hooks/use-topic-tasks.ts';
import { ferretNamer } from '../lib/board-present.ts';
import { taskPagePath } from '../lib/paths.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { laneGroups, topicHealth } from '../lib/topic-lanes.ts';
import { BoardLane } from './board-lane.tsx';
import { BoardTask } from './board-task.tsx';
import type { BoardRuntime } from './runtime.ts';

const taskOf = (task: ReturnType<typeof laneGroups>[number]['tasks'][number]) => ({
  key: task.id,
  daemonId: THIS_MACHINE.daemonId,
  machine: '',
  task,
  runningOn: [],
});

const ago = (touchedAt: number, now: number): string => {
  const minutes = Math.max(1, Math.floor((now - touchedAt) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
};

/** `agenda.topic-tasks` — the topic's tasks in the Work lanes. */
export const topicTasks = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function TopicTasks({ subject }: PanelProps): ReactNode {
    const ask = subject ?? '';
    const state = useTopicTasks(runtime, ask);
    const now = useNow();
    const [callsigns, setCallsigns] = useState<ReadonlyMap<string, string>>(new Map());
    useEffect(() => {
      let live = true;
      void runtime.ferrets().then(rows => live && setCallsigns(new Map(rows.map(row => [row.id, row.name] as const))));
      return () => {
        live = false;
      };
    }, []);
    const names = useMemo(() => ferretNamer(callsigns), [callsigns]);
    const groups = useMemo(() => (state.kind === 'ready' ? laneGroups(state.read.tasks) : []), [state]);
    if (state.kind === 'reading') return <p role="status">Reading the tasks…</p>;
    if (state.kind === 'failed') return <p role="alert">The tasks of this topic could not be read.</p>;
    if (groups.length === 0)
      return (
        <p className="fy-board-topic__empty" data-empty="topic-tasks" role="status">
          No task is on this topic yet.
        </p>
      );
    return (
      <div className="fy-board-topic" data-topic-tasks={ask}>
        {groups.map(({ lane, tasks }) => (
          <BoardLane category={lane.category} count={tasks.length} density="page" key={lane.id} name={lane.name}>
            {tasks.map(task => (
              <BoardTask
                card={taskOf(task)}
                category={lane.category}
                density="page"
                href={taskPagePath(task.id)}
                key={task.id}
                names={names}
                now={now}
                onNavigate={navigateTo}
                showMachine={false}
              />
            ))}
          </BoardLane>
        ))}
        {state.read.more ? (
          <p className="fy-board-topic__more" role="status">
            This topic holds more tasks than are listed here.
          </p>
        ) : null}
      </div>
    );
  };

/** `agenda.topic-health` — the header's health line; nothing while reading, failed or when the topic has no task. */
export const topicHealthLine = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function TopicHealthLine({ subject }: PanelProps): ReactNode {
    const state = useTopicTasks(runtime, subject ?? '');
    const now = useNow();
    const health = state.kind === 'ready' ? topicHealth(state.read.tasks) : null;
    if (health === null) return null;
    return (
      <span className="fy-board-topic__health" data-health={health.id}>
        <span
          className="kt-badge"
          data-tone={health.id === 'on-track' ? 'ok' : health.id === 'at-risk' ? 'warn' : 'err'}
        >
          {health.label}
        </span>
        {health.why === '' ? null : <span>{health.why}</span>}
        {health.touchedAt === null ? null : <span>tasks moved {ago(health.touchedAt, now)}</span>}
      </span>
    );
  };
