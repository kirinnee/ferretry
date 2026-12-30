/**
 * THE BOARD, HELD: every paired machine's tasks for the queries open pages are showing, kept fresh by
 * the machine saying what changed.
 *
 * A PAGE WATCHES A QUERY. `watch(query, machines)` reads each machine's board once and holds it until the
 * page lets go; two pages asking the same thing share one view. A machine's slice is its own: tasks keyed
 * by task id WITHIN that machine, so `(daemonId, taskId)` is the identity everywhere above this file.
 *
 * A PAGE AT A TIME, NEVER THE BOARD WHOLE. A view reads its lanes: the first page (25 or 50 tasks) of each lane that
 * holds any, a task's children, or some ferrets' tasks; "Show more" reads the next page of one lane. A phone reads
 * the one lane under its strip, and the strip's numbers are the counts.
 *
 * LIVE, WITHOUT RE-READING THE BOARD. The daemon publishes `board.changed {projectId, taskIds}` on the
 * fleet feed. `noteEvent` asks ONE question, `GET /v1/board/find?since=<version>`: the tasks that changed, as they are
 * now, and the ids that are gone. Each goes into the views it belongs to by id, or out of those it no longer belongs
 * to, which is how a task moving lanes or closing leaves a filtered board. What an event cannot say is time: a task
 * going stale is no change in any file. So an open page re-reads the pages it has open every {@link BOARD_DERIVE_MS},
 * no oftener (each a conditional read: `304` when nothing moved), and that read also refreshes the header's counts.
 * Nothing here works out liveness; `activity` is the daemon's.
 *
 * READS RACE, AND THE NEWEST ISSUED WINS. A full read, a task read and a write's answer all describe a
 * task at the moment the request was MADE, and they settle in any order. Each is stamped when it is issued;
 * a task keeps the stamp of the last thing that set it, and an older stamp cannot overwrite a newer one —
 * nor can a read that settles after the task was removed bring it back. The test for this is
 * `board-store.test.ts`.
 *
 * A RE-PAIR DROPS A MACHINE. `clearDaemon` forgets every slice of that machine in every view and
 * abandons its reads in flight, so nothing read under a replaced credential is shown or kept.
 */

import type { ReadPress } from '@ferretry/app/ui';
import type { AskListSnapshot } from '@ferretry/core-asks/contract/v2';
import {
  type BoardCounts,
  type BoardCountsResponse,
  type BoardProject,
  type BoardProjectId,
  type BoardQuarantinedTask,
  type BoardResult,
  type TaskActionRequestInput,
  type TaskCreateRequestInput,
  type TaskId,
  type TaskResponse,
  type TaskStartResponse,
  type TaskStartState,
  type TaskView,
  type DesignComment,
  type DesignPart,
  type DesignView,
  type DesignWriteAnswer,
  type WorkSpecResponse,
  type WorkSpecState,
  boardErr,
  boardOk,
  safeReadChanged,
  WORK_LANES,
} from '../../contract/index.ts';
import type { BoardPort, BoardWriteError, CommentAct, CommentDone, KeptProjectNames } from './board-client.ts';
import { isPrivateTask } from './board-human.ts';
import { showsCategory } from './board-work-lanes.ts';
import {
  laneKeyOf,
  type BoardServerQuery,
  type BoardUnit,
  taskMatchesQuery,
  serverQueryKey,
  unitKey,
} from './board-model.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';
import { ReadsAnew } from './reads-anew.ts';

/** The longest an open page goes without re-reading its whole board. */
export const BOARD_DERIVE_MS = 30_000;

export type BoardLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/** One machine's part of a view. Immutable: a change replaces it. */
export interface BoardMachineSlice {
  readonly status: BoardLoadStatus;
  readonly error: string | null;
  readonly cards: ReadonlyMap<TaskId, TaskView>;
  /** The projects this machine holds a board for. */
  readonly projects: ReadonlySet<BoardProjectId>;
  readonly counts: BoardCounts | null;
  readonly quarantined: readonly BoardQuarantinedTask[];
  /** How many tasks each lane of each project holds (from the counts), whatever pages are read. */
  readonly laneCounts: ReadonlyMap<BoardProjectId, ReadonlyMap<string, number>>;
  /** The lanes (`project\u0000lane`) that have another page to read. */
  readonly moreLanes: ReadonlySet<string>;
  /** The lanes (`project\u0000lane`) a unit read: a lane the view did not read is not in it, whatever its count. */
  readonly readLanes: ReadonlySet<string>;
  /** Some unit has another page to read: the view holds some of its tasks, not all. */
  readonly truncated: boolean;
  readonly version: string | null;
  /** When the whole board was last read (the store's clock); `null` before the first read. */
  readonly readAt: number | null;
  /** While the tasks shown are the ones the device kept: when the machine last said the oldest of them. `null` once it answered. */
  readonly heldAt: number | null;
}

export interface BoardViewState {
  readonly key: string;
  readonly query: BoardServerQuery;
  readonly slices: ReadonlyMap<DaemonId, BoardMachineSlice>;
}

export interface BoardTaskState {
  readonly status: BoardLoadStatus;
  readonly error: string | null;
  readonly task: TaskView | null;
  /** The machine answered and has no such task. */
  readonly missing: boolean;
}

export interface BoardProjectsState {
  readonly status: BoardLoadStatus;
  readonly error: string | null;
  /** `null` until read. */
  readonly projects: readonly BoardProject[] | null;
  /** The names this device kept, drawn until the machine says its list. */
  readonly keptNames: KeptProjectNames;
}

/** Every task id one machine holds, for proving a `&F12` reference whatever project the task is on. */
export interface BoardIdsState {
  readonly status: BoardLoadStatus;
  readonly error: string | null;
  /** `null` until read, and when the machine does not serve the list (an older daemon). */
  readonly ids: ReadonlySet<TaskId> | null;
}

/** Timers and the clock, injectable so a suite drives the cadence by hand. */
export interface BoardEnvironment {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, milliseconds: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  /** A hidden page re-reads nothing; showing it again waits for the next beat. */
  readonly visible: () => boolean;
}

const browserBoardEnvironment: BoardEnvironment = {
  now: () => performance.now(),
  setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  visible: () => (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState !== 'hidden',
};

const IDLE_SLICE: BoardMachineSlice = Object.freeze({
  status: 'idle' as const,
  error: null,
  cards: new Map(),
  projects: new Set<BoardProjectId>(),
  counts: null,
  quarantined: [],
  laneCounts: new Map<BoardProjectId, ReadonlyMap<string, number>>(),
  moreLanes: new Set<string>(),
  readLanes: new Set<string>(),
  truncated: false,
  version: null,
  readAt: null,
  heldAt: null,
});

/** What one unit (a lane, a task's children, some ferrets' tasks) holds of what the view has read. */
interface UnitState {
  readonly unit: BoardUnit;
  readonly ids: readonly TaskId[];
  /** The cursor of the next page, or `null` when the unit has been read to its end. */
  readonly next: string | null;
  /** The pages read: a re-read reads as many. */
  readonly pages: number;
}

interface UnitRead {
  readonly tasks: readonly TaskView[];
  readonly next: string | null;
  readonly pages: number;
  /** The change counter the oldest page of this read was made at: a `since` from it cannot miss a write. */
  readonly version: number;
}

/** A children or ferrets scope reads up to this many pages at once (a task has a few dozen children); a lane reads one. */
const SCOPE_PAGES = 4;
const scopePages = (unit: BoardUnit): number => (unit.kind === 'lane' ? 1 : SCOPE_PAGES);

/** The unit a task a delta brought belongs to: the one a page read of this view would find it on. */
const unitOfTask = (query: BoardServerQuery, task: TaskView): BoardUnit =>
  query.parent !== null
    ? { kind: 'parent', parent: query.parent }
    : query.ferrets !== null
      ? { kind: 'ferrets', ferrets: query.ferrets }
      : {
          kind: 'lane',
          project: task.projectId,
          lane: task.laneId,
          visibility: isPrivateTask(task) ? 'private' : 'public',
        };

/**
 * A task a delta brought is held by its unit, so a later read of the pages can take it out again (it is not on them any
 * more) instead of leaving it on the board until some delta names it. A lane nothing was read for gets a unit that has
 * no next page.
 */
const holdInUnit = (units: Map<string, UnitState>, query: BoardServerQuery, task: TaskView): void => {
  dropFromUnits(units, task.id);
  const unit = unitOfTask(query, task);
  const key = unitKey(unit);
  const held = units.get(key);
  units.set(
    key,
    held === undefined ? { unit, ids: [task.id], next: null, pages: 1 } : { ...held, ids: [...held.ids, task.id] },
  );
};

/** The task is on no unit any more (it left the view, or was removed). */
const dropFromUnits = (units: Map<string, UnitState>, id: TaskId): void => {
  for (const [key, state] of units) {
    if (state.ids.includes(id)) units.set(key, { ...state, ids: state.ids.filter(held => held !== id) });
  }
};

const laneCountsOf = (counts: BoardCountsResponse): BoardMachineSlice['laneCounts'] =>
  new Map(
    Object.entries(counts.lanes).map(([project, lanes]) => [project as BoardProjectId, new Map(Object.entries(lanes))]),
  );

/**
 * The lane counts after a delta: the daemon counted the lanes at its last whole read, so a task that came in live, went
 * out, or moved to another project or lane moves the count with it (else a lane with a page unread would fall to the
 * rows read, and its head shrink, until the next whole read). A project the counts do not name is left alone.
 */
const movedCounts = (
  counts: BoardMachineSlice['laneCounts'],
  moves: readonly { readonly from?: TaskView; readonly to?: TaskView }[],
): BoardMachineSlice['laneCounts'] => {
  const next = new Map([...counts].map(([project, lanes]) => [project, new Map(lanes)]));
  const nudge = (task: TaskView | undefined, by: 1 | -1): void => {
    const lanes = task === undefined ? undefined : next.get(task.projectId);
    if (task === undefined || lanes === undefined || (by < 0 && !lanes.has(task.laneId))) return;
    lanes.set(task.laneId, Math.max(0, (lanes.get(task.laneId) ?? 0) + by));
  };
  for (const { from, to } of moves) {
    if (from !== undefined && to !== undefined && from.projectId === to.projectId && from.laneId === to.laneId)
      continue;
    nudge(from, -1);
    nudge(to, 1);
  }
  return next;
};

const moreOf = (units: ReadonlyMap<string, UnitState>): ReadonlySet<string> =>
  new Set(
    [...units.values()].flatMap(state =>
      state.next !== null && state.unit.kind === 'lane' ? [laneKeyOf(state.unit.project, state.unit.lane)] : [],
    ),
  );

/** The lanes some unit of the view read (a page or more), whether or not another page waits. */
const readOf = (units: ReadonlyMap<string, UnitState>): ReadonlySet<string> =>
  new Set(
    [...units.values()].flatMap(state =>
      state.unit.kind === 'lane' ? [laneKeyOf(state.unit.project, state.unit.lane)] : [],
    ),
  );

export const IDLE_BOARD_TASK: BoardTaskState = Object.freeze({
  status: 'idle' as const,
  error: null,
  task: null,
  missing: false,
});

const IDLE_BOARD_IDS: BoardIdsState = Object.freeze({ status: 'idle' as const, error: null, ids: null });

const IDLE_BOARD_PROJECTS: BoardProjectsState = Object.freeze({
  status: 'idle' as const,
  error: null,
  projects: null,
  keptNames: [],
});

const failureMessage = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

interface View {
  readonly key: string;
  readonly query: BoardServerQuery;
  readonly machines: Map<DaemonId, DaemonConnection>;
  refs: number;
  state: BoardViewState;
  timer: unknown;
  /** Watchers that want the whole board re-read every beat. A view with none stays live by events alone. */
  beats: number;
  /** The stamp of whatever last set (or removed) each task, per machine. */
  readonly stamps: Map<DaemonId, Map<TaskId, number>>;
  /** What each unit holds, per machine. */
  readonly units: Map<DaemonId, Map<string, UnitState>>;
  /** The change counter this view has caught up to, per machine: the `since` of its next delta. */
  readonly since: Map<DaemonId, number>;
  /** Machines with a delta in flight, and those woken again while it was. */
  readonly catching: Set<DaemonId>;
  readonly again: Set<DaemonId>;
}

/** One ferret's agenda, watched: its last good read, a stamp that moves with every read that lands, and who holds it. */
interface AgendaWatch {
  readonly daemonId: DaemonId;
  readonly ferret: string;
  refs: number;
  snapshot: AskListSnapshot | null;
  stamp: number;
  /** How many reads were asked for. */
  reads: number;
  /** The one whose answer stands in `snapshot`: an older one that lands after it is dropped. */
  shown: number;
}

const agendaKey = (daemonId: DaemonId, ferret: string): string => `${daemonId}\u0000${ferret}`;

interface TaskWatch {
  readonly daemonId: DaemonId;
  readonly id: TaskId;
  refs: number;
  state: BoardTaskState;
  stamp: number;
  timer: unknown;
  /** Holders that want the task re-read on the 30-second beat; an inline block reads only on its events. */
  beats: number;
}

/** The key of the view for a query over these machines: what `watch` joins and `view` reads. */
export const boardViewKey = (query: BoardServerQuery, machines: readonly DaemonConnection[]): string =>
  JSON.stringify([serverQueryKey(query), machines.map(connectionKey).sort()]);

const connectionKey = (machine: DaemonConnection): string => machine.daemonId;

const taskKey = (daemonId: DaemonId, id: TaskId): string => JSON.stringify([daemonId, id]);
const NO_TEXTS: ReadonlySet<string> = new Set();

export class DaemonBoardStore {
  readonly #port: BoardPort;
  readonly #env: BoardEnvironment;
  readonly #views = new Map<string, View>();
  readonly #agendas = new Map<string, AgendaWatch>();
  readonly #tasks = new Map<string, TaskWatch>();
  readonly #reads: ReadsAnew;
  /** The texts of a task's design whose end was on this screen, whichever view drew them. */
  readonly #designTexts = new Map<string, ReadonlySet<string>>();
  readonly #projects = new Map<DaemonId, BoardProjectsState>();
  readonly #projectRefs = new Map<DaemonId, number>();
  readonly #ids = new Map<DaemonId, BoardIdsState>();
  /** Bumped when a machine is forgotten: a read issued before it publishes nothing. */
  readonly #generations = new Map<DaemonId, number>();
  readonly #connections = new Map<DaemonId, DaemonConnection>();
  readonly #listeners = new Set<() => void>();
  #clock = 0;

  constructor(port: BoardPort, environment: BoardEnvironment = browserBoardEnvironment) {
    this.#port = port;
    this.#env = environment;
    this.#reads = new ReadsAnew(environment);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // -------------------------------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------------------------------

  /** The view's state, or `null` when no page is watching it. Identity-stable until it changes. */
  view(key: string): BoardViewState | null {
    return this.#views.get(key)?.state ?? null;
  }

  /**
   * Joins the view for a query over these machines, reading each machine that has not been read, and
   * answers the view's key and how to let go. Letting go of the last watcher stops the 30-second re-read
   * and drops the view.
   */
  watch(
    query: BoardServerQuery,
    machines: readonly DaemonConnection[],
    options: { readonly beat?: boolean } = {},
  ): { readonly key: string; release(): void } {
    const key = boardViewKey(query, machines);
    let view = this.#views.get(key);
    if (view === undefined) {
      view = {
        key,
        query,
        machines: new Map(),
        refs: 0,
        state: { key, query, slices: new Map() },
        timer: undefined,
        beats: 0,
        stamps: new Map(),
        units: new Map(),
        since: new Map(),
        catching: new Set(),
        again: new Set(),
      };
      this.#views.set(key, view);
    }
    view.refs += 1;
    const beats = options.beat ?? true;
    if (beats) view.beats += 1;
    const joined = view;
    for (const machine of machines) {
      this.#connections.set(machine.daemonId, machine);
      joined.machines.set(machine.daemonId, machine);
      if (this.#slice(joined, machine.daemonId).status === 'idle') void this.#readWhole(joined, machine.daemonId);
    }
    this.#arm(joined);
    let released = false;
    return {
      key,
      release: () => {
        if (released) return;
        released = true;
        joined.refs -= 1;
        if (beats) joined.beats -= 1;
        if (joined.refs > 0) {
          if (joined.beats === 0 && joined.timer !== undefined) {
            this.#env.clearTimeout(joined.timer);
            joined.timer = undefined;
          }
          return;
        }
        if (joined.timer !== undefined) this.#env.clearTimeout(joined.timer);
        joined.timer = undefined;
        if (this.#views.get(key) === joined) this.#views.delete(key);
      },
    };
  }

  /** Re-reads the pages one machine's view has open now, ahead of the 30-second beat. */
  refresh(key: string, daemonId: DaemonId, press: ReadPress = {}): Promise<void> {
    const view = this.#views.get(key);
    return view === undefined ? Promise.resolve() : this.#readWhole(view, daemonId, press);
  }

  #slice(view: View, daemonId: DaemonId): BoardMachineSlice {
    return view.state.slices.get(daemonId) ?? IDLE_SLICE;
  }

  #setSlice(view: View, daemonId: DaemonId, slice: BoardMachineSlice): void {
    const slices = new Map(view.state.slices);
    slices.set(daemonId, slice);
    view.state = { key: view.key, query: view.query, slices };
    this.#publish();
  }

  #generation(daemonId: DaemonId): number {
    return this.#generations.get(daemonId) ?? 0;
  }

  // -------------------------------------------------------------------------------------------------
  // Agendas: where a task's asks are read from, kept live
  // -------------------------------------------------------------------------------------------------

  /**
   * Keeps one ferret's agenda read and current (machine- and ferret-scoped) until the returned release is called:
   * the first watcher reads it, and `noteAsksChanged` re-reads it when the machine says its asks changed. Every
   * watcher of the same ferret shares the one read.
   */
  watchAgenda(machine: DaemonConnection, ferret: string): () => void {
    this.#connections.set(machine.daemonId, machine);
    const key = agendaKey(machine.daemonId, ferret);
    let watch = this.#agendas.get(key);
    if (watch === undefined) {
      watch = { daemonId: machine.daemonId, ferret, refs: 0, snapshot: null, stamp: 0, reads: 0, shown: 0 };
      this.#agendas.set(key, watch);
    }
    watch.refs += 1;
    if (watch.refs === 1 && watch.stamp === 0) void this.#readAgenda(watch);
    const held = watch;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.refs -= 1;
      if (held.refs === 0 && this.#agendas.get(key) === held) this.#agendas.delete(key);
    };
  }

  /** The ferret's agenda as last read, or `null` until it has been (or when the machine would not say). */
  agendaSnapshot(daemonId: DaemonId, ferret: string): AskListSnapshot | null {
    return this.#agendas.get(agendaKey(daemonId, ferret))?.snapshot ?? null;
  }

  /** Changes whenever any of these ferrets' agendas does: a store snapshot for `useSyncExternalStore`. */
  agendaStamp(daemonId: DaemonId, ferrets: readonly string[]): string {
    return ferrets.map(ferret => this.#agendas.get(agendaKey(daemonId, ferret))?.stamp ?? 0).join(',');
  }

  /**
   * `asks.v2.changed` (machine-wide): re-reads every agenda something watches on that machine, and no other. A task on screen that has `ask` among
   * its open questions is read again too: whether it still waits is the task's own word, and an answer writes nothing to the task.
   */
  noteAsksChanged(daemonId: DaemonId, ask?: string): void {
    for (const watch of this.#agendas.values()) if (watch.daemonId === daemonId) void this.#readAgenda(watch);
    if (ask === undefined) return;
    for (const watch of this.#tasks.values())
      if (watch.daemonId === daemonId && watch.state.task?.openAsks.some(open => open.id === ask) === true)
        void this.#readTask(watch);
  }

  async #readAgenda(watch: AgendaWatch): Promise<void> {
    const machine = this.#connections.get(watch.daemonId);
    if (machine === undefined) return;
    const generation = this.#generation(watch.daemonId);
    const read = ++watch.reads;
    const answer = await this.#reads
      .read(`agenda ${agendaKey(watch.daemonId, watch.ferret)}`, true, () => this.#port.agenda(machine, watch.ferret))
      .catch(() => null);
    // Behind a later answer, on a forgotten machine or a released watch it publishes nothing; a failed read keeps the last good agenda. An answer another
    // read was asked for behind still counts: where the asks change all the time, waiting for the last one would show none.
    if (read <= watch.shown || this.#generation(watch.daemonId) !== generation) return;
    if (this.#agendas.get(agendaKey(watch.daemonId, watch.ferret)) !== watch) return;
    if (answer === null && watch.snapshot !== null) return;
    watch.shown = read;
    watch.snapshot = answer;
    watch.stamp += 1;
    this.#publish();
  }
  /** Planned reads of a view on one machine: what it shows, from the projects and (when read) the lanes' counts. */
  #plan(
    query: BoardServerQuery,
    projects: ReadonlySet<BoardProjectId>,
    counts: BoardCountsResponse | null,
  ): readonly BoardUnit[] {
    if (query.parent !== null) return [{ kind: 'parent', parent: query.parent }];
    if (query.ferrets !== null) return [{ kind: 'ferrets', ferrets: query.ferrets }];
    const units: BoardUnit[] = [];
    // A lane with nothing in it is not asked for (the counts say so): a board of 30 lanes reads the handful that hold tasks.
    const countable = query.state === 'open' || query.state === 'closed';
    for (const project of projects) {
      if (query.project !== null && project !== query.project) continue;
      for (const lane of WORK_LANES) {
        // The state filter always applies: a phone chip names a lane, and a closed board still reads no open lane.
        if (!showsCategory(query.state, lane.category)) continue;
        if (query.laneIds !== null && !query.laneIds.includes(lane.id)) continue;
        // The counts name the lanes that hold tasks: in a project they cover, a lane they leave out holds none. They
        // are as of `counts.version`, which the view's `since` never passes, so a task that lands in a lane skipped here
        // comes by the next delta (held by its lane's unit, so a re-read can take it out again).
        const byLane = counts?.lanes[project];
        const held = byLane === undefined ? undefined : (byLane[lane.id] ?? 0);
        if (!countable || held !== 0) units.push({ kind: 'lane', project, lane: lane.id, visibility: 'public' });
        if (query.agents) units.push({ kind: 'lane', project, lane: lane.id, visibility: 'private' });
      }
    }
    return units;
  }

  /**
   * One machine's view, read a page at a time: the projects (their lanes), the counts, and the first page of every lane
   * (or the children / ferrets scope) the view shows. A re-read keeps as many pages of each unit as the person has
   * opened. Nothing here reads the board whole.
   */
  async #readWhole(view: View, daemonId: DaemonId, press: ReadPress = {}): Promise<void> {
    const machine = view.machines.get(daemonId);
    if (machine === undefined) return;
    const stamp = ++this.#clock;
    const generation = this.#generation(daemonId);
    const before = this.#slice(view, daemonId);
    if (before.status !== 'ready') this.#setSlice(view, daemonId, { ...before, status: 'loading', error: null });
    try {
      const lanesView = view.query.parent === null && view.query.ferrets === null;
      const live = Promise.all([
        this.#port.projects(machine, press).then(
          listed => ({ listed, failure: null }),
          (reason: unknown) => ({ listed: null, failure: reason }),
        ),
        this.#port.version(machine),
      ]);
      // What the device holds paints at once, asking the machine nothing: one that is away never answers.
      const painted =
        before.status !== 'idle' ||
        (await this.#paintHeld(view, daemonId, machine, stamp, before.projects, generation));
      const [listing, version] = await live;
      // A machine that cannot say its projects, to a view that knows none of its lanes, has nothing to read: that is a failure.
      if (listing.failure !== null && before.projects.size === 0 && lanesView) throw listing.failure;
      const { listed } = listing;
      const projects = new Set<BoardProjectId>([...before.projects, ...(listed ?? []).map(project => project.id)]);
      const first = this.#plan(view.query, projects, null);
      // Without kept counts only the machine's own list names the projects whose kept pages can be drawn.
      if (!painted) await this.#paintHeld(view, daemonId, machine, stamp, projects, generation);
      const counts = lanesView ? await this.#port.counts(machine, view.query, press).catch(() => null) : null;
      let pressed = true;
      const units = counts === null ? first : this.#plan(view.query, projects, counts);
      const known = view.units.get(daemonId) ?? new Map<string, UnitState>();
      const reads = await Promise.allSettled(
        units.map(async unit => {
          const kept = known.get(unitKey(unit));
          // Only the first request is a person's press: once it is answered, the rest follow on the same confirmation.
          const first = pressed ? press : {};
          pressed = false;
          return {
            unit,
            read: await this.#readUnit(machine, view.query, unit, kept?.pages ?? scopePages(unit), first),
          };
        }),
      );
      if (!this.#publishes(view, daemonId, generation)) return;
      const failed = reads.find(read => read.status === 'rejected');
      this.#applyRead(view, daemonId, stamp, {
        reads: reads.flatMap(read => (read.status === 'fulfilled' ? [read.value] : [])),
        failed: failed === undefined ? null : failureMessage((failed as PromiseRejectedResult).reason),
        counts,
        projects,
        version,
        planned: units,
      });
    } catch (reason) {
      if (!this.#publishes(view, daemonId, generation)) return;
      // A failed read never blanks a good board: the tasks stay and the page is told the refresh failed.
      const current = this.#slice(view, daemonId);
      this.#setSlice(view, daemonId, { ...current, status: 'error', error: failureMessage(reason) });
    }
    this.#arm(view);
  }

  /** The pages of one unit: the first, then as many more as were open (`pages`), following each cursor. */
  async #readUnit(
    machine: DaemonConnection,
    query: BoardServerQuery,
    unit: BoardUnit,
    pages: number,
    press: ReadPress = {},
  ): Promise<UnitRead> {
    const tasks: TaskView[] = [];
    let cursor: string | undefined;
    let next: string | null = null;
    let version = Number.POSITIVE_INFINITY;
    // The focus task is read by id, before the pages: they are in id order and may never reach it.
    const focus = unit.kind === 'ferrets' ? query.focus : null;
    const focused = focus === null ? null : await this.#port.card(machine, focus as TaskId).catch(() => null);
    if (focused !== null) tasks.push(focused.card);
    for (let page = 0; page < pages; page += 1) {
      const answer = await this.#port.find(machine, query, unit, cursor, page === 0 ? press : {});
      tasks.push(...answer.tasks.filter(task => task.id !== focused?.card.id));
      version = Math.min(version, answer.version);
      next = answer.next;
      if (next === null) break;
      cursor = next;
    }
    return { tasks, next, pages: Math.max(1, pages), version };
  }

  /**
   * What the device holds for the view's first pages, drawn before the daemon has said anything: the kept counts name the
   * projects. Answers whether anything was drawn. A lane the held counts
   * call empty is not drawn: it is never asked for while it is empty, so its held page stays as old as its last task.
   * Every page drawn is held by its unit, so the read that follows takes out each task it no longer finds.
   */
  async #paintHeld(
    view: View,
    daemonId: DaemonId,
    machine: DaemonConnection,
    stamp: number,
    projects: ReadonlySet<BoardProjectId>,
    generation: number,
  ): Promise<boolean> {
    const kept = await this.#port.peekCounts(machine, view.query).catch(() => undefined);
    const counts = kept?.body ?? null;
    const named = new Set([...projects, ...(Object.keys(counts?.lanes ?? {}) as BoardProjectId[])]);
    const peeks = await Promise.all(
      this.#plan(view.query, named, counts).map(async unit => {
        const page = await this.#port.peekFind(machine, view.query, unit).catch(() => undefined);
        return { unit, page: page?.body, savedAt: page?.savedAt };
      }),
    );
    const held = peeks.flatMap(({ page }) => (page === undefined ? [] : page.tasks));
    // A phone on a lane with no kept task still draws the numbers: they are its way to the lanes that hold some.
    const numbers =
      view.query.laneIds !== null &&
      Object.values(counts?.lanes ?? {}).some(lanes => Object.values(lanes).some(count => count > 0));
    if ((held.length === 0 && !numbers) || !this.#publishes(view, daemonId, generation)) return false;
    const units = new Map(view.units.get(daemonId) ?? []);
    for (const { unit, page } of peeks) {
      if (page === undefined || units.has(unitKey(unit))) continue;
      units.set(unitKey(unit), { unit, ids: page.tasks.map(task => task.id), next: null, pages: scopePages(unit) });
    }
    view.units.set(daemonId, units);
    const stamps = this.#stampsOf(view, daemonId);
    const current = this.#slice(view, daemonId);
    const tasks = new Map(current.cards);
    // What the device holds is the oldest word there is: it claims nothing, so this read's own answer (same stamp) replaces it.
    for (const task of held) if (stamp > (stamps.get(task.id) ?? 0)) tasks.set(task.id, task);
    this.#setSlice(view, daemonId, {
      ...current,
      cards: tasks,
      // Only what the machine itself listed: a project the counts still name may be gone, and must not be read.
      projects: new Set([...current.projects, ...projects]),
      // The kept numbers with the kept tasks: without them the header would say 0 of everything.
      ...(kept === undefined ? {} : { counts: kept.body.counts, laneCounts: laneCountsOf(kept.body) }),
      readLanes: readOf(units),
      heldAt: Math.min(...[kept, ...peeks].flatMap(each => (each?.savedAt === undefined ? [] : [each.savedAt]))),
    });
    return true;
  }

  #stampsOf(view: View, daemonId: DaemonId): Map<TaskId, number> {
    const stamps = view.stamps.get(daemonId) ?? new Map<TaskId, number>();
    view.stamps.set(daemonId, stamps);
    return stamps;
  }

  #publishes(view: View, daemonId: DaemonId, generation: number): boolean {
    return this.#views.get(view.key) === view && this.#generation(daemonId) === generation;
  }

  /** Puts what a read found into the slice: the tasks it read, the ones its units no longer hold, the lanes' counts and "more". */
  #applyRead(
    view: View,
    daemonId: DaemonId,
    stamp: number,
    read: {
      readonly reads: readonly { readonly unit: BoardUnit; readonly read: UnitRead }[];
      readonly failed: string | null;
      readonly counts: BoardCountsResponse | null;
      readonly projects: ReadonlySet<BoardProjectId>;
      readonly version: string | null;
      readonly planned: readonly BoardUnit[];
    },
  ): void {
    const stamps = this.#stampsOf(view, daemonId);
    const current = this.#slice(view, daemonId);
    const tasks = new Map(current.cards);
    const before = view.units.get(daemonId) ?? new Map<string, UnitState>();
    const after = new Map<string, UnitState>();
    // A unit that failed to read keeps what it held; a unit no longer planned (an emptied lane) holds nothing.
    const failedKeys = new Set(read.planned.map(unitKey));
    for (const { unit } of read.reads) failedKeys.delete(unitKey(unit));
    for (const key of failedKeys) {
      const kept = before.get(key);
      if (kept !== undefined) after.set(key, kept);
    }
    for (const { unit, read: unitRead } of read.reads) {
      const ids: TaskId[] = [];
      for (const task of unitRead.tasks) {
        ids.push(task.id);
        if (stamp > (stamps.get(task.id) ?? 0)) {
          tasks.set(task.id, task);
          stamps.set(task.id, stamp);
        }
      }
      after.set(unitKey(unit), { unit, ids, next: unitRead.next, pages: unitRead.pages });
    }
    const claimed = new Set([...after.values()].flatMap(state => state.ids));
    for (const state of before.values()) {
      for (const id of state.ids) {
        if (!claimed.has(id) && stamp > (stamps.get(id) ?? 0)) {
          tasks.delete(id);
          stamps.set(id, stamp);
        }
      }
    }
    view.units.set(daemonId, after);
    const versions = read.reads.map(entry => entry.read.version);
    if (read.counts !== null) versions.push(read.counts.version);
    if (versions.length > 0 && read.failed === null) view.since.set(daemonId, Math.min(...versions));
    else if (!view.since.has(daemonId) && versions.length > 0) view.since.set(daemonId, Math.min(...versions));
    this.#setSlice(view, daemonId, {
      status: read.failed === null ? 'ready' : 'error',
      error: read.failed,
      cards: tasks,
      projects: new Set([...current.projects, ...read.projects]),
      counts: read.counts?.counts ?? current.counts,
      quarantined: read.counts?.quarantined ?? current.quarantined,
      laneCounts: read.counts === null ? current.laneCounts : laneCountsOf(read.counts),
      moreLanes: moreOf(after),
      readLanes: readOf(after),
      truncated: [...after.values()].some(state => state.next !== null),
      version: read.version,
      readAt: this.#env.now(),
      heldAt: read.failed === null ? null : current.heldAt,
    });
  }

  /** Reads the next page of one lane (every unit of it that has one), into the view. */
  async loadMore(key: string, daemonId: DaemonId, project: BoardProjectId, lane: string): Promise<void> {
    const view = this.#views.get(key);
    const machine = view?.machines.get(daemonId);
    if (view === undefined || machine === undefined) return;
    // The lane's own units: a lane page, public and private.
    const states = [...(view.units.get(daemonId)?.values() ?? [])].filter(
      state =>
        state.next !== null && state.unit.kind === 'lane' && state.unit.project === project && state.unit.lane === lane,
    );
    await this.#loadPages(view, daemonId, machine, states);
  }

  /** Reads the next page of every unit that has one: a list or an embed that wants all it can have. */
  async loadMoreAll(key: string, daemonId: DaemonId): Promise<void> {
    const view = this.#views.get(key);
    const machine = view?.machines.get(daemonId);
    if (view === undefined || machine === undefined) return;
    await this.#loadPages(
      view,
      daemonId,
      machine,
      [...(view.units.get(daemonId)?.values() ?? [])].filter(state => state.next !== null),
    );
  }

  async #loadPages(
    view: View,
    daemonId: DaemonId,
    machine: DaemonConnection,
    states: readonly UnitState[],
  ): Promise<void> {
    const generation = this.#generation(daemonId);
    const stamp = ++this.#clock;
    const answers = await Promise.allSettled(
      states.map(async state => ({
        state,
        page: await this.#port.find(machine, view.query, state.unit, state.next ?? undefined),
      })),
    );
    if (!this.#publishes(view, daemonId, generation)) return;
    const stamps = this.#stampsOf(view, daemonId);
    const current = this.#slice(view, daemonId);
    const tasks = new Map(current.cards);
    const units = new Map(view.units.get(daemonId) ?? []);
    for (const answer of answers) {
      if (answer.status !== 'fulfilled') continue;
      const { state, page } = answer.value;
      for (const task of page.tasks) {
        if (stamp > (stamps.get(task.id) ?? 0)) {
          tasks.set(task.id, task);
          stamps.set(task.id, stamp);
        }
      }
      units.set(unitKey(state.unit), {
        unit: state.unit,
        ids: [...state.ids, ...page.tasks.map(task => task.id)],
        next: page.next,
        pages: state.pages + 1,
      });
    }
    view.units.set(daemonId, units);
    this.#setSlice(view, daemonId, {
      ...current,
      cards: tasks,
      moreLanes: moreOf(units),
      readLanes: readOf(units),
      truncated: [...units.values()].some(state => state.next !== null),
    });
  }

  /**
   * What changed on one machine since the view last looked (\`GET /v1/board/find?since=\`): the tasks as they are now go in
   * by id, the ones that left the board go out, and one that no longer belongs to the view is dropped. A cursor the daemon
   * cannot serve (older than it keeps, or ahead of it) re-reads the pages the person has open. Only one is in flight per
   * view and machine; a wake-up that arrives meanwhile asks once more when it lands.
   */
  async #catchUp(view: View, daemonId: DaemonId): Promise<void> {
    const machine = view.machines.get(daemonId);
    const since = view.since.get(daemonId);
    if (machine === undefined || since === undefined) return;
    if (view.catching.has(daemonId)) {
      view.again.add(daemonId);
      return;
    }
    view.catching.add(daemonId);
    const generation = this.#generation(daemonId);
    try {
      const stamp = ++this.#clock;
      const delta = await this.#port.changes(machine, view.query, since);
      if (!this.#publishes(view, daemonId, generation)) return;
      if (delta.reset) {
        view.since.delete(daemonId);
        await this.#readWhole(view, daemonId);
        return;
      }
      const stamps = this.#stampsOf(view, daemonId);
      const current = this.#slice(view, daemonId);
      const tasks = new Map(current.cards);
      const units = new Map(view.units.get(daemonId) ?? []);
      const moves: { from?: TaskView; to?: TaskView }[] = [];
      for (const task of delta.tasks) {
        if (stamp <= (stamps.get(task.id) ?? 0)) continue;
        const seen = stamps.has(task.id);
        const held = current.cards.get(task.id);
        // One held may have moved (it was counted where it stood). One never seen is new to its lane only when every page of the lane was read (else it may be an unread task that changed, and is counted already).
        const lane = laneKeyOf(task.projectId, task.laneId);
        const newToLane = !seen && current.readLanes.has(lane) && !current.moreLanes.has(lane);
        if (held !== undefined || newToLane) moves.push({ ...(held === undefined ? {} : { from: held }), to: task });
        stamps.set(task.id, stamp);
        // The focus task stays on its view whoever holds it: it was asked for by id.
        if (task.id === view.query.focus || taskMatchesQuery(task, view.query)) {
          tasks.set(task.id, task);
          holdInUnit(units, view.query, task);
        } else {
          tasks.delete(task.id);
          dropFromUnits(units, task.id);
        }
      }
      for (const id of delta.gone) {
        if (stamp <= (stamps.get(id) ?? 0)) continue;
        stamps.set(id, stamp);
        const held = current.cards.get(id);
        if (held !== undefined) moves.push({ from: held });
        tasks.delete(id);
        dropFromUnits(units, id);
      }
      view.units.set(daemonId, units);
      view.since.set(daemonId, delta.version);
      this.#setSlice(view, daemonId, { ...current, cards: tasks, laneCounts: movedCounts(current.laneCounts, moves) });
    } catch {
      // A failed read changes nothing; the next beat re-reads the pages the person has open.
    } finally {
      view.catching.delete(daemonId);
      if (view.again.delete(daemonId)) void this.#catchUp(view, daemonId);
    }
  }

  /** The next re-read of a view, one beat after the last; a hidden page waits a beat. */
  #arm(view: View): void {
    if (view.timer !== undefined) this.#env.clearTimeout(view.timer);
    if (view.beats === 0) return;
    view.timer = this.#env.setTimeout(() => {
      view.timer = undefined;
      if (this.#views.get(view.key) !== view) return;
      if (!this.#env.visible()) {
        this.#arm(view);
        return;
      }
      const reads = [...view.machines.keys()].map(daemonId => this.#readWhole(view, daemonId));
      void Promise.allSettled(reads).then(() => {
        // A view whose every read was abandoned would otherwise never ask again.
        if (this.#views.get(view.key) === view && view.timer === undefined) this.#arm(view);
      });
    }, BOARD_DERIVE_MS);
  }

  // -------------------------------------------------------------------------------------------------
  // Live updates
  // -------------------------------------------------------------------------------------------------

  /**
   * Hands the store one `board.changed` payload from a machine. Anything but a well-formed one is
   * ignored, and so is one for a machine nothing is watching.
   */
  noteEvent(daemonId: DaemonId, payload: unknown): void {
    const changed = safeReadChanged(payload);
    if (!changed.success) return;
    this.#noteIds(daemonId, changed.data.taskIds);
    for (const view of this.#views.values()) if (view.machines.has(daemonId)) void this.#catchUp(view, daemonId);
    void this.reconcile(daemonId, changed.data.taskIds);
  }

  /** Re-reads these tasks of one machine, and only these, for the task pages that hold them (a view's tasks come by `since`). */
  async reconcile(daemonId: DaemonId, taskIds: readonly TaskId[]): Promise<void> {
    const machine = this.#connections.get(daemonId);
    if (machine === undefined) return;
    const generation = this.#generation(daemonId);
    await Promise.all(
      [...new Set(taskIds)].map(async id => {
        const stamp = ++this.#clock;
        const holders = [...this.#tasks.values()].filter(watch => watch.daemonId === daemonId && watch.id === id);
        if (holders.length === 0) return;
        try {
          const answer = await this.#card(machine, id);
          if (this.#generation(daemonId) !== generation) return;
          for (const watch of holders) this.#setTask(watch, stamp, answer);
        } catch {
          // A failed task read changes nothing; the next beat reads it again.
        }
      }),
    );
  }

  #card(machine: DaemonConnection, id: TaskId): Promise<TaskResponse | null> {
    return this.#reads.read(`task ${taskKey(machine.daemonId, id)}`, true, () => this.#port.card(machine, id));
  }

  /** Puts one task read into a view, or takes it out. `answer` is `null` for a task the machine lacks. */
  #placeCard(view: View, daemonId: DaemonId, id: TaskId, stamp: number, answer: TaskResponse | null): void {
    const stamps = view.stamps.get(daemonId) ?? new Map<TaskId, number>();
    view.stamps.set(daemonId, stamps);
    if (stamp <= (stamps.get(id) ?? 0)) return;
    const current = this.#slice(view, daemonId);
    const belongs = answer !== null && taskMatchesQuery(answer.card, view.query);
    stamps.set(id, stamp);
    const tasks = new Map(current.cards);
    if (belongs) tasks.set(id, answer.card);
    else tasks.delete(id);
    this.#setSlice(view, daemonId, { ...current, cards: tasks });
  }

  // -------------------------------------------------------------------------------------------------
  // One task
  // -------------------------------------------------------------------------------------------------

  taskState(daemonId: DaemonId, id: TaskId): BoardTaskState {
    return this.#tasks.get(taskKey(daemonId, id))?.state ?? IDLE_BOARD_TASK;
  }

  /**
   * Joins the page for one task, reads it, and re-reads it on its `board.changed` and, unless a holder
   * passes `beat: false`, every beat. A task shown inline in a message is live on events alone: nothing
   * about a message earns a timer, and the page that holds the task in full still gets its beat.
   */
  watchTask(machine: DaemonConnection, id: TaskId, options: { readonly beat?: boolean } = {}): () => void {
    const beat = options.beat !== false;
    this.#connections.set(machine.daemonId, machine);
    const key = taskKey(machine.daemonId, id);
    let watch = this.#tasks.get(key);
    if (watch === undefined) {
      watch = { daemonId: machine.daemonId, id, refs: 0, state: IDLE_BOARD_TASK, stamp: 0, timer: undefined, beats: 0 };
      this.#tasks.set(key, watch);
    }
    watch.refs += 1;
    const joined = watch;
    if (beat) {
      joined.beats += 1;
      if (joined.state.status !== 'idle' && joined.timer === undefined) this.#armTask(joined);
    }
    if (joined.state.status === 'idle') void this.#readTask(joined);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      joined.refs -= 1;
      if (beat) joined.beats -= 1;
      if (joined.refs > 0) {
        if (joined.beats === 0 && joined.timer !== undefined) {
          this.#env.clearTimeout(joined.timer);
          joined.timer = undefined;
        }
        return;
      }
      if (joined.timer !== undefined) this.#env.clearTimeout(joined.timer);
      joined.timer = undefined;
      if (this.#tasks.get(key) === joined) this.#tasks.delete(key);
    };
  }

  async #readTask(watch: TaskWatch): Promise<void> {
    const machine = this.#connections.get(watch.daemonId);
    if (machine === undefined) return;
    const stamp = ++this.#clock;
    const generation = this.#generation(watch.daemonId);
    if (watch.state.status !== 'ready') this.#setTaskState(watch, { ...watch.state, status: 'loading', error: null });
    try {
      const answer = await this.#card(machine, watch.id);
      if (
        this.#generation(watch.daemonId) !== generation ||
        this.#tasks.get(taskKey(watch.daemonId, watch.id)) !== watch
      )
        return;
      this.#setTask(watch, stamp, answer);
    } catch (reason) {
      if (
        this.#generation(watch.daemonId) !== generation ||
        this.#tasks.get(taskKey(watch.daemonId, watch.id)) !== watch
      )
        return;
      this.#setTaskState(watch, { ...watch.state, status: 'error', error: failureMessage(reason) });
    }
    this.#armTask(watch);
  }

  #setTask(watch: TaskWatch, stamp: number, answer: TaskResponse | null): void {
    if (stamp <= watch.stamp) return;
    watch.stamp = stamp;
    this.#setTaskState(
      watch,
      answer === null
        ? { status: 'ready', error: null, task: null, missing: true }
        : { status: 'ready', error: null, task: answer.card, missing: false },
    );
  }

  #setTaskState(watch: TaskWatch, state: BoardTaskState): void {
    watch.state = state;
    this.#publish();
  }

  #armTask(watch: TaskWatch): void {
    if (watch.beats === 0) return;
    if (watch.timer !== undefined) this.#env.clearTimeout(watch.timer);
    watch.timer = this.#env.setTimeout(() => {
      watch.timer = undefined;
      if (this.#tasks.get(taskKey(watch.daemonId, watch.id)) !== watch) return;
      if (!this.#env.visible()) this.#armTask(watch);
      else void this.#readTask(watch);
    }, BOARD_DERIVE_MS);
  }

  // -------------------------------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------------------------------

  projectsState(daemonId: DaemonId): BoardProjectsState {
    return this.#projects.get(daemonId) ?? IDLE_BOARD_PROJECTS;
  }

  /** Joins one machine's project list, reading it once; a machine that does not serve it says so. */
  watchProjects(machine: DaemonConnection): () => void {
    this.#connections.set(machine.daemonId, machine);
    this.#projectRefs.set(machine.daemonId, (this.#projectRefs.get(machine.daemonId) ?? 0) + 1);
    if (this.projectsState(machine.daemonId).status === 'idle') void this.refreshProjects(machine);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#projectRefs.set(machine.daemonId, Math.max(0, (this.#projectRefs.get(machine.daemonId) ?? 1) - 1));
    };
  }

  async refreshProjects(machine: DaemonConnection, press: ReadPress = {}): Promise<void> {
    const { daemonId } = machine;
    const generation = this.#generation(daemonId);
    const before = this.projectsState(daemonId);
    if (before.status !== 'ready') this.#setProjects(daemonId, { ...before, status: 'loading', error: null });
    if (before.status === 'idle') void this.#nameFromKept(machine, generation);
    try {
      const projects = await this.#port.projects(machine, press);
      if (this.#generation(daemonId) !== generation) return;
      this.#setProjects(daemonId, { status: 'ready', error: null, projects, keptNames: [] });
    } catch (reason) {
      if (this.#generation(daemonId) !== generation) return;
      this.#setProjects(daemonId, { ...this.projectsState(daemonId), status: 'error', error: failureMessage(reason) });
    }
  }

  /** The names the device kept, so its kept tasks do not stand under a bare id while the machine is away. */
  async #nameFromKept(machine: DaemonConnection, generation: number): Promise<void> {
    const { daemonId } = machine;
    const keptNames = await this.#port.peekProjectNames(machine).catch(() => []);
    const now = this.projectsState(daemonId);
    if (keptNames.length > 0 && now.projects === null && this.#generation(daemonId) === generation)
      this.#setProjects(daemonId, { ...now, keptNames });
  }

  #setProjects(daemonId: DaemonId, state: BoardProjectsState): void {
    this.#projects.set(daemonId, state);
    this.#publish();
  }

  // -------------------------------------------------------------------------------------------------
  // Task ids
  // -------------------------------------------------------------------------------------------------

  idsState(daemonId: DaemonId): BoardIdsState {
    return this.#ids.get(daemonId) ?? IDLE_BOARD_IDS;
  }

  /**
   * Joins one machine's card-id list, reading it once. It is the proof behind `&F12` on every project, so it
   * is never narrowed to a view's query; `board.changed` adds the ids it names, so a task made a moment ago
   * is proved without a re-read.
   */
  watchIds(machine: DaemonConnection): void {
    this.#connections.set(machine.daemonId, machine);
    const { status } = this.idsState(machine.daemonId);
    if (status === 'idle' || status === 'error') void this.refreshIds(machine);
  }

  async refreshIds(machine: DaemonConnection): Promise<void> {
    const { daemonId } = machine;
    const generation = this.#generation(daemonId);
    const before = this.idsState(daemonId);
    if (before.status === 'loading') return;
    this.#setIds(daemonId, { ...before, status: 'loading', error: null });
    try {
      const listed = await this.#port.ids(machine);
      if (this.#generation(daemonId) !== generation) return;
      this.#setIds(daemonId, { status: 'ready', error: null, ids: listed === null ? null : new Set(listed) });
    } catch (reason) {
      if (this.#generation(daemonId) !== generation) return;
      this.#setIds(daemonId, { ...this.idsState(daemonId), status: 'error', error: failureMessage(reason) });
    }
  }

  #noteIds(daemonId: DaemonId, taskIds: readonly TaskId[]): void {
    const current = this.idsState(daemonId);
    if (current.ids === null || taskIds.every(id => current.ids?.has(id) === true)) return;
    this.#setIds(daemonId, { ...current, ids: new Set([...current.ids, ...taskIds]) });
  }

  #setIds(daemonId: DaemonId, state: BoardIdsState): void {
    this.#ids.set(daemonId, state);
    this.#publish();
  }

  // -------------------------------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------------------------------

  /**
   * Sends one action to the machine that owns the task and, when the daemon accepts it, puts the task as
   * the daemon now holds it into every view and page showing it — without waiting for the feed to say so.
   * A refusal changes nothing and comes back as a value.
   */
  async act(
    machine: DaemonConnection,
    id: TaskId,
    request: TaskActionRequestInput,
  ): Promise<BoardResult<TaskView, BoardWriteError>> {
    const generation = this.#generation(machine.daemonId);
    const stamp = ++this.#clock;
    const answer = await this.#port.act(machine, id, request);
    if (!answer.ok) return boardErr(answer.error);
    // The answer was made after the request, so it outranks anything stamped before it settled.
    const settled = ++this.#clock;
    void stamp;
    if (this.#generation(machine.daemonId) === generation) {
      for (const view of this.#views.values()) {
        if (view.machines.has(machine.daemonId)) this.#placeCard(view, machine.daemonId, id, settled, answer.value);
      }
      for (const watch of this.#tasks.values()) {
        if (watch.daemonId === machine.daemonId && watch.id === id) this.#setTask(watch, settled, answer.value);
      }
    }
    return boardOk(answer.value.card);
  }

  /** Where a Work task's spec yes stands now, read from the machine that owns it (`null` when it cannot say). */
  specState(machine: DaemonConnection, id: TaskId, anew = false): Promise<WorkSpecState | null> {
    return this.#reads.read(`spec ${taskKey(machine.daemonId, id)}`, anew, () => this.#port.specState(machine, id));
  }

  /** The owner's yes to a task's spec; the task itself moves when the feed says so. */
  approveSpec(
    machine: DaemonConnection,
    id: TaskId,
    version?: number,
  ): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> {
    return this.#port.approveSpec(machine, id, version);
  }

  /** One version of a task's design, read from the machine that owns it; it throws when the design cannot be read. */
  designOf(machine: DaemonConnection, id: TaskId, version?: number, anew = false): Promise<DesignView | null> {
    const what = `design ${String(version ?? 'now')} ${taskKey(machine.daemonId, id)}`;
    return this.#reads.read(what, anew, () => this.#port.designOf(machine, id, version));
  }

  /** One page or picture of a task's design. */
  designPart(machine: DaemonConnection, id: TaskId, sha: string): Promise<DesignPart> {
    return this.#port.designPart(machine, id, sha);
  }

  /** The comments on a task's design; `null` where the machine keeps none. */
  designComments(machine: DaemonConnection, id: TaskId): Promise<readonly DesignComment[] | null> {
    return this.#port.designComments(machine, id);
  }

  /** One thing the owner does with the comments of a design. */
  commentDesign(
    machine: DaemonConnection,
    id: TaskId,
    act: CommentAct,
  ): Promise<BoardResult<CommentDone, BoardWriteError>> {
    return this.#port.commentDesign(machine, id, act);
  }

  /** The reader had the end of this text of this page on the screen: once the machine has it, every view of that design knows. */
  async readDesignPage(machine: DaemonConnection, id: TaskId, page: string, sha: string): Promise<void> {
    await this.#port.readDesignPage(machine, id, page, sha);
    const key = taskKey(machine.daemonId, id);
    this.#designTexts.set(key, new Set([...(this.#designTexts.get(key) ?? []), sha]));
    this.#publish();
  }

  /** What {@link readDesignPage} was told here, by checksum. */
  designTextsRead(daemonId: DaemonId, id: TaskId): ReadonlySet<string> {
    return this.#designTexts.get(taskKey(daemonId, id)) ?? NO_TEXTS;
  }

  /** The owner's yes to a version of a task's design; the task itself moves when the feed says so. */
  approveDesign(
    machine: DaemonConnection,
    id: TaskId,
    version: number,
  ): Promise<BoardResult<DesignWriteAnswer, BoardWriteError>> {
    return this.#port.approveDesign(machine, id, version);
  }

  /** Who has the task now, or what a start on it would meet. */
  startState(machine: DaemonConnection, id: TaskId): Promise<TaskStartState> {
    return this.#port.startState(machine, id);
  }

  /** Starts a new ferret on the task on the machine that holds it; the task itself moves when the feed says so. */
  start(machine: DaemonConnection, id: TaskId, key?: string): Promise<BoardResult<TaskStartResponse, BoardWriteError>> {
    return this.#port.start(machine, id, key);
  }

  /**
   * Opens a task the owner wrote on `machine` and, when the daemon accepts it, puts it into every view
   * and page showing that machine, like an accepted action does.
   */
  async create(
    machine: DaemonConnection,
    request: TaskCreateRequestInput,
  ): Promise<BoardResult<TaskView, BoardWriteError>> {
    const generation = this.#generation(machine.daemonId);
    const answer = await this.#port.create(machine, request);
    if (!answer.ok) return boardErr(answer.error);
    const settled = ++this.#clock;
    if (this.#generation(machine.daemonId) === generation) {
      for (const view of this.#views.values()) {
        if (view.machines.has(machine.daemonId)) {
          this.#placeCard(view, machine.daemonId, answer.value.card.id, settled, answer.value);
        }
      }
    }
    return boardOk(answer.value.card);
  }

  // -------------------------------------------------------------------------------------------------
  // Forgetting
  // -------------------------------------------------------------------------------------------------

  /** Drops one machine from every view and page, and abandons what it was still being asked. */
  clearDaemon(daemonId: DaemonId): void {
    this.#generations.set(daemonId, this.#generation(daemonId) + 1);
    this.#connections.delete(daemonId);
    this.#projects.delete(daemonId);
    this.#ids.delete(daemonId);
    for (const view of this.#views.values()) {
      view.machines.delete(daemonId);
      view.stamps.delete(daemonId);
      view.units.delete(daemonId);
      view.since.delete(daemonId);
      const slices = new Map(view.state.slices);
      slices.delete(daemonId);
      view.state = { key: view.key, query: view.query, slices };
    }
    for (const [key, watch] of this.#tasks) {
      if (watch.daemonId !== daemonId) continue;
      if (watch.timer !== undefined) this.#env.clearTimeout(watch.timer);
      this.#tasks.delete(key);
    }
    this.#publish();
  }

  #publish(): void {
    for (const listener of this.#listeners) listener();
  }
}
