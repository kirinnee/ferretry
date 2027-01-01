/**
 * THE TWO ENDS OF A DISCOVERY ON A TASK'S PAGE. {@link FromDiscovery}, on a task that came from one: the Discovery's answer as it stands NOW, read
 * live from the board and never a copy, and the ways to the whole of it and to its design. {@link NextTasks}, on the Discovery: the tasks it ended
 * with and where each stands, so an answered wish never looks finished while its work is still open.
 */
import { everySignSeen, plainWords } from '@ferretry/std';
import type { ReactNode } from 'react';
import { formatTaskRef, type TaskView } from '../../../contract/index.ts';
import { useBoardTask, useBoardTasks } from '../../hooks/use-board.ts';
import { useDesign } from '../../hooks/use-design.ts';
import { laneNameOf } from '../../lib/board-detail.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import { laneWords } from '../../lib/discovery-links.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { designTabPath, taskPagePath } from '../../lib/paths.ts';
import { discoveryText } from '../../lib/task-documents.ts';
import { WrittenDocument } from '../task-document.tsx';
import { ChildrenList, DetailSection } from './board-detail-sections.tsx';

interface Reads {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly onNavigate: (to: string) => void;
}

const Quiet = ({ children }: { readonly children: ReactNode }) => (
  <p className="fy-board-detail__quiet" role="status">
    {children}
  </p>
);

/** The way to the design of a Discovery, when it has one. */
function DesignLink({ store, machine, onNavigate, discovery }: Reads & { readonly discovery: TaskView }): ReactNode {
  const design = useDesign(store, machine, discovery);
  if (design.kind !== 'here') return null;
  return (
    <button
      className="fy-board-detail__link"
      data-discovery-design={discovery.id}
      onClick={() => onNavigate(designTabPath(discovery.id))}
      type="button"
    >
      Open its design
    </button>
  );
}

/** The one line a Discovery gave its next task: what it changes. It is what decides whether the task needs a yes, so a person reads every sign of it. */
export function WhatItChanges({ task }: { readonly task: TaskView }): ReactNode {
  const change = task.work.origin?.kind === 'discovery' ? task.work.origin.change : undefined;
  return change === undefined ? null : <p data-what-it-changes="">What it changes: {everySignSeen(change)}</p>;
}

export function FromDiscovery({ id, ...reads }: Reads & { readonly id: string }): ReactNode {
  const { store, machine, onNavigate } = reads;
  const { task, missing, status, error } = useBoardTask(store, machine, id);
  const ref = formatTaskRef({ id });
  if (task === null)
    return (
      <Quiet>
        {missing
          ? `This task comes from ${ref}. It is not on this machine’s board, or you may not see it.`
          : status === 'error'
            ? `This task comes from ${ref}, which could not be read${error === null ? '' : `: ${error}`}.`
            : `Reading ${ref}…`}
      </Quiet>
    );
  const text = discoveryText(task);
  return (
    <div className="fy-from-discovery" data-from-discovery={id}>
      <div className="fy-board-detail__chips">
        <button
          className="fy-board-detail__link"
          data-discovery-whole={id}
          onClick={() => onNavigate(taskPagePath(id))}
          type="button"
        >
          {ref} {plainWords(task.title)}
        </button>
        <span className="fy-board-detail__quiet">{laneWords(task, laneNameOf(task.lane))}</span>
        <DesignLink {...reads} discovery={task} />
      </div>
      {text === null ? (
        <Quiet>It has no answer yet.</Quiet>
      ) : (
        <WrittenDocument kind="discovery" task={task} text={text} />
      )}
    </div>
  );
}

export function NextTasks({
  ids,
  now,
  store,
  machine,
  onNavigate,
}: Reads & { readonly ids: readonly string[]; readonly now: number }): ReactNode {
  const read = useBoardTasks(store, machine, ids);
  if (ids.length === 0) return null;
  const lines = read.flatMap(({ task }) =>
    task === null ? [] : [{ task, laneName: laneWords(task, laneNameOf(task.lane)) }],
  );
  const unread = ids.filter((_, at) => read[at]?.task === null);
  return (
    <DetailSection count={ids.length} id="next-tasks" title="Next tasks">
      {lines.length === 0 ? null : (
        <ChildrenList lines={lines} now={now} onOpen={task => onNavigate(taskPagePath(task))} />
      )}
      {unread.length === 0 ? null : (
        <Quiet>
          {read.some(({ task, missing, status }) => task === null && !missing && status !== 'error')
            ? 'Reading…'
            : `Not shown here: ${unread.map(id => formatTaskRef({ id })).join(', ')}.`}
        </Quiet>
      )}
    </DetailSection>
  );
}
