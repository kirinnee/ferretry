/**
 * TASKS THAT WERE JOINED (docs/board.md § Joining tasks), on the page. The number of a task that went into another one opens that one, with a line that
 * says so and a way to read the old task itself. The task that goes on has one entry for each that came: whose words it began with, who joined it
 * and why, and the press that takes the join back.
 */
import { plainWords } from '@ferretry/std';
import { TextLink } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import { formatTaskRef, type JoinedFrom, type TaskId, type TaskView } from '../../../contract/index.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import { ageLabel } from '../../lib/board-present.ts';
import { written } from '../../lib/board-detail.ts';
import { DetailSection, Prose } from './board-detail-sections.tsx';
import { TaskBringBack, type TaskBringBackProps } from './task-bring-back.tsx';

/** Shows a task by itself though it was joined into another one; `null` goes back to the one the page was opened for. */
export type ShowItself = (id: TaskId | null) => void;

/** Over the task a joined number leads to. */
export function LeadsHere({
  old,
  end,
  onItself,
}: {
  readonly old: TaskId;
  readonly end: TaskId;
  readonly onItself: ShowItself;
}): ReactNode {
  return (
    <p className="fy-board-detail__joined" data-joined="leads">
      {formatTaskRef({ id: old })} was joined into {formatTaskRef({ id: end })}.{' '}
      <button className="fy-board-detail__link" onClick={() => onItself(old)} type="button">
        Read {formatTaskRef({ id: old })} itself
      </button>
    </p>
  );
}

/** On the old task when it is read by itself: where it went, by whom and why. */
export function WentInto({
  task,
  now,
  onItself,
}: {
  readonly task: TaskView;
  readonly now: number;
  readonly onItself: ShowItself;
}): ReactNode {
  const { joinedInto: into } = task;
  if (into === undefined) return null;
  return (
    <p className="fy-board-detail__joined" data-joined="into">
      Joined into {formatTaskRef(into)} by {into.by} · {ageLabel(into.at, now) ?? ''}: {plainWords(into.why)}{' '}
      <button className="fy-board-detail__link" onClick={() => onItself(null)} type="button">
        Go to {formatTaskRef(into)}
      </button>
    </p>
  );
}

const Entry = ({
  from,
  now,
  onItself,
  ...undo
}: Omit<TaskBringBackProps, 'task' | 'words'> & {
  readonly from: JoinedFrom;
  readonly now: number;
  readonly onItself: ShowItself;
}): ReactNode => (
  <div className="fy-board-detail__joined-from" data-joined="from" data-task={from.id}>
    <h4 className="fy-board-detail__joined-title">
      {formatTaskRef(from)} {plainWords(from.title)}
    </h4>
    <p className="fy-board-detail__quiet">
      Joined by {from.by} · {ageLabel(from.at, now) ?? ''}: {plainWords(from.why)}
    </p>
    <Prose by="person" text={from.ask.text} />
    <p className="fy-board-detail__quiet">From: {from.ask.source}</p>
    {written(from.brief) ? <Prose by="ferret" text={from.brief} /> : null}
    {from.branch === undefined ? null : <p className="fy-board-detail__quiet">Its branch: {from.branch}</p>}
    {from.ended.map(pr => (
      <p className="fy-board-detail__quiet" key={pr.url}>
        <TextLink href={pr.url}>#{pr.number}</TextLink> was {pr.state} before
      </p>
    ))}
    <button className="fy-board-detail__link" onClick={() => onItself(from.id)} type="button">
      Read {formatTaskRef(from)} itself
    </button>
    {Date.parse(from.until) <= now ? null : (
      <TaskBringBack
        {...undo}
        task={from}
        words={{ press: 'Undo', going: 'Taking it back…', note: `${formatTaskRef(from)} stands by itself again.` }}
      />
    )}
  </div>
);

/** What came to this task, an entry for each. */
export function CameWith({
  task,
  store,
  machine,
  ...rest
}: Omit<TaskBringBackProps, 'task' | 'words' | 'after' | 'store'> & {
  readonly store: Pick<DaemonBoardStore, 'act' | 'reconcile'>;
  readonly task: TaskView;
  readonly now: number;
  readonly onItself: ShowItself;
}): ReactNode {
  const all = task.joinedFrom ?? [];
  return all.length === 0 ? null : (
    <DetailSection count={all.length} id="joined" title="Joined into this">
      {all.map(from => (
        <Entry
          key={from.id}
          {...rest}
          after={() => void store.reconcile(machine.daemonId, [task.id])}
          from={from}
          machine={machine}
          store={store}
        />
      ))}
    </DetailSection>
  );
}
