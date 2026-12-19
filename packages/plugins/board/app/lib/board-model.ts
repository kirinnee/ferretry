/**
 * THE BOARD, AS PURE DECISIONS: how every paired machine's tasks merge into one board, what the page's
 * filters are and how they travel in a URL, what each task is "running on", and whether a move may go.
 *
 * Nothing here reads the network or the clock. `board-client.ts` reads, `board-store.ts` holds, and
 * `hooks/use-board.ts` wires the two; this file is the part a test can drive with plain values.
 *
 * A TASK IS KEYED `(daemonId, taskId)`. A task id (`F412`) is unique on its machine only, so two machines
 * both holding an `F12` are two tasks. Every project keeps the lane set of the machine that owns the
 * task, because each daemon may have confirmed its own lanes for what is, to the owner, the same project.
 *
 * LIVENESS IS THE DAEMON'S. `activity`, `lastTouchedAt`, and `rollup` arrive on the task
 * and are only grouped and counted here — never derived from a clock. The one fact computed in the
 * browser is {@link runningOn}, because only the browser knows every paired daemon's version.
 */

import {
  type BoardActivityFilter,
  BoardActivityFilterSchema,
  type BoardCounts,
  type BoardProjectId,
  BoardProjectIdSchema,
  type BoardPrStateFilter,
  BoardPrStateFilterSchema,
  type BoardQuarantinedTask,
  type BoardResult,
  type BoardStateFilter,
  BoardStateFilterSchema,
  type TaskId,
  type TaskView,
  boardErr,
  boardOk,
  isInBoardState,
  isSubTask,
  type LaneCategory,
  type LaneSet,
  type MoveReasonProblem,
  moveReasonProblem,
  type ReleasedIn,
  type TaskKind,
  CardKindSchema,
  WORK_LANES,
} from '../../contract/index.ts';
import { compareReleaseVersions } from './release-order.ts';
import { isPrivateTask, splitAvailable } from './board-human.ts';
import { categoryOfWorkLane, isWorkBoard, showsCategory, sourceCategory, workColumns } from './board-work-lanes.ts';
import type { DaemonId } from './machine.ts';

// ---------------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------------

/** Whether one paired machine is running the release a task shipped in. */
export interface RunningOnMachine {
  readonly daemonId: DaemonId;
  readonly machine: string;
  /** The daemon's own version; `null` when it could not be read. */
  readonly version: string | null;
  /** `true` only when its version is known and is at or past the release. */
  readonly has: boolean;
}

/** A task on the merged board: the daemon's view of it, and the machine it lives on. */
interface BoardTask {
  /** `(daemonId, taskId)`, collision-safe: see {@link boardTaskKey}. */
  readonly key: string;
  readonly daemonId: DaemonId;
  readonly machine: string;
  readonly task: TaskView;
  /** Empty until the task has shipped in a release. */
  readonly runningOn: readonly RunningOnMachine[];
}

export const boardTaskKey = (daemonId: DaemonId, taskId: TaskId): string => JSON.stringify([daemonId, taskId]);

/**
 * Each paired machine's version against the release a task shipped in. A task that has not shipped has
 * no `runningOn`; a machine whose version is unknown, or not comparable, is `has: false` rather than
 * guessed at.
 */
export const runningOn = (
  shippedIn: Pick<ReleasedIn, 'version'> | null,
  machines: readonly { readonly daemonId: DaemonId; readonly machine: string; readonly version: string | null }[],
): readonly RunningOnMachine[] =>
  shippedIn === null
    ? []
    : machines.map(machine => ({
        daemonId: machine.daemonId,
        machine: machine.machine,
        version: machine.version,
        has: machine.version !== null && (compareReleaseVersions(machine.version, shippedIn.version) ?? -1) >= 0,
      }));

// ---------------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------------

/** A rolling window ending now: `today` is since local midnight, `7d` and `30d` the last 7 or 30 days. */
const BOARD_DATE_PRESETS = ['today', '7d', '30d'] as const;
type BoardDatePreset = (typeof BOARD_DATE_PRESETS)[number];

/**
 * A date range filter: a `preset`, or a custom `from`/`to` of calendar dates (`YYYY-MM-DD`, both days
 * included, read in the viewer's own timezone). A preset and a custom range never coexist; an open end is
 * `null`.
 */
export interface BoardDateRange {
  readonly preset: BoardDatePreset | null;
  readonly from: string | null;
  readonly to: string | null;
}

export const NO_DATE_RANGE: BoardDateRange = Object.freeze({ preset: null, from: null, to: null });

/**
 * What the Board's header narrows to. `machine`, `mine`, `lane`, `created` and `touched` are the browser's
 * own to apply; the rest are the daemon's query (`toServerQuery`).
 */
export interface BoardFilters {
  readonly project: BoardProjectId | null;
  readonly machine: DaemonId | null;
  /** A session id: the tasks it owns or is assigned. */
  readonly ferret: string | null;
  readonly kind: TaskKind | null;
  readonly pr: BoardPrStateFilter | null;
  readonly state: BoardStateFilter;
  readonly activity: BoardActivityFilter | null;
  /** The tasks the owner created or that wait on the owner. */
  readonly mine: boolean;
  /**
   * "Show private": the private tasks, the ferrets' own bookkeeping (sub-cards and helper tasks). Off, the board is
   * what the owner asked for. The field and URL parameter keep the name `agents` it had as "Ferret tasks", so a
   * saved link still works.
   */
  readonly agents: boolean;
  /** A lane id, or a lane name in the task's own project (case does not matter). */
  readonly lane: string | null;
  /** When the task was created (`createdAt`). */
  readonly created: BoardDateRange;
  /** When the task was last touched (the daemon's derived `lastTouchedAt`). */
  readonly touched: BoardDateRange;
}

export const NO_BOARD_FILTERS: BoardFilters = Object.freeze({
  project: null,
  machine: null,
  ferret: null,
  kind: null,
  pr: null,
  state: 'open',
  activity: null,
  mine: false,
  agents: false,
  lane: null,
  created: NO_DATE_RANGE,
  touched: NO_DATE_RANGE,
});

const nonEmpty = (value: string | null): string | null => (value === null || value.trim() === '' ? null : value.trim());

const calendarDate = (value: string | null): string | null => {
  const text = nonEmpty(value);
  if (text === null || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text ? null : text;
};

const parseDateRange = (params: URLSearchParams, name: string): BoardDateRange => {
  const preset = params.get(name);
  if ((BOARD_DATE_PRESETS as readonly string[]).includes(preset ?? '')) {
    return { preset: preset as BoardDatePreset, from: null, to: null };
  }
  const from = calendarDate(params.get(`${name}From`));
  const to = calendarDate(params.get(`${name}To`));
  return from === null && to === null ? NO_DATE_RANGE : { preset: null, from, to };
};

/** The URL parameter "Show private" lives in, on the Board and on a ferret's Tasks tab alike. */
export const AGENTS_PARAM = 'agents';

/** What a Board link that says nothing about a filter reads as: this device's own choices. */
export interface BoardFilterDefaults {
  /** This device's "Show private". */
  readonly agents: boolean;
}

const NO_FILTER_DEFAULTS: BoardFilterDefaults = Object.freeze({ agents: false });

/** `1` shows private tasks and `0` hides them, whatever the device chose; anything else is the device's choice. */
const parseAgents = (value: string | null, fallback: boolean): boolean =>
  value === '1' ? true : value === '0' ? false : fallback;

const writeDateRange = (params: URLSearchParams, name: string, range: BoardDateRange): void => {
  if (range.preset !== null) {
    params.set(name, range.preset);
    return;
  }
  if (range.from !== null) params.set(`${name}From`, range.from);
  if (range.to !== null) params.set(`${name}To`, range.to);
};

/**
 * Reads the filters out of a URL's search string. Total: a value this app does not know is dropped, so
 * a stale or hand-edited link opens the unfiltered board rather than an error.
 */
export const parseBoardFilters = (
  search: string | URLSearchParams,
  defaults: BoardFilterDefaults = NO_FILTER_DEFAULTS,
): BoardFilters => {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const project = BoardProjectIdSchema.safeParse(nonEmpty(params.get('project')));
  const kind = CardKindSchema.safeParse(params.get('kind'));
  const pr = BoardPrStateFilterSchema.safeParse(params.get('pr'));
  const state = BoardStateFilterSchema.safeParse(params.get('state'));
  const activity = BoardActivityFilterSchema.safeParse(params.get('activity'));
  const mine = params.get('mine');
  return {
    project: project.success ? project.data : null,
    machine: (nonEmpty(params.get('machine')) as DaemonId | null) ?? null,
    ferret: nonEmpty(params.get('ferret')),
    kind: kind.success ? kind.data : null,
    pr: pr.success ? pr.data : null,
    state: state.success ? state.data : NO_BOARD_FILTERS.state,
    activity: activity.success ? activity.data : null,
    mine: mine === '1' || mine === 'true',
    agents: parseAgents(params.get(AGENTS_PARAM), defaults.agents),
    lane: nonEmpty(params.get('lane')),
    created: parseDateRange(params, 'created'),
    touched: parseDateRange(params, 'touched'),
  };
};

/**
 * The URL parameters for a filter set. Defaults are left out (`state=open`, no `mine`), so the plain board
 * has a plain URL and `parseBoardFilters(boardFiltersToSearch(f))` is `f` for every filter set.
 */
export const boardFiltersToSearch = (
  filters: BoardFilters,
  defaults: BoardFilterDefaults = NO_FILTER_DEFAULTS,
): URLSearchParams => {
  const params = new URLSearchParams();
  if (filters.project !== null) params.set('project', filters.project);
  if (filters.machine !== null) params.set('machine', filters.machine);
  if (filters.ferret !== null) params.set('ferret', filters.ferret);
  if (filters.kind !== null) params.set('kind', filters.kind);
  if (filters.pr !== null) params.set('pr', filters.pr);
  if (filters.state !== NO_BOARD_FILTERS.state) params.set('state', filters.state);
  if (filters.activity !== null) params.set('activity', filters.activity);
  if (filters.mine) params.set('mine', '1');
  if (filters.agents !== defaults.agents) params.set(AGENTS_PARAM, filters.agents ? '1' : '0');
  if (filters.lane !== null) params.set('lane', filters.lane);
  writeDateRange(params, 'created', filters.created);
  writeDateRange(params, 'touched', filters.touched);
  return params;
};

/** The part of the filters the daemon answers: what a read of `/v1/board` is scoped by. */
export interface BoardServerQuery {
  readonly project: BoardProjectId | null;
  readonly ferret: string | null;
  readonly kind: TaskKind | null;
  readonly pr: BoardPrStateFilter | null;
  readonly state: BoardStateFilter;
  readonly activity: BoardActivityFilter | null;
  /** Private tasks are read too ("Show private"): each lane has a second, private page. */
  readonly agents: boolean;
  /**
   * Which lanes of the board are read, by lane id; `null` is every lane the state shows. A phone reads the one lane
   * under its strip (the strip's numbers come from the counts), a desktop every lane with tasks in it.
   */
  readonly laneIds: readonly string[] | null;
  /** The live children of this task (every state is read, steps included) instead of lanes; `null` reads lanes. */
  readonly parent: string | null;
  /** The tasks these ferrets own or hold instead of lanes; `null` reads lanes. */
  readonly ferrets: readonly string[] | null;
  /**
   * With `ferrets`: the task that must be on the board whatever the pages hold (a chat's focus task), read by id.
   * A ferret's pages are oldest-id first and may be longer than the view reads; the focus task never waits for them.
   */
  readonly focus: string | null;
  /** The tasks one page holds (25 on a phone, 50 on a desktop); `null` is the daemon's default. */
  readonly limit: number | null;
}

export const toServerQuery = (filters: BoardFilters): BoardServerQuery => ({
  project: filters.project,
  ferret: filters.ferret,
  kind: filters.kind,
  pr: filters.pr,
  state: filters.state,
  activity: filters.activity,
  agents: showsAgents(filters),
  laneIds: null,
  parent: null,
  ferrets: null,
  focus: null,
  limit: null,
});

/** One thing a page is read from: a lane of a project (public or private tasks), a task's children, or some ferrets' tasks. */
export type BoardUnit =
  | {
      readonly kind: 'lane';
      readonly project: BoardProjectId;
      readonly lane: string;
      readonly visibility: 'public' | 'private';
    }
  | { readonly kind: 'parent'; readonly parent: string }
  | { readonly kind: 'ferrets'; readonly ferrets: readonly string[] };

/** A stable name for a unit: the key its pages, cursor and "more" are held under. */
export const unitKey = (unit: BoardUnit): string =>
  unit.kind === 'lane'
    ? `lane\u0000${unit.project}\u0000${unit.lane}\u0000${unit.visibility}`
    : unit.kind === 'parent'
      ? `parent\u0000${unit.parent}`
      : `ferrets\u0000${unit.ferrets.join(',')}`;

/** The filters a Find and the counts share, in `BoardQuerySchema`'s spelling. */
const filterParams = (query: BoardServerQuery, params: URLSearchParams): void => {
  if (query.ferret !== null) params.set('ferret', query.ferret);
  if (query.kind !== null) params.set('kind', query.kind);
  if (query.pr !== null) params.set('prState', query.pr);
  if (query.activity !== null) params.set('activity', query.activity);
  params.set('state', query.state);
};

/** The query parameters of one page of `unit` (`GET /v1/board/find`). */
export const findParams = (query: BoardServerQuery, unit: BoardUnit, cursor?: string): URLSearchParams => {
  const params = new URLSearchParams();
  if (unit.kind === 'lane') {
    params.set('project', unit.project);
    params.set('lane', unit.lane);
    params.set('visibility', unit.visibility);
  } else if (unit.kind === 'parent') {
    params.set('parent', unit.parent);
  } else {
    params.set('ferrets', unit.ferrets.join(','));
  }
  filterParams(query, params);
  if (query.limit !== null) params.set('limit', String(query.limit));
  if (cursor !== undefined) params.set('cursor', cursor);
  return params;
};

/** The query parameters of a `since` read of a view: what changed, in the view's scope. */
export const changesParams = (query: BoardServerQuery, since: number): URLSearchParams => {
  const params = new URLSearchParams();
  if (query.parent !== null) params.set('parent', query.parent);
  else if (query.ferrets !== null) params.set('ferrets', query.ferrets.join(','));
  else {
    if (query.project !== null) params.set('project', query.project);
    params.set('visibility', query.agents ? 'all' : 'public');
  }
  if (query.ferret !== null) params.set('ferret', query.ferret);
  params.set('since', String(since));
  return params;
};

/** The query parameters of `GET /v1/board/counts`: the header's numbers and each lane's count. */
export const countsParams = (query: BoardServerQuery): URLSearchParams => {
  const params = new URLSearchParams();
  if (query.project !== null) params.set('project', query.project);
  filterParams(query, params);
  return params;
};

/** A stable name for a server query, so two pages asking the same thing share one read. */
export const serverQueryKey = (query: BoardServerQuery): string =>
  JSON.stringify([
    query.project,
    query.ferret,
    query.kind,
    query.pr,
    query.state,
    query.activity,
    query.agents,
    query.laneIds,
    query.parent,
    query.ferrets,
    query.focus,
    query.limit,
  ]);

/**
 * Whether agent tasks are on the board. They are when asked for, and also when the reader narrowed the board
 * to one ferret or one activity: the daemon's header counts include agent tasks, so a count pressed (or a
 * ferret chosen) must show the tasks it counted.
 */
export const showsAgents = (filters: Pick<BoardFilters, 'agents' | 'ferret' | 'activity'>): boolean =>
  filters.agents || filters.ferret !== null || filters.activity !== null;

/** Whether the owner has a stake in the task: they raised it. */
export const isMine = (task: Pick<TaskView, 'createdBy'>): boolean => task.createdBy.kind === 'owner';

/** The category of the lane the task sits in: its lane set's, else the Work lane's the daemon says it stands in. */
const categoryIn = (laneSet: LaneSet | null, task: TaskView): LaneCategory | null =>
  laneSet?.lanes.find(lane => lane.id === task.laneId)?.category ?? categoryOfWorkLane(task.lane);

const matchesActivity = (filter: BoardActivityFilter, task: TaskView): boolean => {
  switch (filter) {
    case 'blocked':
      return task.blockedBy.length > 0;
    default:
      return task.activity === filter;
  }
};

const matchesPr = (filter: BoardPrStateFilter, task: TaskView): boolean => {
  const prs = task.links.prs;
  switch (filter) {
    case 'none':
      return prs.length === 0;
    case 'draft':
      return prs.some(pr => pr.state === 'open' && pr.draft);
    case 'open':
      return prs.some(pr => pr.state === 'open' && !pr.draft);
    case 'ci_red':
      return prs.some(pr => pr.state === 'open' && pr.checks === 'failing');
    case 'merged':
      return prs.some(pr => pr.state === 'merged');
    case 'released':
      return task.shippedIn !== null;
  }
};

/**
 * Whether a task the daemon just sent belongs in a read made with this query. A live update re-reads one
 * task, not the board, so the page must decide for itself whether that task still belongs to the view; it
 * is the same decision the daemon makes, over the same fields, and the periodic re-read corrects any
 * disagreement. It reads the task's derived `activity`; it never works one out.
 */
export const taskMatchesQuery = (task: TaskView, laneSet: LaneSet | null, query: BoardServerQuery): boolean => {
  const category = categoryIn(laneSet, task);
  if (query.project !== null && task.projectId !== query.project) return false;
  if (query.parent !== null && task.parent?.id !== query.parent) return false;
  if (query.ferrets !== null && !query.ferrets.some(ferret => task.owner === ferret || task.assignee === ferret))
    return false;
  // A lane view reads public tasks, and private ones only when asked: a private task that arrives otherwise is not this view's.
  if (query.parent === null && query.ferrets === null && !query.agents && isPrivateTask(task)) return false;
  // A Work lane id names every stored lane that feeds it, so a task is in it by the lane it is stored under or the Work lane the daemon says.
  if (query.laneIds !== null && !query.laneIds.includes(task.laneId) && !query.laneIds.includes(task.lane ?? '')) {
    return false;
  }
  if (query.ferret !== null && task.owner !== query.ferret && task.assignee !== query.ferret) return false;
  if (query.kind !== null && task.kind !== query.kind) return false;
  if (category !== null && !isInBoardState(query.state, category, task.dropped !== null)) return false;
  if (category === null && query.state !== 'all' && (task.dropped !== null) !== (query.state === 'dropped')) {
    return false;
  }
  if (query.pr !== null && !matchesPr(query.pr, task)) return false;
  return query.activity === null || matchesActivity(query.activity, task);
};

const DAY_MS = 24 * 60 * 60 * 1000;

const localDay = (date: string, dayOffset: number): number => {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(year, month - 1, day + dayOffset).getTime();
};

/**
 * Whether an instant falls inside a date range as of `now`. An empty range holds everything; a task with
 * no such instant (a task never touched) is outside any range that is set.
 */
export const inDateRange = (range: BoardDateRange, instant: string | null, now: number): boolean => {
  if (range.preset === null && range.from === null && range.to === null) return true;
  const at = instant === null ? Number.NaN : Date.parse(instant);
  if (Number.isNaN(at)) return false;
  if (range.preset === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return at >= midnight.getTime() && at <= now;
  }
  if (range.preset !== null) return at >= now - (range.preset === '7d' ? 7 : 30) * DAY_MS && at <= now;
  if (range.from !== null && at < localDay(range.from, 0)) return false;
  return range.to === null || at < localDay(range.to, 1);
};

/**
 * Whether a task sits in the lane a filter names: by lane id, or by the lane's name in the task's own
 * project on its own machine (so `Review` means that project's Review lane, whatever its id).
 */
export const inLane = (lane: string, task: Pick<TaskView, 'laneId' | 'lane'>, laneSet: LaneSet | null): boolean => {
  if (task.laneId === lane || task.lane === lane) return true;
  const wanted = lane.toLowerCase();
  if (task.lane !== undefined && WORK_LANES.some(l => l.id === task.lane && l.name.toLowerCase() === wanted))
    return true;
  return laneSet?.lanes.some(l => l.id === task.laneId && l.name.toLowerCase() === wanted) ?? false;
};

// ---------------------------------------------------------------------------------------------------
// The merged board
// ---------------------------------------------------------------------------------------------------

/** What one machine's read of the board holds. */
export interface BoardMachineData {
  readonly daemonId: DaemonId;
  readonly machine: string;
  readonly version: string | null;
  readonly cards: readonly TaskView[];
  /** This machine's lane set for each project it holds tasks for; `null` when it has none confirmed. */
  readonly laneSets: ReadonlyMap<BoardProjectId, LaneSet | null>;
  readonly counts: BoardCounts | null;
  readonly quarantined: readonly BoardQuarantinedTask[];
  /** How many tasks each lane of each project holds, from the machine's counts; empty before they are read. */
  readonly laneCounts: ReadonlyMap<BoardProjectId, ReadonlyMap<string, number>>;
  /** Of those counts, how many are snoozed old tasks (stored in that lane, read as Parked). Absent: none. */
  readonly snoozedCounts?: ReadonlyMap<BoardProjectId, ReadonlyMap<string, number>>;
  /** How many DROPPED tasks each stored lane holds (the lane counts leave them out); each reads as Done. Absent: none. */
  readonly droppedCounts?: ReadonlyMap<BoardProjectId, ReadonlyMap<string, number>>;
  /** The lanes (`project\u0000lane`) that have another page to read. */
  readonly moreLanes: ReadonlySet<string>;
  /**
   * The lanes (`project\u0000lane`) the machine read at all, a lane with no task on this page included. Absent, a lane
   * counts as read when it holds a task here or has another page; a counted lane that was not read adds its full count.
   */
  readonly readLanes?: ReadonlySet<string>;
}

/** The key a lane is named by in `moreLanes`. */
export const laneKeyOf = (project: BoardProjectId, lane: string): string => `${project}\u0000${lane}`;

/** One lane of one project's board on one machine. */
interface BoardLane {
  readonly id: string;
  readonly name: string;
  readonly category: LaneCategory;
  /** The tasks read so far; `total` is how many the lane holds. */
  readonly cards: readonly BoardTask[];
  readonly total: number;
  /** The lane has another page to read. */
  readonly more: boolean;
}

/**
 * One project's board on one machine. The lanes are that machine's own, so a project present on two
 * machines is two boards (the merged view labels each with its machine).
 */
interface BoardGroup {
  readonly key: string;
  readonly daemonId: DaemonId;
  readonly machine: string;
  readonly projectId: BoardProjectId;
  readonly laneSet: LaneSet | null;
  readonly lanes: readonly BoardLane[];
  /** The lanes are the nine Work lanes, from each task's own `lane`; the lane set is then only the daemon's old lanes. */
  readonly work: boolean;
  /** Tasks whose lane is not in the lane set (an edit raced the read); never dropped from view. */
  readonly unplaced: readonly BoardTask[];
}

interface BoardQuarantine {
  readonly daemonId: DaemonId;
  readonly machine: string;
  readonly cards: readonly BoardQuarantinedTask[];
}

export interface BoardModel {
  readonly groups: readonly BoardGroup[];
  readonly cards: readonly BoardTask[];
  /** The header's numbers, summed over every machine read. */
  readonly counts: BoardCounts;
  /** Tasks a daemon set aside as unreadable, per machine. */
  readonly quarantined: readonly BoardQuarantine[];
  /** More than one machine is in the model: the page shows a machine chip. */
  readonly multiMachine: boolean;
  /** The machines say who asked for a task or whether it is private, so "Show private" means something; an older daemon says nothing. */
  readonly splitsAgents: boolean;
}

const ZERO_COUNTS: BoardCounts = Object.freeze({
  closedHidden: 0,
  stale: 0,
  orphaned: 0,
  active: 0,
});

const addCounts = (left: BoardCounts, right: BoardCounts): BoardCounts => ({
  closedHidden: left.closedHidden + right.closedHidden,
  stale: left.stale + right.stale,
  orphaned: left.orphaned + right.orphaned,
  active: left.active + right.active,
});

/** The header pills and the activity each one counts: the same rule the pill applies as a filter. */
const COUNTED: readonly (readonly [BoardActivityFilter, 'stale' | 'orphaned' | 'active'])[] = [
  ['stale', 'stale'],
  ['orphaned', 'orphaned'],
  ['active', 'active'],
];

/** A machine's header counts without the ferret tasks the board is not showing, so a pill and its tasks agree. */
const withoutTasks = (
  counts: BoardCounts,
  hidden: readonly { readonly task: TaskView; readonly category: LaneCategory | null }[],
): BoardCounts =>
  COUNTED.reduce(
    (left, [filter, key]) => ({
      ...left,
      [key]: Math.max(0, (left[key] ?? 0) - hidden.filter(({ task }) => matchesActivity(filter, task)).length),
    }),
    counts,
  );

/** The task's place in its lane: ordered tasks first (by `order`), then the longest-untouched first. */
const compareTasks = (left: BoardTask, right: BoardTask): number => {
  const a = left.task.order;
  const b = right.task.order;
  if (a !== null && b !== null && a !== b) return a - b;
  if (a !== null && b === null) return -1;
  if (a === null && b !== null) return 1;
  const touched = (right.task.lastTouchedAt ?? '').localeCompare(left.task.lastTouchedAt ?? '');
  return touched !== 0 ? touched : left.task.id.localeCompare(right.task.id, undefined, { numeric: true });
};

/**
 * Merges every machine's read into one board: tasks keyed `(daemonId, taskId)`, grouped project → lane
 * with each machine's own lane set, counts summed, and `runningOn` set from every machine's version.
 * `machine`, `mine`, `lane` and the date ranges are applied here (`now` is what a preset counts back
 * from); the rest of the filters were the daemon's.
 */
export const mergeBoard = (machines: readonly BoardMachineData[], filters: BoardFilters, now: number): BoardModel => {
  const versions = machines.map(({ daemonId, machine, version }) => ({ daemonId, machine, version }));
  const showAgents = showsAgents(filters);
  const kept = machines.filter(data => filters.machine === null || data.daemonId === filters.machine);
  const groups: BoardGroup[] = [];
  const tasks: BoardTask[] = [];
  let counts = ZERO_COUNTS;
  const quarantined: BoardQuarantine[] = [];

  for (const data of kept) {
    const hidden: { readonly task: TaskView; readonly category: LaneCategory | null }[] = [];
    if (data.quarantined.length > 0) {
      quarantined.push({ daemonId: data.daemonId, machine: data.machine, cards: data.quarantined });
    }
    const byProject = new Map<BoardProjectId, BoardTask[]>();
    for (const task of data.cards) {
      if (!showAgents && isPrivateTask(task)) {
        hidden.push({ task, category: categoryIn(data.laneSets.get(task.projectId) ?? null, task) });
        continue;
      }
      if (filters.mine && !isMine(task)) continue;
      if (filters.lane !== null && !inLane(filters.lane, task, data.laneSets.get(task.projectId) ?? null)) continue;
      if (!inDateRange(filters.created, task.createdAt, now)) continue;
      if (!inDateRange(filters.touched, task.lastTouchedAt, now)) continue;
      const boardTask: BoardTask = {
        key: boardTaskKey(data.daemonId, task.id),
        daemonId: data.daemonId,
        machine: data.machine,
        task,
        runningOn: runningOn(task.shippedIn, versions),
      };
      tasks.push(boardTask);
      const members = byProject.get(task.projectId);
      if (members === undefined) byProject.set(task.projectId, [boardTask]);
      else members.push(boardTask);
    }
    if (data.counts !== null) counts = addCounts(counts, withoutTasks(data.counts, hidden));
    for (const [projectId, members] of byProject) {
      const laneSet = data.laneSets.get(projectId) ?? null;
      const known = new Set(laneSet?.lanes.map(lane => lane.id));
      const work = isWorkBoard(members.map(member => member.task));
      const counts = data.laneCounts.get(projectId);
      groups.push({
        key: JSON.stringify([data.daemonId, projectId]),
        daemonId: data.daemonId,
        machine: data.machine,
        projectId,
        laneSet,
        // A board whose tasks all say their Work lane is the nine fixed lanes; any other board keeps its own lane set.
        lanes: work
          ? workColumns(
              members,
              {
                laneSet,
                // The counts leave dropped tasks out, so under State: dropped they say nothing about what is shown.
                counts: filters.state === 'dropped' ? undefined : counts,
                snoozed: data.snoozedCounts?.get(projectId),
                dropped: data.droppedCounts?.get(projectId),
                state: filters.state,
                hasMore: sourceLane => data.moreLanes.has(laneKeyOf(projectId, sourceLane)),
                // A lane the state filter hides was never asked for and shows nothing: it counts as read, so it adds nothing.
                read: sourceLane => {
                  const category = sourceCategory(sourceLane, laneSet);
                  if (category !== null && !showsCategory(filters.state, category)) return true;
                  return data.readLanes === undefined
                    ? data.moreLanes.has(laneKeyOf(projectId, sourceLane)) ||
                        members.some(member => member.task.laneId === sourceLane)
                    : data.readLanes.has(laneKeyOf(projectId, sourceLane));
                },
              },
              compareTasks,
            )
          : (laneSet?.lanes ?? []).map(lane => {
              const cards = members.filter(task => task.task.laneId === lane.id).sort(compareTasks);
              return {
                id: lane.id,
                name: lane.name,
                category: lane.category,
                cards,
                total: Math.max(cards.length, counts?.get(lane.id) ?? 0),
                more: data.moreLanes.has(laneKeyOf(projectId, lane.id)),
              };
            }),
        work,
        unplaced: work ? [] : members.filter(task => !known.has(task.task.laneId)).sort(compareTasks),
      });
    }
  }

  return {
    groups,
    cards: tasks,
    counts,
    quarantined,
    multiMachine: kept.length > 1,
    splitsAgents: kept.some(data => splitAvailable(data.cards) || data.cards.some(isSubTask)),
  };
};

// ---------------------------------------------------------------------------------------------------
// Moving a task
// ---------------------------------------------------------------------------------------------------

export type MoveCheckProblem = MoveReasonProblem | { readonly code: 'no-lane-set' };

/**
 * Whether a move may be sent: a move back needs a reason, and the lanes must be the project's own. It is
 * the protocol's own rule (`moveReasonProblem`), asked before the request so the page can say so without
 * a round trip; the daemon asks it again and its answer stands.
 */
export const checkMove = (
  laneSet: Pick<LaneSet, 'lanes' | 'variants'> | null,
  from: string,
  to: string,
  reason: string | undefined,
): BoardResult<undefined, MoveCheckProblem> => {
  if (laneSet === null) return boardErr({ code: 'no-lane-set' as const });
  const problem = moveReasonProblem(laneSet, from, to, reason);
  return problem.ok ? boardOk(undefined) : boardErr(problem.error);
};

/** The tasks one page of a lane holds: a phone's thumb, a desktop's column. The daemon never serves more than 50. */
export const PHONE_PAGE = 25;
export const DESKTOP_PAGE = 50;
