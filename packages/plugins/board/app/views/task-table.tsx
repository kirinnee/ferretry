/**
 * THE TABLE (`?view=table`): one line for each task that goes on, and three things on it: its name, its type and its status (the owner, 28 Dec
 * 2026: "<task name> <status> THATS ALL"). The whole line opens the task. What was asked for stands on the task.
 */
import { SelectBox } from '@ferretry/app/ui';
import type { ReactElement, ReactNode } from 'react';
import { kindWord, WORK_KINDS } from '../../contract/index.ts';
import type { BoardModel } from '../lib/board-model.ts';
import type { BoardTaskOf } from '../lib/board-view.ts';
import { needsYouLeftOut, TABLE_STATUSES, type TableChoices, tableRows } from '../lib/task-table.ts';
import { type BoardTaskEnv, ShowMore } from './board-views.tsx';
import { TaskLine } from './task-line.tsx';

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

/** The lines under their three words, in the order given: the Table's, and the Tasks tab's beside a ferret. */
export function TaskLines({
  cards,
  hrefFor,
  onNavigate,
  children,
}: Pick<BoardTaskEnv, 'hrefFor' | 'onNavigate'> & {
  readonly cards: readonly BoardTaskOf[];
  /** What stands under the last line. */
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <>
      {cards.length === 0 ? null : (
        <div aria-hidden="true" className="fy-table__head">
          <span>Task</span>
          <span>Type</span>
          <span>Status</span>
        </div>
      )}
      <ul className="fy-table__rows">
        {cards.map(card => (
          <li className="fy-table__row" data-task={card.task.id} key={card.key}>
            <TaskLine onNavigate={onNavigate} task={card.task} to={hrefFor(card)} />
          </li>
        ))}
        {children}
      </ul>
    </>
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
      {rows.length > 0 || failed ? null : (
        <p className="fy-board-empty" role="status">
          {loading ? 'Reading the tasks…' : none}
        </p>
      )}
      <TaskLines cards={rows.map(({ row }) => row.card)} hrefFor={env.hrefFor} onNavigate={env.onNavigate}>
        {more && env.loadMoreAll !== undefined ? (
          <ShowMore onMore={env.loadMoreAll} variant="secondary" what="tasks" />
        ) : null}
      </TaskLines>
    </div>
  );
}
