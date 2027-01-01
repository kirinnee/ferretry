/** ONE TASK ON ONE LINE: its name, its type and its status, by the one rule (`taskSaid`). The whole line opens the task. The Table and an item draw it. */
import { plainWords } from '@ferretry/std';
import { RouteLink } from '@ferretry/app/ui';
import type { ReactElement } from 'react';
import { kindWord, type TaskView } from '../../contract/index.ts';
import { WORK_KIND_HINT } from '../lib/board-work-lanes.ts';
import { NEEDS_YOU, taskSaid } from '../lib/task-table.ts';

export function TaskLine({
  task,
  to,
  onNavigate,
}: {
  readonly task: TaskView;
  readonly to: string;
  readonly onNavigate: (to: string) => void;
}): ReactElement {
  const { kind, status, words } = taskSaid(task);
  return (
    <RouteLink className="fy-table__line" onNavigate={onNavigate} title={task.title} to={to}>
      <span className="fy-table__name">{plainWords(task.title)}</span>{' '}
      <span className="fy-table__facts">
        <span title={WORK_KIND_HINT[kind]}>{kindWord(kind)}</span>{' '}
        <span aria-hidden="true" className="fy-table__dot">
          ·
        </span>{' '}
        <span className="fy-table__status" data-needs-you={status === NEEDS_YOU ? '' : undefined}>
          {words}
        </span>
      </span>
    </RouteLink>
  );
}
