/**
 * THE PER-CHAT "TASKS" TAB: the board filtered to this ferret, drawn small, as the Board, a List or the Table.
 *
 * Every view draws the same tasks (`chatDrawn`), so switching changes how they are arranged and nothing else:
 *  - **List** (the default): the focus task, the tasks it owns (one collapsible lane each), then the tasks its
 *    sub-ferrets hold as a mini tree.
 *  - **Board**: one narrow column per lane that holds one of this ferret's tasks, scrolling
 *    sideways, snapping a column at a time.
 *  - **Table**: the board page's own lines and order (`TaskLines`), without its choices: the tab already says whose tasks these are.
 *
 * The tab has two sizes, one renderer: `side` in the Info panel, and `page` when the host lets it fill the chat
 * (`onExpand`), where the same tasks and lanes are drawn at the Board page's density. "Show private" is the
 * Board page's own toggle and filter: off, only the owner's tasks are drawn; on, an agent task sits under the
 * human task it serves.
 *
 * A task opens as a tab of its own beside the chat (a page on a phone), never over it. "Add to chat" is a task action:
 * it puts the task's `&F18` into THIS session's draft. The tab is READ-ONLY: a task has no owner buttons (no Done,
 * no Not good, no lane menu), cannot be dragged and no lane takes a drop. The owner answers in the agenda.
 */

import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { formatTaskRef } from '../../contract/index.ts';
import { Columns3, List, Maximize2, Minimize2, Table2 } from 'lucide-react';
import { type ReactElement, useState } from 'react';
import { Loading } from '@ferretry/app/ui';
import { type BoardChat, chatDrawn } from '../lib/board-chat.ts';
import { NO_BOARD_FILTERS } from '../lib/board-model.ts';
import { ferretNamer } from '../lib/board-present.ts';
import type { BoardSideView } from '../lib/board-side-view.ts';
import { BOARD_VIEW_LABEL, type BoardTaskOf } from '../lib/board-view.ts';
import { BOARD_BASES } from '../lib/board-view-memory.ts';
import { useAddToChat } from '../lib/add-to-chat.ts';
import type { FerretScope } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { inTableOrder } from '../lib/task-table.ts';
import { BoardTask, type BoardDensity } from './board-task.tsx';
import { InternalToggle } from './board-filters.tsx';
import { BoardLane } from './board-lane.tsx';
import { TaskLines } from './task-table.tsx';

export interface BoardSideTabProps {
  readonly chat: BoardChat;
  /** The session the tab belongs to: "Add to chat" lands in its composer and nowhere else. */
  readonly scope: FerretScope;
  /** Ferret callsigns by session id. */
  readonly callsigns: ReadonlyMap<string, string>;
  readonly now: number;
  readonly view: BoardSideView;
  readonly onView: (view: BoardSideView) => void;
  /** `side` in the Info panel; `page` when the tab fills the chat. */
  readonly density?: BoardDensity;
  /** "Show private" on or off. */
  readonly onAgents: (agents: boolean) => void;
  /** Expands the tab to the whole chat (at `side`) or collapses it back to the panel (at `page`); absent: no button. */
  readonly onExpand?: () => void;
}

const VIEW_ICON: Readonly<Record<BoardSideView, typeof List>> = { kanban: Columns3, list: List, table: Table2 };

function ViewToggle({
  view,
  onView,
}: {
  readonly view: BoardSideView;
  readonly onView: (view: BoardSideView) => void;
}): ReactElement {
  return (
    <fieldset aria-label="How the tasks are arranged" className="fy-board-side__views" data-board-side-views={view}>
      {BOARD_BASES.map(id => {
        const Icon = VIEW_ICON[id];
        return (
          <button
            aria-pressed={view === id}
            className="fy-board-side__view"
            data-view={id}
            key={id}
            onClick={() => onView(id)}
            type="button"
          >
            <Icon aria-hidden="true" size={12} />
            {BOARD_VIEW_LABEL[id]}
          </button>
        );
      })}
    </fieldset>
  );
}

function Toolbar({
  chat,
  density,
  view,
  onView,
  onAgents,
  onExpand,
}: Pick<BoardSideTabProps, 'chat' | 'view' | 'onView' | 'onAgents' | 'onExpand'> & {
  readonly density: BoardDensity;
}): ReactElement {
  const expanded = density === 'page';
  const Icon = expanded ? Minimize2 : Maximize2;
  return (
    <div className="fy-board-side__bar" data-board-side-bar="">
      <ViewToggle onView={onView} view={view} />
      {chat.splitsAgents ? (
        <InternalToggle
          filters={{ ...NO_BOARD_FILTERS, agents: chat.agents }}
          onChange={next => onAgents(next.agents)}
        />
      ) : null}
      {onExpand === undefined ? null : (
        <button
          aria-label={expanded ? 'Collapse the tasks back to the panel' : 'Expand the tasks to the whole chat'}
          className="fy-board-side__expand"
          data-board-side-expand={expanded ? 'collapse' : 'expand'}
          onClick={onExpand}
          title={expanded ? 'Collapse' : 'Expand'}
          type="button"
        >
          <Icon aria-hidden="true" size={14} />
        </button>
      )}
    </div>
  );
}

export function BoardSideTab({
  chat,
  scope,
  callsigns,
  now,
  view,
  onView,
  density = 'side',
  onAgents,
  onExpand,
}: BoardSideTabProps): ReactElement {
  const { cards: tasks, status } = chat;
  const names = ferretNamer(callsigns);
  const [message, setMessage] = useState('');
  const addReference = useAddToChat();
  const addToChat = (task: BoardTaskOf): void => {
    setMessage(addReference(scope.ferret, formatTaskRef(task.task)));
  };
  const draw = (task: BoardTaskOf, extra: { readonly depth?: number; readonly lane?: string } = {}): ReactElement => {
    const place = tasks.places.get(task.key);
    return (
      <BoardTask
        card={task}
        category={place?.category ?? null}
        density={density}
        href={taskPagePath(task.task.id)}
        depth={extra.depth ?? (tasks.under.has(task.key) ? 1 : undefined)}
        key={task.key}
        names={names}
        now={now}
        onAddToChat={addToChat}
        onNavigate={navigateTo}
        showMachine={false}
        {...(extra.lane === undefined ? {} : { lane: extra.lane })}
      />
    );
  };

  return (
    <section
      aria-label="This ferret's tasks"
      className="fy-board-side"
      data-board-side=""
      data-density={density}
      data-view={view}
    >
      <p className={message === '' ? 'sr-only' : 'fy-board-side__status'} data-board-side-status="" role="status">
        {message}
      </p>
      {density === 'page' ? (
        <h2 className="fy-board-side__title">
          This ferret's tasks <span className="fy-board-side__total">{tasks.total}</span>
        </h2>
      ) : null}
      {tasks.total > 0 || chat.splitsAgents || density === 'page' ? (
        <Toolbar chat={chat} density={density} onAgents={onAgents} onExpand={onExpand} onView={onView} view={view} />
      ) : null}
      {tasks.total === 0 ? (
        status === 'error' ? (
          <p className="fy-board-empty" role="alert">
            {chat.newerFile === true ? NEWER_FILE_WORDS : 'The board could not be read.'}{' '}
            <button className="fy-board__retry" onClick={chat.refresh} type="button">
              Try again
            </button>
          </p>
        ) : status === 'ready' ? (
          <p className="fy-board-empty" data-board-side-empty="">
            {tasks.hiddenAgents === 0
              ? 'This ferret has no tasks.'
              : `No tasks of your own yet. ${tasks.hiddenAgents} agent ${tasks.hiddenAgents === 1 ? 'task is' : 'tasks are'} hidden.`}
          </p>
        ) : (
          <Loading kind="panel" label="Reading the board…" />
        )
      ) : view === 'kanban' ? (
        <div className={density === 'page' ? 'fy-board-kanban' : 'fy-board-side__kanban'} data-board-side-kanban="">
          {tasks.lanes.map(lane => (
            <BoardLane
              category={lane.category}
              count={lane.cards.length}
              density={density}
              key={lane.key}
              name={lane.name}
            >
              {lane.cards.map(task => draw(task))}
            </BoardLane>
          ))}
        </div>
      ) : view === 'table' ? (
        <div className="fy-table" data-board-side-table="">
          <TaskLines
            cards={[...chatDrawn(tasks)].sort((one, other) => inTableOrder(one.task, other.task))}
            hrefFor={({ task }) => taskPagePath(task.id)}
            onNavigate={navigateTo}
          />
        </div>
      ) : (
        <>
          {tasks.shownFocus === null ? null : (
            <BoardLane
              category={tasks.places.get(tasks.shownFocus.key)?.category ?? null}
              count={1}
              density={density}
              name="Focus"
            >
              {draw(tasks.shownFocus)}
            </BoardLane>
          )}
          {tasks.owned.map(group => (
            <BoardLane
              category={tasks.places.get(group.cards[0]?.key ?? '')?.category ?? null}
              count={group.cards.length}
              density={density}
              key={group.key}
              name={`Owned · ${group.laneName}`}
            >
              {group.cards.map(task => draw(task))}
            </BoardLane>
          ))}
          {tasks.children.length === 0 ? null : (
            <BoardLane category={null} count={tasks.children.length} density={density} name="Sub-ferrets">
              {tasks.children.map(row =>
                draw(row.card, {
                  depth: row.depth,
                  lane: tasks.places.get(row.card.key)?.laneName ?? row.card.task.laneId,
                }),
              )}
            </BoardLane>
          )}
        </>
      )}
    </section>
  );
}
