/**
 * THE TABLE (`?view=table`): one line for each task that goes on, and three things on it: its name, its type and its status (the owner, 28 Dec
 * 2026: "<task name> <status> THATS ALL and open the card for more info"). The whole line opens the task. What was asked for stands on the task.
 */
import { RouteLink, SelectBox } from '@ferretry/app/ui';
import type { ReactElement } from 'react';
import { kindWord, WORK_KINDS } from '../../contract/index.ts';
import type { BoardModel } from '../lib/board-model.ts';
import { WORK_KIND_HINT } from '../lib/board-work-lanes.ts';
import {
  NEEDS_YOU,
  needsYouLeftOut,
  TABLE_STATUSES,
  type TableChoices,
  type TableRow,
  tableRows,
} from '../lib/task-table.ts';
import { type BoardTaskEnv, ShowMore } from './board-views.tsx';

function Line({ line, env }: { readonly line: TableRow; readonly env: BoardTaskEnv }): ReactElement {
  const { task } = line.row.card;
  return (
    <li className="fy-table__row" data-task={task.id}>
      <RouteLink
        className="fy-table__line"
        onNavigate={env.onNavigate}
        title={task.title}
        to={env.hrefFor(line.row.card)}
      >
        <span className="fy-table__name">{task.title}</span>{' '}
        <span className="fy-table__facts">
          <span title={WORK_KIND_HINT[line.kind]}>{kindWord(line.kind)}</span>{' '}
          <span aria-hidden="true" className="fy-table__dot">
            ·
          </span>{' '}
          <span className="fy-table__status" data-needs-you={line.status === NEEDS_YOU ? '' : undefined}>
            {line.words}
          </span>
        </span>
      </RouteLink>
    </li>
  );
}

interface ChoiceProps {
  readonly choices: TableChoices;
  readonly onChoose: (next: TableChoices) => void;
}

function Choices({ choices, onChoose }: ChoiceProps): ReactElement {
  return (
    <div className="fy-table__choices">
      <fieldset aria-label="Whose tasks" className="fy-board__scope">
        {([true, false] as const).map(mine => (
          <button
            aria-pressed={choices.mine === mine}
            className="fy-board__scope-option"
            data-table-mine={String(mine)}
            key={String(mine)}
            onClick={() => onChoose({ ...choices, mine })}
            title={mine ? 'Without the steps the ferrets made for themselves' : 'The ferrets’ own steps too'}
            type="button"
          >
            {mine ? 'Asked by me' : 'All'}
          </button>
        ))}
      </fieldset>
      <SelectBox
        className={`fy-board-filters__select${choices.kind === null ? '' : ' is-set'}`}
        label="Type"
        onChange={next => onChoose({ ...choices, kind: WORK_KINDS.find(kind => kind === next) ?? null })}
        options={[
          { value: '', label: 'Any type' },
          ...WORK_KINDS.map(kind => ({ value: kind, label: kindWord(kind) })),
        ]}
        value={choices.kind ?? ''}
      />
      <SelectBox
        className={`fy-board-filters__select${choices.status === null ? '' : ' is-set'}`}
        label="Status"
        onChange={next => onChoose({ ...choices, status: next === '' ? null : next })}
        options={[
          { value: '', label: 'Any status' },
          ...TABLE_STATUSES.map(status => ({ value: status, label: status })),
        ]}
        value={choices.status ?? ''}
      />
    </div>
  );
}

export function TaskTable({
  models,
  env,
  choices,
  onChoose,
  loading = false,
  failed = false,
}: ChoiceProps & {
  /** What was read: the open tasks, and the finished ones while they are asked for. */
  readonly models: readonly BoardModel[];
  readonly env: BoardTaskEnv;
  /** The read of the finished ones has not answered, or failed. */
  readonly loading?: boolean;
  readonly failed?: boolean;
}): ReactElement {
  const rows = tableRows(models, choices);
  const leftOut = needsYouLeftOut(models, choices);
  const more = models.some(model => model.groups.some(group => group.lanes.some(lane => lane.more)));
  const narrowed = choices.kind !== null || choices.status !== null;
  const none = more
    ? 'Nothing among the tasks read so far.'
    : narrowed
      ? 'No task fits.'
      : choices.mine
        ? 'Nothing you asked for goes on right now.'
        : 'No task goes on right now.';
  return (
    <div className="fy-table" data-board-table="">
      <Choices choices={choices} onChoose={onChoose} />
      {leftOut === 0 ? null : (
        <p className="fy-table__note" role="status">
          <button
            className="fy-table__left-out"
            onClick={() => onChoose({ ...choices, kind: null, status: null })}
            title="Shows every type and status"
            type="button"
          >
            {leftOut === 1 ? '1 more needs you' : `${String(leftOut)} more need you`}
          </button>
        </p>
      )}
      {failed ? (
        <p className="fy-table__note" role="alert">
          The finished tasks could not be read.
        </p>
      ) : null}
      {rows.length === 0 ? (
        failed ? null : (
          <p className="fy-board-empty" role="status">
            {loading ? 'Reading the tasks…' : none}
          </p>
        )
      ) : (
        <div aria-hidden="true" className="fy-table__head">
          <span>Task</span>
          <span>Type</span>
          <span>Status</span>
        </div>
      )}
      <ul className="fy-table__rows">
        {rows.map(line => (
          <Line env={env} key={line.row.card.key} line={line} />
        ))}
        {more && env.loadMoreAll !== undefined ? (
          <ShowMore onMore={env.loadMoreAll} variant="secondary" what="tasks" />
        ) : null}
      </ul>
    </div>
  );
}
