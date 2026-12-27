/**
 * THE BOARD'S VIEWS of one model: Kanban (the default), Table (see `board-table.tsx`), Tree, Dependencies and Archive.
 *
 * Every view draws the same `BoardTask`; they differ only in how the tasks are arranged. The page owns
 * the data and hands each view a `BoardTaskEnv`, so a view never reads the network. The views are READ-ONLY:
 * nothing is draggable and no lane takes a drop, the board moves its own tasks.
 */

import { formatTaskRef } from '../../contract/index.ts';
import { useBackgroundLoad } from '@ferretry/app/ui';
import { type ReactNode, useMemo } from 'react';
import type { BoardModel } from '../lib/board-model.ts';
import type { FerretNames } from '../lib/board-present.ts';
import {
  ARCHIVE_PAGE,
  type BoardTaskOf,
  type BoardTaskPlace,
  type BoardGroupOf,
  buildTree,
  flattenTree,
  groupTaskCount,
} from '../lib/board-view.ts';
import { BoardTask } from './board-task.tsx';
import { BoardIcon } from './board-icons.tsx';
import { BoardLane } from './board-lane.tsx';
import { BoardProject, type BoardProjectFocus } from './board-project-head.tsx';
import { archiveRowsOf, TableRows } from './board-table.tsx';

/** What every view needs to draw and wire a task. */
export interface BoardTaskEnv {
  /** The page's empty-state action, when private tasks are filtered out. */
  readonly emptyState?: ReactNode;
  readonly names: FerretNames;
  readonly now: number;
  readonly showMachine: boolean;
  readonly hrefFor: (task: BoardTaskOf) => string;
  readonly onNavigate: (to: string) => void;
  readonly places: ReadonlyMap<string, BoardTaskPlace>;
  /** A phone: thumb-sized tasks. */
  readonly touch?: boolean;
  /** Reads the next page of one lane of a board ("Show more"); absent, no lane offers it. */
  readonly loadMore?: (group: BoardGroupOf, laneId: string) => void;
  /** Reads the next page of every lane that has one; `moreAny` says some lane has. */
  readonly loadMoreAll?: () => void;
  readonly moreAny?: boolean;
}

/** The last row of a lane (or a list) that has another page: one press reads it. */
export function ShowMore({
  onMore,
  what,
  count,
  page,
  variant = 'ghost',
}: {
  readonly onMore: () => void;
  readonly what: string;
  /** How many are still to show, when that is known: the button then says "Show 66 more". */
  readonly count?: number | undefined;
  /** How many one press reads (50 on a computer, 25 on a phone): with more left than that, the button says so and does not promise them all. */
  readonly page?: number | undefined;
  readonly variant?: 'ghost' | 'secondary';
}) {
  const known = count !== undefined && count > 0;
  // One press reads one page: with more left than that the button says the page and what is left, never all of it.
  const label = known
    ? page !== undefined && count > page
      ? `Show ${String(page)} more, ${String(count)} left`
      : `Show ${String(count)} more`
    : `Show more${what === '' ? '' : ` ${what}`}`;
  return (
    <li className="fy-board-lane__more" data-show-more="">
      <button className="kt-btn" data-variant={variant} onClick={onMore} type="button">
        {label}
      </button>
    </li>
  );
}

interface PlacedProps {
  readonly card: BoardTaskOf;
  readonly env: BoardTaskEnv;
  readonly lane?: string;
  readonly depth?: number;
}

export function PlacedTask({ card: task, env, lane, depth }: PlacedProps) {
  const place = env.places.get(task.key);
  return (
    <BoardTask
      card={task}
      category={place?.category ?? null}
      density="page"
      href={env.hrefFor(task)}
      names={env.names}
      now={env.now}
      onNavigate={env.onNavigate}
      showMachine={env.showMachine}
      touch={env.touch === true}
      {...(lane === undefined ? {} : { lane })}
      {...(depth === undefined ? {} : { depth })}
    />
  );
}

// ---------------------------------------------------------------------------------------------------
// Kanban
// ---------------------------------------------------------------------------------------------------

export interface KanbanViewProps {
  readonly model: BoardModel;
  readonly env: BoardTaskEnv;
  readonly projectName: (group: BoardGroupOf) => string;
  /** The Closed lane is not drawn (closed is hidden by default). */
  readonly hideClosed: boolean;
  /** The page's project filter, so a project's heading can narrow the board to it and back. */
  readonly focus?: BoardProjectFocus | undefined;
  /** False inside a project (its own page names it): no row "name N tasks" over the lanes. */
  readonly headed?: boolean;
}

function KanbanBoard({
  group,
  env,
  hideClosed,
}: {
  readonly group: BoardGroupOf;
  readonly env: BoardTaskEnv;
  readonly hideClosed: boolean;
}) {
  const lanes = hideClosed ? group.lanes.filter(lane => lane.category !== 'closed') : group.lanes;
  return (
    <div className="fy-board-kanban">
      {lanes.map(lane => (
        <BoardLane
          category={lane.category}
          count={lane.total}
          density="page"
          empty={lane.cards.length === 0 && lane.total === 0}
          key={lane.id}
          name={lane.name}
        >
          {lane.cards.length === 0 ? null : lane.cards.map(task => <PlacedTask card={task} env={env} key={task.key} />)}
          {lane.more && env.loadMore !== undefined ? (
            <ShowMore onMore={() => env.loadMore?.(group, lane.id)} what="" />
          ) : null}
        </BoardLane>
      ))}
    </div>
  );
}

/** One headed row of lanes per project (and machine): the project is always named, however few there are. */
export function KanbanView({ model, env, projectName, hideClosed, focus, headed = true }: KanbanViewProps) {
  const several = model.groups.length > 1;
  return (
    <div className="fy-board-rows">
      {model.groups.map(group => (
        <BoardProject
          count={groupTaskCount(group, hideClosed)}
          focus={focus}
          key={group.key}
          machine={model.multiMachine ? group.machine : null}
          name={projectName(group)}
          projectId={group.projectId}
          headed={headed}
          several={several}
        >
          <KanbanBoard env={env} group={group} hideClosed={hideClosed} />
        </BoardProject>
      ))}
    </div>
  );
}

function Empty({ children }: { readonly children: ReactNode }) {
  return <p className="fy-board-empty">{children}</p>;
}

// ---------------------------------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------------------------------

export interface TreeViewProps {
  readonly model: BoardModel;
  readonly env: BoardTaskEnv;
}

/** A lead's task with its sub-ferrets' tasks indented under it. */
export function TreeView({ model, env }: TreeViewProps) {
  const rows = useMemo(() => flattenTree(buildTree(model.cards)), [model.cards]);
  if (rows.length === 0) return <Empty>{env.emptyState ?? 'No tasks match.'}</Empty>;
  return (
    <ul className="fy-board-tree">
      {rows.map(row => (
        <PlacedTask
          card={row.card}
          depth={row.depth}
          env={env}
          key={row.card.key}
          lane={env.places.get(row.card.key)?.laneName ?? row.card.task.laneId}
        />
      ))}
      {env.moreAny === true && env.loadMoreAll !== undefined ? (
        <ShowMore onMore={() => env.loadMoreAll?.()} what="tasks" />
      ) : null}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------------------------------

export interface DependenciesViewProps {
  readonly model: BoardModel;
  readonly env: BoardTaskEnv;
}

/**
 * Every task that waits on another or is waited on, each with its blockers and the tasks it unblocks.
 * A list rather than a graph: the dependency lines are said in words under each task.
 */
export function DependenciesView({ model, env }: DependenciesViewProps) {
  const linked = model.cards.filter(task => task.task.blockedBy.length > 0 || task.task.blocks.length > 0);
  if (linked.length === 0)
    return <Empty>{(model.cards.length === 0 ? env.emptyState : undefined) ?? 'No task depends on another.'}</Empty>;
  return (
    <ul className="fy-board-deps">
      {linked.map(task => (
        <li className="fy-board-dep" key={task.key}>
          <ul className="fy-board-dep__card">
            <PlacedTask card={task} env={env} lane={env.places.get(task.key)?.laneName ?? task.task.laneId} />
          </ul>
          <p className="fy-board-dep__line">
            {task.task.blockedBy.length === 0 ? null : (
              <span data-dep="blocked-by">
                <BoardIcon name="blocked" /> waits on {task.task.blockedBy.map(formatTaskRef).join(', ')}
              </span>
            )}
            {task.task.blocks.length === 0 ? null : (
              <span data-dep="blocks">unblocks {task.task.blocks.map(formatTaskRef).join(', ')}</span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------------------------------

export interface ArchiveViewProps {
  /** Closed and dropped tasks, newest first, already narrowed by the search. */
  readonly shown: readonly BoardTaskOf[];
  readonly remaining: number;
  readonly total: number;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly onMore: () => void;
  readonly loading: boolean;
  /** No closed or dropped task exists under the current filters, whatever the search text says. */
  readonly none: boolean;
  readonly env: BoardTaskEnv;
}

/** Closed and dropped work, newest first, a page at a time, searchable. */
export function ArchiveView({ shown, remaining, total, query, onQuery, onMore, loading, none, env }: ArchiveViewProps) {
  useBackgroundLoad(loading);
  return (
    <div className="fy-board-archive">
      <input
        aria-label="Search the archive"
        className="fy-board-archive__search"
        onChange={event => onQuery(event.target.value)}
        placeholder="Search closed and dropped tasks"
        type="search"
        value={query}
      />
      {shown.length === 0 ? (
        loading ? null : (
          <Empty>
            {(none ? env.emptyState : undefined) ??
              (query.trim() === '' ? 'Nothing closed yet.' : 'No archived task matches.')}
          </Empty>
        )
      ) : (
        <TableRows env={env} rows={archiveRowsOf(shown, env)} />
      )}
      {remaining > 0 ? (
        <button className="kt-btn fy-board-archive__more" data-variant="ghost" onClick={onMore} type="button">
          Show {Math.min(remaining, ARCHIVE_PAGE)} more · {remaining} left of {total}
        </button>
      ) : null}
    </div>
  );
}
