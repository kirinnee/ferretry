/**
 * THE ARCHIVE'S TABLE: flat, columned rows, one per closed or dropped task. (The board's own List is `board-list.tsx`.)
 *
 * A row has no owner buttons (no Done, no Not good, no Reopen): the owner answers in the agenda.
 */

import { plainWords } from '@ferretry/std';
import { formatTaskRef } from '../../contract/index.ts';
import { taskNumberFacts } from '../lib/number-facts.ts';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { taskSegments } from '../lib/board-present.ts';
import type { BoardTaskOf, BoardListRow } from '../lib/board-view.ts';
import { plainPreview } from '../lib/plain-label.ts';
import { ItemNumber, RouteLink } from '@ferretry/app/ui';
import { BoardIcon } from './board-icons.tsx';
import type { BoardTaskEnv } from './board-views.tsx';

/** The muted summary: two lines, and "more" only when the text really is cut. */
function Summary({
  text,
  href,
  onNavigate,
}: {
  readonly text: string;
  readonly href: string;
  readonly onNavigate: (to: string) => void;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null || text === '') return undefined;
    const measure = (): void => setCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return (
    <div className="fy-board-table__summary">
      <p className="fy-board-table__summary-text" ref={ref}>
        {text}
      </p>
      {cut ? (
        <RouteLink className="fy-board-table__more" onNavigate={onNavigate} to={href}>
          more
        </RouteLink>
      ) : null}
    </div>
  );
}

interface RowProps {
  readonly row: BoardListRow;
  readonly env: BoardTaskEnv;
}

function TableRow({ row, env }: RowProps) {
  const { card: boardTask } = row;
  const { task } = boardTask;
  const preview = plainPreview(task.summary);
  const href = env.hrefFor(boardTask);
  const segments = taskSegments(task, {
    names: env.names,
    now: env.now,
    category: row.category,
    machine: env.showMachine ? boardTask.machine : null,
  });
  const segment = (key: 'people' | 'activity' | 'pr') => segments.find(entry => entry.key === key);
  const cell = (key: 'people' | 'activity' | 'pr'): ReactNode => {
    const found = segment(key);
    if (found === undefined) return <span className="fy-board-table__none">–</span>;
    return (
      <span className="fy-board-seg" data-seg={found.key} data-tone={found.tone} title={found.title}>
        {found.icon === null ? null : <BoardIcon name={found.icon} />}
        {found.text}
      </span>
    );
  };
  const extras = segments.filter(entry => entry.key === 'blocked' || entry.key === 'subs' || entry.key === 'shipped');
  return (
    <li
      className="fy-board-table__row"
      data-activity={task.activity}
      data-category={row.category ?? 'unplaced'}
      data-task={task.id}
      data-touch={env.touch === true ? '' : undefined}
    >
      <div className="fy-board-table__what">
        <div className="fy-board-table__line">
          <RouteLink className="fy-board-table__title" onNavigate={env.onNavigate} to={href}>
            <span className="fy-board-table__title-text">{plainWords(task.title)}</span>{' '}
            <ItemNumber facts={taskNumberFacts(task)} kind="task" text={formatTaskRef({ id: task.id })} within />
          </RouteLink>
          {extras.length === 0 ? null : (
            <span className="fy-board-table__extras">
              {extras.map(entry => (
                <span
                  className="fy-board-seg"
                  data-seg={entry.key}
                  data-tone={entry.tone}
                  key={entry.key}
                  title={entry.title}
                >
                  {entry.icon === null ? null : <BoardIcon name={entry.icon} />}
                  {entry.text}
                </span>
              ))}
            </span>
          )}
        </div>
        {preview === '' ? null : <Summary href={href} onNavigate={env.onNavigate} text={preview} />}
      </div>
      <div className="fy-board-table__cell" data-col="people">
        {cell('people')}
      </div>
      <div className="fy-board-table__cell" data-col="activity">
        {cell('activity')}
      </div>
      <div className="fy-board-table__cell" data-col="pr">
        {cell('pr')}
      </div>
      <div className="fy-board-table__cell" data-col="status">
        <span className="fy-board-pill" data-category={row.category ?? 'unplaced'} title="Lane">
          {row.laneName}
        </span>
      </div>
    </li>
  );
}

function TableHead() {
  return (
    <div aria-hidden="true" className="fy-board-table__head">
      <span>Task</span>
      <span data-col="people">Who</span>
      <span data-col="activity">Activity</span>
      <span data-col="pr">PR</span>
      <span data-col="status">Status</span>
    </div>
  );
}

export interface TableRowsProps {
  readonly rows: readonly BoardListRow[];
  readonly env: BoardTaskEnv;
}

/** The Archive's rows, flat, one per task. */
export function TableRows({ rows, env }: TableRowsProps) {
  return (
    <div className="fy-board-table">
      <TableHead />
      <ul className="fy-board-table__rows">
        {rows.map(row => (
          <TableRow env={env} key={row.card.key} row={row} />
        ))}
      </ul>
    </div>
  );
}

/** A closed or dropped task as a Table row, for the Archive. */
export const archiveRowsOf = (
  tasks: readonly BoardTaskOf[],
  env: Pick<BoardTaskEnv, 'places'>,
): readonly BoardListRow[] =>
  tasks.map(task => {
    const place = env.places.get(task.key);
    return {
      card: task,
      projectId: task.task.projectId,
      laneId: task.task.laneId,
      laneName: task.task.dropped === null ? (place?.laneName ?? task.task.laneId) : 'Dropped',
      category: place?.category ?? null,
      place: [0, 0] as const,
    };
  });
