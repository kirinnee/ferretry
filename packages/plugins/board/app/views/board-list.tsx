/**
 * THE BOARD'S LIST (`?view=list`): one line a task, grouped by stage, groups that fold. It only SHOWS: no row has a button that
 * moves a task, a press opens the task as it does anywhere on the board.
 *
 * What waits for the owner is the first group and the only one whose rows carry the stage tag (in every other group the
 * group's name already says it). A group's number is what its stage holds, folded rows included; the head of what waits for the
 * owner says "2+" while an open stage still has a page to read. Wide and narrow are one row: its own width decides
 * (a phone, and the ferret's side panel), by a container query.
 */

import { plainWords } from '@ferretry/std';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type KeyboardEvent, type ReactElement, useSyncExternalStore } from 'react';

const NOT_ALL_READ = 'There may be more: not all tasks are read yet.';
/** The sentence when the finished tasks could not be read: Done is then missing, and it says so. */
const CLOSED_NOT_READ = 'The finished tasks could not be read.';

/** Arrow up and down move the focus from one row link to the next; Enter is the link's own. */
const moveBetweenRows = (event: KeyboardEvent<HTMLElement>): void => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const links = [
    ...(event.currentTarget.closest('[data-board-list]')?.querySelectorAll<HTMLElement>('[data-list-link]') ?? []),
  ];
  const next = links[links.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
};
import { ItemNumber, RouteLink } from '@ferretry/app/ui';
import { formatTaskRef } from '../../contract/index.ts';
import { taskNumberFacts } from '../lib/number-facts.ts';
import { type BoardModel, DESKTOP_PAGE, PHONE_PAGE } from '../lib/board-model.ts';
import { type ListGroup, listGroups } from '../lib/board-list.ts';
import { type BoardListFolds, boardListFolds } from '../lib/board-list-folds.ts';
import { ageLabel, peopleLabel, taskSegments } from '../lib/board-present.ts';
import { goesOnWords } from '../lib/discovery-links.ts';
import type { BoardListRow } from '../lib/board-view.ts';
import { type BoardTaskEnv, ShowMore } from './board-views.tsx';

/** The one small word a row may carry, in this order: where the work of an answered Discovery goes on, blocked, moved back (a ferret put the task back a stage; the reason is on the task), how many helper tasks are done, the PR. */
const wordOf = (row: BoardListRow, env: BoardTaskEnv): string | null => {
  const segments = taskSegments(row.card.task, {
    names: env.names,
    now: env.now,
    category: row.category,
    machine: null,
  });
  const blocked = segments.find(entry => entry.key === 'blocked');
  const goesOn = goesOnWords(row.card.task);
  if (goesOn !== null) return goesOn;
  if (blocked !== undefined) return 'blocked';
  if (row.card.task.wentBack !== undefined) return 'moved back';
  const subs = segments.find(entry => entry.key === 'subs');
  if (subs !== undefined) return subs.text.replace('/', ' of ');
  const pr = segments.find(entry => entry.key === 'pr');
  return pr === undefined ? null : pr.text;
};

function ListLine({
  row,
  env,
  waits,
}: {
  readonly row: BoardListRow;
  readonly env: BoardTaskEnv;
  readonly waits: boolean;
}): ReactElement {
  const { task } = row.card;
  const who = peopleLabel(task, env.names);
  const age = ageLabel(task.lastTouchedAt, env.now) ?? '';
  const word = wordOf(row, env);
  const spoken = [
    task.title,
    waits ? row.laneName : null,
    word === 'blocked' || word === 'moved back' || word === goesOnWords(task) ? word : null,
    who === '' ? null : who,
    age === '' ? null : age,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
  return (
    <li
      className="fy-board-list__row"
      data-activity={task.activity}
      data-category={row.category ?? 'unplaced'}
      data-task={task.id}
      data-touch={env.touch === true ? '' : undefined}
    >
      <span aria-hidden="true" className="fy-board-list__sign" data-category={row.category ?? 'unplaced'} />
      <RouteLink
        aria-label={`${formatTaskRef({ id: task.id })} ${spoken}`}
        className="fy-board-list__link"
        data-list-link=""
        onKeyDown={moveBetweenRows}
        onNavigate={env.onNavigate}
        to={env.hrefFor(row.card)}
      >
        <span className="fy-board-list__title">{plainWords(task.title)}</span>
        <ItemNumber
          facts={taskNumberFacts(task, row.laneName)}
          kind="task"
          text={formatTaskRef({ id: task.id })}
          within
        />
      </RouteLink>
      {/* The stage tag and the small word: both are drawn at every width, each with a place of its own. */}
      <span className="fy-board-list__marks">
        {waits ? (
          <span className="fy-board-list__tag fy-board-pill" data-category={row.category ?? 'unplaced'}>
            {row.laneName}
          </span>
        ) : null}
        {word === null ? null : (
          <span className="fy-board-list__word" data-word={word === 'blocked' ? 'blocked' : ''}>
            {word}
          </span>
        )}
      </span>
      <span className="fy-board-list__who">{who}</span>
      <span className="fy-board-list__age">{age}</span>
    </li>
  );
}

export interface BoardListProps {
  readonly model: BoardModel;
  /** Closed tasks, read to fill the Done group; empty until read. */
  readonly closed?: BoardModel;
  readonly env: BoardTaskEnv;
  /** The closed read has not answered: no task is not yet known to be missing. */
  readonly loading?: boolean;
  /** The closed read failed: the Done group is then missing, and the list says so in one line. */
  readonly closedFailed?: boolean;
  /** Which board's folds these are: the pinned project's id, or "all". */
  readonly boardKey: string;
  /** A filter is on: an empty list then says so and offers to clear it. */
  readonly filtered?: boolean;
  readonly onClearFilter?: () => void;
  readonly folds?: BoardListFolds;
}

export function BoardList({
  model,
  closed,
  env,
  loading = false,
  closedFailed = false,
  boardKey,
  filtered = false,
  onClearFilter,
  folds = boardListFolds,
}: BoardListProps): ReactElement {
  const chosen = useSyncExternalStore(folds.subscribe, folds.snapshot, folds.snapshot)[boardKey];
  const groups = listGroups(closed === undefined ? [model] : [model, closed]);
  const empty = groups.length === 0;
  const noTask = !loading && empty;
  const foldedOf = (group: ListGroup): boolean => chosen?.[group.id] ?? group.foldedAtStart;
  // The closed tasks are still being read and nothing is open: that is not an empty board, so it does not say so.
  if (empty && loading)
    return (
      <div className="fy-board-list" data-board-list="">
        <p className="fy-board-empty" role="status">
          Reading the tasks…
        </p>
      </div>
    );
  if (empty)
    return (
      <div className="fy-board-list" data-board-list="">
        <p className="fy-board-empty">
          {filtered ? (
            <>
              No task fits.{' '}
              {onClearFilter === undefined ? null : (
                <button className="fy-board__retry" onClick={onClearFilter} type="button">
                  Clear the filter
                </button>
              )}
            </>
          ) : (
            ((noTask ? env.emptyState : undefined) ?? 'No tasks match.')
          )}
        </p>
      </div>
    );
  return (
    <div className="fy-board-list" data-board-list="">
      {closedFailed ? (
        <p className="fy-board-list__note" role="status">
          {CLOSED_NOT_READ}
        </p>
      ) : null}
      {groups.map(group => {
        const folded = foldedOf(group);
        const Chevron = folded ? ChevronRight : ChevronDown;
        return (
          <section
            aria-label={group.title}
            className="fy-board-list__group"
            data-folded={folded ? '' : undefined}
            data-group={group.id}
            key={group.id}
          >
            <h2 className="fy-board-list__head">
              <button
                aria-expanded={!folded}
                className="fy-board-list__fold"
                data-fold={group.id}
                onClick={() => folds.set(boardKey, group.id, !folded)}
                type="button"
              >
                <Chevron aria-hidden="true" size={14} />
                <span className="fy-board-list__group-name">{group.title}</span>
                <span className="fy-board-list__count" title={group.incomplete ? NOT_ALL_READ : undefined}>
                  {group.incomplete ? `${String(group.total)}+` : group.total}
                  {group.incomplete ? <span className="sr-only"> {NOT_ALL_READ}</span> : null}
                </span>
              </button>
            </h2>
            {folded ? null : (
              <>
                <ul className="fy-board-list__rows">
                  {group.rows.map(row => (
                    <ListLine env={env} key={row.card.key} row={row} waits={group.waits} />
                  ))}
                </ul>
                {env.loadMore === undefined
                  ? null
                  : group.more.map(more => (
                      <ShowMore
                        count={
                          group.more.length === 1 && !group.incomplete ? group.total - group.rows.length : undefined
                        }
                        key={`${more.group.key}/${more.laneId}`}
                        onMore={() => env.loadMore?.(more.group, more.laneId)}
                        page={env.touch === true ? PHONE_PAGE : DESKTOP_PAGE}
                        variant="secondary"
                        what=""
                      />
                    ))}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
