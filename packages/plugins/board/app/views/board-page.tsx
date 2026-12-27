/**
 * THE BOARD PAGE (`/board`): every task on the machine as lanes.
 *
 * It owns what the views must not: the reads (the U10 board store, once per kind of read) and the filters in
 * the URL. The page is READ-ONLY for the owner: no drag between lanes, no lane menu, no "Add task", no
 * "Lanes ✎" editor link — the board runs itself and the owner answers in the agenda. What stays are the
 * reading aids: the view switch, the filters, "Show private", the scope toggle and the theme switch. Everything
 * drawn is `BoardTask`, `BoardLane`, `BoardCountsBar` and `BoardFilterBar`, which the phone and the side pane reuse.
 */

import { type BoardActivityFilter, type BoardProjectId, UNFILED_PROJECT_ID } from '../../contract/index.ts';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EmptyFerret, Loading, StaleMark } from '@ferretry/app/ui';
import {
  type BoardBase,
  type BoardViewMemory,
  askedBoardView,
  boardBaseIn,
  boardViewIn,
  boardViewMemory,
} from '../lib/board-view-memory.ts';
import { BoardViewSwitch } from './board-view-switch.tsx';
import { useBoard, useBoardFilters, useBoardProjects, type BoardMachine } from '../hooks/use-board.ts';
import { useNow } from '@ferretry/app/ui';
import { useWayBack } from '../hooks/use-way-back.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonId, FerretScope } from '../lib/machine.ts';
import {
  type BoardFilters,
  boardFiltersToSearch,
  DESKTOP_PAGE,
  NO_BOARD_FILTERS,
  PHONE_PAGE,
  showsAgents,
} from '../lib/board-model.ts';
import { ferretNamer } from '../lib/board-present.ts';
import { withKnownProjects } from '../lib/board-known-projects.ts';
import { mayClaimNoPublicTasks } from '../lib/private-offer.ts';
import { readableLane } from '../lib/board-phone.ts';
import {
  archivePage,
  archiveRows,
  type BoardGroupOf,
  type BoardViewId,
  taskPlaces,
  unnamedProjects,
  laneNames,
} from '../lib/board-view.ts';
import { boardTaskPath } from '../lib/paths.ts';
import { BoardCountsBar } from './board-counts.tsx';
import { DEFAULT_SUMMARY_WINDOW, parseSummaryWindow, type SummaryWindow } from '../lib/board-summary.ts';
import { BoardFilterPanel, BoardFilterSheet, BoardFilterToggle } from './board-filters.tsx';
import { BoardNotice } from './board-notice.tsx';
import { BoardProject, type BoardProjectFocus } from './board-project-head.tsx';
import { PhoneKanban } from './board-phone.tsx';
import { BoardDetail } from './detail/board-detail.tsx';
import { TableView } from './board-table.tsx';
import { ArchiveView, type BoardTaskEnv, DependenciesView, KanbanView, TreeView } from './board-views.tsx';

export interface BoardPageProps {
  readonly store: DaemonBoardStore;
  /** Every paired machine, in the order the shell shows them. */
  readonly machines: readonly BoardMachine[];
  /** Ferret callsigns by session id; a ferret not listed is named by the start of its id. */
  readonly callsigns: ReadonlyMap<string, string>;
  /** The URL's query string, with or without the leading `?`. */
  readonly search: string;
  /** Writes a new query string (no `?`) to the URL; the filters and the view live there. */
  readonly onSearch: (search: string) => void;
  readonly onNavigate: (to: string) => void;
  /** A fixed clock for the age labels; the live page re-reads the time every 30 seconds. */
  readonly now?: number;
  /** The task the address names (`/d/<id>/board/<taskId>`); it opens as a drawer, or a page on a phone. */
  readonly openCard?: { readonly daemonId: DaemonId; readonly taskId: string } | null;
  /** A phone: one lane at a time under a chip strip, the filters in a bottom sheet, rows sized for a thumb. */
  readonly phone?: boolean;
  /** Where this device's Board | List choice is kept; absent: the one the app shares. */
  readonly viewMemory?: BoardViewMemory;
  /**
   * The chat the reader came from. When there is one the page opens on THAT ferret's tasks, with a one-tap
   * "All tasks" to widen it; a ferret or "All cards" choice in the URL always wins.
   */
  readonly origin?: FerretScope | null;
  /**
   * The project this page is pinned to (a project's own Board tab). Its query names that project from the first render and
   * whatever the address says, no project picker or "only this project" control is drawn, and "Clear" keeps it.
   */
  readonly pinProject?: BoardProjectId | null;
}

const NO_MACHINES: readonly BoardMachine[] = [];

/** "This ferret | All tasks": the one-tap widening of a board that opened on the chat the reader came from. */
function ScopeToggle({
  ferret,
  scoped,
  onChange,
}: {
  readonly ferret: string;
  readonly scoped: boolean;
  /** True to widen to every task, false to narrow back to the ferret. */
  readonly onChange: (all: boolean) => void;
}) {
  return (
    <fieldset aria-label="Which tasks" className="fy-board__scope" data-board-scope={scoped ? 'ferret' : 'all'}>
      <button
        aria-pressed={scoped}
        className="fy-board__scope-option"
        data-scope="ferret"
        onClick={() => onChange(false)}
        title={`Only ${ferret}'s tasks`}
        type="button"
      >
        {ferret}
      </button>
      <button
        aria-pressed={!scoped}
        className="fy-board__scope-option"
        data-scope="all"
        onClick={() => onChange(true)}
        type="button"
      >
        All tasks
      </button>
    </fieldset>
  );
}

export function BoardPage({
  store,
  machines,
  callsigns,
  search,
  onSearch,
  onNavigate,
  now: fixedNow,
  openCard: openTask = null,
  phone = false,
  viewMemory = boardViewMemory,
  origin = null,
  pinProject = null,
}: BoardPageProps) {
  const params = useMemo(() => new URLSearchParams(search), [search]);
  // The ferret the page opens on: the chat's, unless the URL names a ferret or asked for every task.
  const scopeFerret = origin?.ferret ?? null;
  const defaultScoped = scopeFerret !== null && params.get('cards') !== 'all' && params.get('ferret') === null;
  const filterSearch = useMemo(() => {
    if (!defaultScoped && pinProject === null) return search;
    const next = new URLSearchParams(search);
    if (defaultScoped) next.set('ferret', scopeFerret);
    if (pinProject !== null) next.set('project', pinProject);
    return next.toString();
  }, [defaultScoped, pinProject, scopeFerret, search]);
  // An address that names a view wins and changes nothing that is remembered; else this device's last choice; else the List on a phone.
  const remembered = useSyncExternalStore(viewMemory.subscribe, viewMemory.snapshot, viewMemory.snapshot);
  const view = boardViewIn({ asked: askedBoardView(params.get('view')), remembered, phone });
  const window = parseSummaryWindow(params.get('window'));
  const archive = view === 'archive';

  const writeParams = useCallback(
    (next: URLSearchParams) => {
      onSearch(next.toString());
    },
    [onSearch],
  );
  const writeFilters = useCallback(
    (filterSearch: string) => {
      const next = new URLSearchParams(filterSearch);
      for (const key of ['view', 'window', 'at']) {
        const kept = params.get(key);
        if (kept !== null) next.set(key, kept);
      }
      // Dropping the ferret is a choice that has to stick, or the default would bring it straight back.
      if (scopeFerret !== null) {
        if (next.get('ferret') === null) next.set('cards', 'all');
        else next.delete('cards');
      }
      writeParams(next);
    },
    [params, scopeFerret, writeParams],
  );
  const [filters, setFilters] = useBoardFilters(filterSearch, writeFilters);
  const scoped = scopeFerret !== null && filters.ferret === scopeFerret;
  // The big screen's Filters button sits on the toolbar line; its fields open under that line.
  const [filtersOpen, setFiltersOpen] = useState(false);
  /** A visit (Tree, Dependencies, Archive): the address only, nothing is remembered. */
  const setView = (next: BoardViewId): void => {
    const nextParams = new URLSearchParams(params);
    nextParams.set('view', next);
    writeParams(nextParams);
  };
  /** Board or List chosen: remembered for this device, and the address's own view is dropped so the choice is what shows. */
  const chooseBase = (next: BoardBase): void => {
    viewMemory.set(next);
    const nextParams = new URLSearchParams(params);
    nextParams.delete('view');
    writeParams(nextParams);
  };
  const setLane = (laneId: string): void => {
    const nextParams = new URLSearchParams(params);
    nextParams.set('at', laneId);
    writeParams(nextParams);
  };
  const setWindow = (next: SummaryWindow): void => {
    const nextParams = new URLSearchParams(params);
    if (next === DEFAULT_SUMMARY_WINDOW) nextParams.delete('window');
    else nextParams.set('window', next);
    writeParams(nextParams);
  };

  // The page's own read: what is open. The Archive keeps it for the header's numbers.
  const openFilters = useMemo<BoardFilters>(
    () => (archive ? { ...filters, state: 'open' } : filters),
    [archive, filters],
  );
  // A page at a time: a phone reads the one lane under its strip (25 tasks), a desktop each lane that holds any (50).
  const atLane = readableLane(params.get('at'), openFilters.state);
  // The lane under the strip narrows the read ONLY where that strip stands (the Board on a phone): the List and every other view read every lane,
  // so a lane left in the address never hides what waits for the owner. The address keeps it, and the Board comes back on its lane.
  const laneStands = phone && view === 'kanban' && atLane !== null;
  const pageScope = useMemo(
    () => ({
      limit: phone ? PHONE_PAGE : DESKTOP_PAGE,
      ...(laneStands && atLane !== null ? { laneIds: [atLane] } : {}),
    }),
    [phone, laneStands, atLane],
  );
  const board = useBoard(store, machines, openFilters, { scope: pageScope });
  // The Archive's two extra reads; an empty machine list reads nothing.
  const wantClosed = (archive && filters.state !== 'dropped') || view === 'list';
  const wantDropped = archive && filters.state !== 'closed';
  const closedFilters = useMemo<BoardFilters>(() => ({ ...filters, state: 'closed' }), [filters]);
  const droppedFilters = useMemo<BoardFilters>(() => ({ ...filters, state: 'dropped' }), [filters]);
  const archiveScope = useMemo(() => ({ limit: phone ? PHONE_PAGE : DESKTOP_PAGE }), [phone]);
  const closed = useBoard(store, wantClosed ? machines : NO_MACHINES, closedFilters, { scope: archiveScope });
  const dropped = useBoard(store, wantDropped ? machines : NO_MACHINES, droppedFilters, { scope: archiveScope });

  const connections = useMemo(() => machines.map(machine => machine.connection), [machines]);
  const projects = useBoardProjects(store, connections);
  const now = useNow(fixedNow);
  const names = useMemo(() => ferretNamer(callsigns), [callsigns]);

  const model = board.model;
  // Every project the machines are known to have keeps its place, also with no task in what was read.
  const kanbanModel = useMemo(() => {
    if (view !== 'kanban') return model;
    const known = board.machines.map(read => ({
      daemonId: read.daemonId,
      name: read.machine,
      // A machine that has not answered holds tasks the page cannot see: no row for it, never "0 tasks".
      listed: read.status === 'ready' ? (projects.get(read.daemonId)?.projects ?? []).map(project => project.id) : null,
      lanes: read.lanes,
    }));
    return withKnownProjects(model, known, openFilters, phone);
  }, [phone, view, model, board.machines, openFilters, projects]);

  const unnamed = useMemo(
    () =>
      unnamedProjects(
        [...kanbanModel.groups, ...closed.model.groups, ...dropped.model.groups],
        (daemonId, projectId) => {
          const state = projects.get(daemonId);
          return state?.projects != null || state?.keptNames.some(kept => kept.id === projectId) === true;
        },
      ),
    [kanbanModel, closed.model, dropped.model, projects],
  );
  const projectNames = useMemo(() => {
    const byId = new Map<string, string>([[UNFILED_PROJECT_ID, 'Unfiled'], ...unnamed]);
    for (const state of projects.values())
      for (const project of state.projects ?? state.keptNames) byId.set(project.id, project.name);
    return byId;
  }, [projects, unnamed]);
  const projectName = useCallback(
    (group: BoardGroupOf): string => projectNames.get(group.projectId) ?? group.projectId.slice(0, 8),
    [projectNames],
  );

  // Each view's own reads: the Archive reads closed and dropped, the List adds closed, the rest read the board.
  const claimNoPublic = mayClaimNoPublicTasks({
    privateShown: showsAgents(filters),
    oneLane: laneStands,
    reads: archive
      ? [...(wantClosed ? [closed] : []), ...(wantDropped ? [dropped] : [])]
      : view === 'list'
        ? [board, closed]
        : [board],
  });
  const places = useMemo(() => {
    if (!archive) return taskPlaces(model);
    return new Map([...taskPlaces(closed.model), ...taskPlaces(dropped.model)]);
  }, [archive, model, closed.model, dropped.model]);

  // A phone can dismiss a machine's error; it comes back if the machine says something else.
  const [dismissedErrors, setDismissedErrors] = useState<ReadonlySet<string>>(() => new Set());

  // ----- what the views are given -------------------------------------------------------------------
  const env = useMemo<BoardTaskEnv>(
    () => ({
      names,
      now,
      showMachine: model.multiMachine || machines.length > 1,
      touch: phone,
      emptyState: !claimNoPublic ? undefined : (
        <span data-private-empty="">
          No public tasks in this view.{' '}
          <button className="fy-board__retry" onClick={() => setFilters({ ...filters, agents: true })} type="button">
            Show private tasks
          </button>
        </span>
      ),
      loadMore: (group: BoardGroupOf, laneId: string) =>
        (group.lanes.find(lane => lane.id === laneId)?.category === 'closed' ? closed : board).loadMore(
          group.daemonId,
          group.projectId,
          laneId,
        ),
      loadMoreAll: () => {
        board.loadMoreAll();
        closed.loadMoreAll();
      },
      moreAny: model.groups.some(group => group.lanes.some(lane => lane.more)),
      hrefFor: task => boardTaskPath(task.daemonId, task.task.id),
      onNavigate,
      places,
    }),
    [
      names,
      now,
      model.multiMachine,
      model.groups,
      machines.length,
      onNavigate,
      places,
      phone,
      board,
      closed,
      claimNoPublic,
      filters,
      setFilters,
    ],
  );

  const [archiveQuery, setArchiveQuery] = useState('');
  const [archivePages, setArchivePages] = useState(1);
  const archiveAll = useMemo(
    () => archiveRows([...closed.model.cards, ...dropped.model.cards], archiveQuery),
    [closed.model.cards, dropped.model.cards, archiveQuery],
  );
  const archiveShown = archivePage(archiveAll, archivePages);

  const choices = useMemo(() => {
    const ferrets = new Map<string, string>();
    for (const task of model.cards) {
      for (const id of [task.task.owner, task.task.assignee]) {
        if (id !== null && !ferrets.has(id)) ferrets.set(id, names(id));
      }
    }
    return {
      projects: [...projects.values()]
        .flatMap(state => state.projects ?? [])
        .filter((project, index, all) => all.findIndex(other => other.id === project.id) === index)
        .map(project => ({ id: project.id as BoardProjectId, name: project.name })),
      machines: machines.map(machine => ({ daemonId: machine.connection.daemonId, name: machine.name })),
      ferrets: [...ferrets].map(([id, name]) => ({ id, name })),
      lanes: laneNames(model),
    };
  }, [model, projects, machines, names]);

  const detailMachine =
    openTask === null ? undefined : machines.find(machine => machine.connection.daemonId === openTask.daemonId);
  // The open task's sub-cards are in its detail whether or not the board shows them, open or closed: a read of its
  // machine with every state and every sub-card in, which only an open task pays for.
  const detailMachines = useMemo(() => (detailMachine === undefined ? NO_MACHINES : [detailMachine]), [detailMachine]);
  const detailFilters = useMemo<BoardFilters>(() => ({ ...NO_BOARD_FILTERS, state: 'all', agents: true }), []);
  const detailScope = useMemo(() => (openTask === null ? {} : { parent: openTask.taskId }), [openTask]);
  const detailRead = useBoard(store, detailMachines, detailFilters, { beat: false, scope: detailScope });
  const detailPlaces = useMemo(() => taskPlaces(detailRead.model), [detailRead.model]);
  const siblings = useMemo(() => {
    if (openTask === null) return [];
    // The open task's children, and the task itself when a page the board has read holds it (its "running on" comes from there).
    const own = [...model.cards, ...closed.model.cards, ...dropped.model.cards].find(
      task => task.daemonId === openTask.daemonId && task.task.id === openTask.taskId,
    );
    return [...(own === undefined ? [] : [own]), ...detailRead.model.cards]
      .filter(task => task.daemonId === openTask.daemonId)
      .map(task => ({
        task: task.task,
        laneName: (places.get(task.key) ?? detailPlaces.get(task.key))?.laneName ?? task.task.laneId,
        runningOn: task.runningOn,
      }));
  }, [model.cards, closed.model.cards, dropped.model.cards, detailRead.model.cards, detailPlaces, places, openTask]);
  const closeDetail = useWayBack();

  // A count pressed on a phone opens the matching tasks as a list (pressed again, it lifts the filter).
  const pressCount = (activity: BoardActivityFilter | null): void => {
    if (!phone || activity === null) {
      setFilters({ ...filters, activity });
      return;
    }
    const next = boardFiltersToSearch({ ...filters, activity });
    next.set('view', 'list');
    writeParams(next);
  };

  const scopeToggle =
    scopeFerret === null ? null : (
      <ScopeToggle
        ferret={names(scopeFerret)}
        onChange={all => setFilters({ ...filters, ferret: all ? null : scopeFerret })}
        scoped={scoped}
      />
    );
  // `?highlight=F11` (Info's "Open board"): the task is marked and scrolled to, and the mark follows it through refreshes.
  const highlight = params.get('highlight');
  const pageRef = useRef<HTMLElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `model` is the trigger — a refresh redraws the tasks, so the mark is laid again
  useEffect(() => {
    const page = pageRef.current;
    if (page === null || highlight === null || highlight === '') return;
    const tasks = [...page.querySelectorAll<HTMLElement>('[data-task]')].filter(
      task => task.getAttribute('data-task') === highlight,
    );
    for (const task of tasks) task.setAttribute('data-highlighted', '');
    tasks[0]?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    return () => {
      for (const task of tasks) task.removeAttribute('data-highlighted');
    };
  }, [highlight, model]);

  // Pinned to a project, nothing on the page can widen or move it: no "only this project" control is drawn.
  const projectFocus = useMemo<BoardProjectFocus | undefined>(
    () =>
      pinProject === null
        ? { projectId: filters.project, onFocus: project => setFilters({ ...filters, project }) }
        : undefined,
    [filters, pinProject, setFilters],
  );
  const hideClosed = filters.state === 'open';
  // Every board is a Work board (the nine lanes): its last lane is Done, and the header says so.
  const finished = 'done';
  const reading = board.status === 'loading' || board.status === 'idle';
  const failed = board.status === 'error';
  // A phone's strip stands whatever the read of its one lane came to: it is the way to the other lanes.
  const stripStands = phone && view === 'kanban' && kanbanModel.groups.length > 0;
  // A file another version of Ferretry wrote is not damaged: the daemon says so, and so does the page, instead of "try again".
  const newerFile = failed && board.machines.some(machine => machine.error === NEWER_FILE_WORDS);

  return (
    <section
      aria-label="Board"
      className="fy-board"
      data-phone={phone ? '' : undefined}
      data-pinned={pinProject === null ? undefined : ''}
      data-view={view}
      ref={pageRef}
    >
      {/* ONE toolbar line. Each view's own words are its tab's tooltip (the sentence under the tabs is gone). */}
      {phone ? (
        <div className="fy-board__phone-bar">
          <BoardViewSwitch base={boardBaseIn(remembered, phone)} onBase={chooseBase} onOther={setView} view={view} />
          {scopeToggle}
          <BoardCountsBar
            activity={filters.activity}
            counts={model.counts}
            finished={finished}
            onActivity={pressCount}
            onOpenArchive={() => setView('archive')}
          />
          <BoardFilterSheet
            archive={archive}
            choices={choices}
            filters={filters}
            onChange={next => setFilters(next)}
            pinnedProject={pinProject}
            quietFerret={scopeFerret}
            splitsAgents={model.splitsAgents}
          />
        </div>
      ) : (
        <>
          <header className="fy-board__head">
            {/* Inside a project the project page's own tab already says "Board" (J1): the title is for screen readers only there. */}
            <h1 className={pinProject === null ? 'fy-board__title' : 'sr-only'}>Board</h1>
            <BoardViewSwitch base={boardBaseIn(remembered, phone)} onBase={chooseBase} onOther={setView} view={view} />
            <div className="fy-board__tools">
              <BoardCountsBar
                activity={filters.activity}
                counts={model.counts}
                finished={finished}
                onActivity={pressCount}
                onOpenArchive={() => setView('archive')}
              />
              {scopeToggle}
              <BoardFilterToggle
                filters={filters}
                onChange={next => setFilters(next)}
                onToggle={() => setFiltersOpen(open => !open)}
                open={filtersOpen}
                pinnedProject={pinProject}
                quietFerret={scopeFerret}
                splitsAgents={model.splitsAgents}
              />
            </div>
          </header>
          {filtersOpen ? (
            <BoardFilterPanel
              archive={archive}
              choices={choices}
              filters={filters}
              onChange={next => setFilters(next)}
              pinnedProject={pinProject}
              splitsAgents={model.splitsAgents}
            />
          ) : null}
        </>
      )}
      {board.machines.map(machine =>
        machine.heldAt === null ? null : (
          <StaleMark
            className="py-1"
            key={machine.daemonId}
            missing={`What changed on ${machine.machine} since then is not here yet.${unnamed.size === 0 ? '' : ' Some project names were not kept on this device.'}`}
            now={now}
            refreshed={false}
            savedAt={machine.heldAt}
          />
        ),
      )}
      {board.machines
        .filter(machine => machine.status === 'error' && !(newerFile && machine.error === NEWER_FILE_WORDS))
        .map(machine => {
          const said =
            machine.error === NEWER_FILE_WORDS
              ? `${machine.machine}: ${NEWER_FILE_WORDS}`
              : `${machine.machine} did not answer: ${machine.error ?? 'unreachable'}`;
          const key = `${machine.daemonId}:${said}`;
          if (dismissedErrors.has(key)) return null;
          return (
            <BoardNotice
              compact={phone}
              key={machine.daemonId}
              machine={machine.daemonId}
              onDismiss={phone ? () => setDismissedErrors(current => new Set(current).add(key)) : undefined}
            >
              {said}
            </BoardNotice>
          );
        })}
      {failed ? (
        <p className="fy-board__empty" role="alert">
          {newerFile ? NEWER_FILE_WORDS : 'The board could not be read.'}{' '}
          <button className="fy-board__retry" onClick={board.refresh} type="button">
            Try again
          </button>
        </p>
      ) : null}
      {reading && model.cards.length === 0 && !stripStands ? (
        <Loading kind="page" label="Reading the board…" />
      ) : failed && (newerFile || !stripStands) ? null : view === 'kanban' ? (
        kanbanModel.groups.length === 0 ? (
          filters.project === null ? (
            <div className="fy-board__empty-state">
              <EmptyFerret kind="page" pose="think" />
              <p className="fy-board__empty">{env.emptyState ?? 'No project has a board yet.'}</p>
            </div>
          ) : (
            // Narrowed to a project whose last visible task has left: it is still named, with the way back.
            <div className="fy-board-rows">
              <BoardProject
                count={0}
                focus={projectFocus}
                headed={pinProject === null}
                machine={null}
                name={projectNames.get(filters.project) ?? filters.project.slice(0, 8)}
                projectId={filters.project}
                several={false}
              >
                <p className="fy-board__empty">{env.emptyState ?? 'No task in this project right now.'}</p>
              </BoardProject>
            </div>
          )
        ) : phone ? (
          <>
            {/* On one lane the lane says it is empty; only a read of every lane can say so of the board. */}
            {model.cards.length === 0 && atLane === null && !reading && !failed ? (
              <p className="fy-board__empty">{env.emptyState ?? 'No tasks match.'}</p>
            ) : null}
            <PhoneKanban
              at={atLane}
              env={env}
              hideClosed={hideClosed}
              model={kanbanModel}
              onLane={setLane}
              projectName={projectName}
              focus={projectFocus}
              headed={pinProject === null}
            />
          </>
        ) : (
          <>
            {model.cards.length === 0 ? <p className="fy-board__empty">{env.emptyState ?? 'No tasks match.'}</p> : null}
            <KanbanView
              env={env}
              focus={projectFocus}
              headed={pinProject === null}
              hideClosed={hideClosed}
              model={kanbanModel}
              projectName={projectName}
            />
          </>
        )
      ) : view === 'list' ? (
        <TableView
          closed={closed.model}
          env={env}
          loading={closed.status === 'loading'}
          model={model}
          onWindow={setWindow}
          window={window}
        />
      ) : view === 'tree' ? (
        <TreeView env={env} model={model} />
      ) : view === 'dependencies' ? (
        <DependenciesView env={env} model={model} />
      ) : (
        <ArchiveView
          env={env}
          loading={closed.status === 'loading' || dropped.status === 'loading'}
          none={closed.model.cards.length === 0 && dropped.model.cards.length === 0}
          onMore={() => setArchivePages(pages => pages + 1)}
          onQuery={query => {
            setArchiveQuery(query);
            setArchivePages(1);
          }}
          query={archiveQuery}
          remaining={archiveShown.remaining}
          shown={archiveShown.shown}
          total={archiveAll.length}
        />
      )}
      {openTask === null || detailMachine === undefined ? null : (
        <BoardDetail
          machine={detailMachine}
          names={names}
          now={now}
          onClose={closeDetail}
          onNavigate={onNavigate}
          phone={phone}
          projectName={id => projectNames.get(id) ?? id.slice(0, 8)}
          siblings={siblings}
          store={store}
          taskId={openTask.taskId}
        />
      )}
    </section>
  );
}
