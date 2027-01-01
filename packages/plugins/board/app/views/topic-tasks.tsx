/**
 * THE TOPIC PAGE'S TWO BOARD PANELS (Work E16), mounted in the slots the Agenda's topic page offers:
 *
 *   `agenda.topic-tasks`   the topic's tree in the nine Work lanes: a child sits under its parent and names it
 *   `agenda.topic-health`  one line for the header: On track, At risk or Off track, why, and how many tasks are open
 *
 * Both draw ONE read of the topic (`GET /v1/board/topics/:ask`, shared per topic by `topic-share.ts`), so the lanes and the line
 * always agree and a board event costs one read, not two. The tab is read-only like the board: a task opens on its own page,
 * and nothing here moves or asks.
 */

import { plainWords } from '@ferretry/std';
import { useOptionalRouter } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useTopicTree } from '../hooks/use-topic-tree.ts';
import { ferretNamer } from '../lib/board-present.ts';
import { navigateTo, openedBeside } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { laneGroups, topicHealth, type TopicRow } from '../lib/topic-lanes.ts';
import type { TopicHealthSlotProps } from '../../contract/topic-slots.ts';
import { BoardLane } from './board-lane.tsx';
import type { BoardRuntime } from './runtime.ts';

/** What a task waits on, in a few words: the task it waits for (`build-after F9`), or the kind of the wait. */
const waitWords = (wait: { readonly kind: string; readonly on?: string | undefined }): string =>
  wait.on === undefined ? wait.kind : `${wait.kind} ${wait.on}`;

function TaskRow({
  row,
  names,
  onNavigate,
}: {
  readonly row: TopicRow;
  readonly names: (id: string) => string;
  readonly onNavigate: (to: string) => void;
}) {
  const { task } = row;
  const who = task.assignee ?? task.owner;
  return (
    <li
      className="fy-board-topic__task"
      data-depth={row.depth}
      data-open={task.open ? '' : undefined}
      data-task={task.id}
    >
      <div className="fy-board-topic__line">
        <RouteLink className="fy-board-topic__id" onNavigate={onNavigate} to={taskPagePath(task.id)}>
          {task.id}
        </RouteLink>
        <span className="fy-board-topic__title">{plainWords(task.title)}</span>
      </div>
      <div className="fy-board-topic__facts">
        {task.stage === null ? null : <span className="kt-badge">{task.stage}</span>}
        {task.kind === null ? null : <span className="fy-board-topic__muted">{task.kind}</span>}
        <span className="fy-board-topic__muted">{names(who)}</span>
        {row.under === null ? null : (
          <span className="fy-board-topic__muted" data-under="">
            under {row.under}
          </span>
        )}
        {task.open
          ? task.waits.map(wait => (
              <span className="kt-badge" data-tone="warn" key={`${wait.kind}:${wait.on ?? wait.note ?? ''}`}>
                waits: {waitWords(wait)}
              </span>
            ))
          : null}
      </div>
    </li>
  );
}

/** `agenda.topic-tasks` — the topic's tree in the Work lanes. */
export const topicTasks = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function TopicTasks({ subject }: PanelProps): ReactNode {
    const ask = subject ?? '';
    const state = useTopicTree(runtime, ask);
    // The shell router moves the page; with none mounted (a harness) the address is pushed and the router told, as the embed does.
    const router = useOptionalRouter();
    const onNavigate = useCallback(
      (to: string) => (router === null ? navigateTo(to) : openedBeside(to) || router.navigate(to)),
      [router],
    );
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
        {groups.map(({ lane, rows }) => (
          <BoardLane category={lane.category} count={rows.length} density="page" key={lane.id} name={lane.name}>
            {rows.map(row => (
              <TaskRow key={row.task.id} names={names} onNavigate={onNavigate} row={row} />
            ))}
          </BoardLane>
        ))}
        {state.read.truncated ? (
          <p className="fy-board-topic__more" role="status">
            This topic holds more tasks than are listed here.
          </p>
        ) : null}
      </div>
    );
  };

/** `agenda.topic-health` — the header's health line; nothing while reading, failed or when the topic has no task. */
export const topicHealthLine = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function TopicHealthLine(props: PanelProps): ReactNode {
    const { subject } = props;
    const { onHolds } = props as TopicHealthSlotProps;
    const state = useTopicTree(runtime, subject ?? '');
    const read = state.kind === 'ready' ? state.read : undefined;
    const failed = state.kind === 'failed';
    const tasks = failed || (read?.counts.total ?? 0) > 0;
    const watches = failed || read?.truncated === true || (read?.tasks.some(task => task.kind === 'watch') ?? false);
    const known = failed || read !== undefined;
    useEffect(() => {
      if (known) onHolds?.({ tasks, watches });
    }, [known, tasks, watches, onHolds]);
    const health = state.kind === 'ready' ? topicHealth(state.read.tasks) : null;
    if (health === null || state.kind !== 'ready') return null;
    const { open, total } = state.read.counts;
    return (
      <span className="fy-board-topic__health" data-health={health.id}>
        <span
          className="kt-badge"
          data-tone={health.id === 'on-track' ? 'ok' : health.id === 'at-risk' ? 'warn' : 'err'}
        >
          {health.label}
        </span>
        {health.why === '' ? null : <span>{health.why}</span>}
        <span className="fy-board-topic__muted">
          {open} of {total} open
        </span>
      </span>
    );
  };
