import {
  type BoardResponse,
  type TaskView,
  CardViewSchema,
  type LaneSet,
  WorkflowSchema,
} from '../../../contract/index.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { isPrivateTask } from '../../../app/lib/board-human.ts';
import {
  type BoardServerQuery,
  type BoardUnit,
  mergeBoard as mergeBoardOnClock,
  taskMatchesQuery,
} from '../../../app/lib/board-model.ts';
import type { BoardEnvironment } from '../../../app/lib/board-store.ts';
import type { DaemonConnection, DaemonId } from '../../../app/lib/machine.ts';

const daemonConnection = (input: { readonly daemonId: string }): DaemonConnection => ({
  daemonId: input.daemonId as DaemonId,
});

/** The clock the merged boards are read at. */
const NOW = Date.parse('2026-08-01T12:00:00.000Z');
export const PROJECT = '00000000-0000-4000-8000-000000000001';
export const OTHER_PROJECT = '00000000-0000-4000-8000-000000000002';
const LEAD = 'mvuc7tsf-0c3d50df';
export const CHILD = 'mvudnuly-ec442385';
const INSTANT = '2026-08-01T09:00:00.000Z';
const LATER = '2026-08-01T10:00:00.000Z';

export const laptop = daemonConnection({ daemonId: 'daemon/laptop' });
export const phone = daemonConnection({ daemonId: 'daemon/phone' });
export const workstation = daemonConnection({ daemonId: 'daemon/workstation' });

/**
 * Ferretry's lanes before board v3 (Review/CI apart from Implement, Released apart from To test): boards
 * stored then, and hand-made ones, still look like this, and the app draws any lane set.
 */
const CLASSIC_LANES: Pick<LaneSet, 'lanes' | 'variants' | 'doneLane' | 'notGoodLane'> = {
  lanes: [
    { id: 'todo', name: 'Todo', category: 'backlog', staleAfter: '3d' },
    {
      id: 'plan',
      name: 'Plan/Design',
      category: 'active',
      enterOn: ['work.started'],
      ownerGate: true,
      staleAfter: '2h',
    },
    { id: 'implement', name: 'Implement', category: 'active', enterOn: ['work.started'], staleAfter: '2h' },
    {
      id: 'review',
      name: 'Review/CI',
      category: 'review',
      enterOn: ['pr.opened', 'pr.ready', 'signal.done'],
      staleAfter: '24h',
    },
    { id: 'merged', name: 'Merged', category: 'shipped', enterOn: ['pr.merged'], staleAfter: '3d' },
    { id: 'released', name: 'Released', category: 'shipped', enterOn: ['release.published'] },
    { id: 'tested', name: 'To test', category: 'verify', enterOn: ['release.running'], ownerGate: true },
    { id: 'closed', name: 'Closed', category: 'closed', ownerGate: true },
  ],
  variants: Object.fromEntries(
    WorkflowSchema.options.map(workflow => [
      workflow,
      [
        'todo',
        ...(workflow === 'quick' ? [] : ['plan']),
        'implement',
        'review',
        'merged',
        'released',
        'tested',
        'closed',
      ],
    ]),
  ),
  doneLane: 'closed',
  notGoodLane: 'implement',
};

export const laneSetFor = (projectId: string = PROJECT): LaneSet => ({
  projectId,
  version: 1,
  confirmedBy: 'owner',
  proposedBy: LEAD,
  ...CLASSIC_LANES,
});

export const COUNTS = { closedHidden: 0, stale: 0, orphaned: 0, active: 0 };

/** A valid task as a daemon serves it; `extra` overrides any field. */
export const boardTask = (id: string, extra: Record<string, unknown> = {}): TaskView =>
  CardViewSchema.parse({
    format: 1,
    id,
    machineId: 'kirin-box',
    projectId: PROJECT,
    laneId: 'implement',
    kind: 'feature',
    title: `Card ${id}`,
    summary: '',
    ask: { text: 'do it', source: `session:${LEAD}` },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    owner: LEAD,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    workflow: 'design-first',
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: INSTANT,
    createdBy: { kind: 'ferret', name: LEAD, ferret: LEAD },
    history: [
      { seq: 1, at: INSTANT, actor: { kind: 'ferret', name: LEAD, ferret: LEAD }, type: 'created', laneId: 'todo' },
    ],
    lastTouchedAt: LATER,
    touchedBy: LEAD,
    activity: 'active',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, review: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    suggestedLane: null,
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    askedBy: 'person',
    ...extra,
  });

/** A task as a newer daemon serves it: who it was asked for, and (when given) the human task it serves. */
export const originTask = (
  id: string,
  origin: 'human' | 'agent',
  humanParent?: { id: string } | null,
  extra: Record<string, unknown> = {},
): TaskView =>
  Object.assign(
    boardTask(id, { askedBy: origin === 'agent' ? 'agent' : 'person', ...extra }),
    humanParent === undefined ? { origin } : { origin, humanParent },
  );

/** The tasks as an older daemon serves them: nothing says who asked for any of them. */
export const unasked = (tasks: readonly TaskView[]): TaskView[] => tasks.map(({ askedBy: _askedBy, ...rest }) => rest);

export const boardAnswer = (tasks: readonly TaskView[], extra: Partial<BoardResponse> = {}): BoardResponse => ({
  projectId: null,
  laneSet: null,
  cards: [...tasks],
  counts: COUNTS,
  nextCursor: null,
  quarantined: [],
  ...extra,
});

/** What a daemon would answer a board query with, for `servedBoard`. */
type Served = (
  daemon: DaemonConnection,
  query: BoardServerQuery,
  cursor?: string,
  limit?: number,
) => Promise<BoardResponse>;

/** Whether a task is in the unit a page reads. */
const inUnit = (task: TaskView, unit: BoardUnit): boolean =>
  unit.kind === 'lane'
    ? task.projectId === unit.project &&
      task.laneId === unit.lane &&
      isPrivateTask(task) === (unit.visibility === 'private')
    : unit.kind === 'parent'
      ? task.parent?.id === unit.parent
      : unit.ferrets.some(ferret => task.owner === ferret || task.assignee === ferret);

/**
 * A daemon that answers its board from one function (the shape `GET /v1/board` used to have): every page, the counts and
 * the projects are read from `read`, and a page is the tasks of its lane (or children, or ferrets). A page names no next
 * page and a delta is everything held, so a test that wants more writes its own `find` / `changes`. The projects (and so
 * the lanes a board view reads) are the test's own: `fakePort({ projects, ...servedBoard(read) })`.
 */
export const servedBoard = (read: Served): Partial<BoardPort> => ({
  find: async (daemon, query, unit, cursor) => {
    const answer = await read(daemon, query, cursor);
    return {
      v: 1 as const,
      tasks: answer.cards.filter(task => inUnit(task, unit)),
      next: answer.nextCursor,
      version: 1,
      category: null,
      laneSet: answer.laneSet,
    };
  },
  counts: async (daemon, query) => {
    const answer = await read(daemon, query);
    return { counts: answer.counts, lanes: {}, version: 1, quarantined: answer.quarantined };
  },
  // A delta of everything the daemon holds is a valid delta (a superset): the client keeps the ones in its scope.
  changes: async (daemon, query, since) => ({
    v: 1 as const,
    tasks: (await read(daemon, query)).cards,
    gone: [],
    reset: false,
    version: since + 1,
  }),
});

/** A port that answers an empty board, no tasks and no projects route; override what a test cares about. */
export const fakePort = (
  overrides: Partial<BoardPort> & { readonly calls?: string[] } = {},
): BoardPort & { readonly calls: string[] } => {
  const { calls = [], ...rest } = overrides;
  const port: BoardPort = {
    find: async (daemon, _query, unit, cursor) => {
      calls.push(`find:${daemon.daemonId}:${unit.kind === 'lane' ? unit.lane : unit.kind}:${cursor ?? ''}`);
      return { v: 1, tasks: [], next: null, version: 1, category: null, laneSet: null };
    },
    peekFind: async () => undefined,
    changes: async (daemon, _query, since) => {
      calls.push(`changes:${daemon.daemonId}:${since}`);
      return { v: 1, tasks: [], gone: [], reset: false, version: since };
    },
    counts: async daemon => {
      calls.push(`counts:${daemon.daemonId}`);
      return { counts: COUNTS, lanes: {}, version: 1, quarantined: [] };
    },
    peekCounts: async () => undefined,
    history: async (_daemon, _id) => ({ events: [], before: null }),
    card: async (daemon, id) => {
      calls.push(`card:${daemon.daemonId}:${id}`);
      return null;
    },
    ids: async daemon => {
      calls.push(`ids:${daemon.daemonId}`);
      return [];
    },
    projects: async daemon => {
      calls.push(`projects:${daemon.daemonId}`);
      return [];
    },
    agenda: async () => null,
    version: async () => '4.110.0',
    lanes: async () => {
      throw new Error('lanes was not expected');
    },
    act: async () => {
      throw new Error('act was not expected');
    },
    create: async () => {
      throw new Error('create was not expected');
    },
    start: async () => {
      throw new Error('start was not expected');
    },
    ...rest,
  };
  return Object.assign(port, { calls });
};

/** Timers by hand: `fire()` runs every timer that is due, `visible` is the page's visibility. */
export const fakeEnvironment = (): BoardEnvironment & {
  visible: () => boolean;
  show(visible: boolean): void;
  fire(): void;
  pending(): number;
  advance(milliseconds: number): void;
} => {
  let now = 1_000;
  let shown = true;
  let next = 1;
  const timers = new Map<number, { readonly at: number; readonly callback: () => void }>();
  return {
    now: () => now,
    setTimeout: (callback, milliseconds) => {
      const handle = next++;
      timers.set(handle, { at: now + milliseconds, callback });
      return handle;
    },
    clearTimeout: handle => void timers.delete(handle as number),
    visible: () => shown,
    show: visible => {
      shown = visible;
    },
    fire: () => {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= now);
      for (const [handle, timer] of due) {
        timers.delete(handle);
        timer.callback();
      }
    },
    pending: () => timers.size,
    advance: milliseconds => {
      now += milliseconds;
    },
  };
};

/** A promise settled from outside, to put one read after another. */
export const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

export const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(done => setTimeout(done, 0));
};

/** The merged board of one machine, for tests that draw tasks and need real `BoardModel` tasks. */
export const boardModelOf = async (
  tasks: readonly TaskView[],
  filters?: import('../../../app/lib/board-model.ts').BoardFilters,
) => {
  const { mergeBoard, NO_BOARD_FILTERS } = await import('../../../app/lib/board-model.ts');
  return mergeBoard(
    [
      {
        daemonId: laptop.daemonId,
        machine: 'laptop',
        version: '4.110.0',
        cards: tasks,
        laneSets: new Map([
          [PROJECT, laneSetFor()],
          [OTHER_PROJECT, laneSetFor(OTHER_PROJECT)],
        ]),
        counts: COUNTS,
        quarantined: [],
        laneCounts: new Map(),
        moreLanes: new Set(),
      },
    ],
    filters ?? NO_BOARD_FILTERS,
    NOW,
  );
};

/** `mergeBoard` read at {@link NOW} unless a test names its own clock, so no test depends on the real one. */
export const mergeBoardAt = (
  machines: Parameters<typeof mergeBoardOnClock>[0],
  filters: Parameters<typeof mergeBoardOnClock>[1],
  now: number = NOW,
) => mergeBoardOnClock(machines, filters, now);

/**
 * A daemon that holds tasks and answers the board's Find the way the real one does: a lane page is the tasks of its lane
 * in id order, \`pageSize\` at a time with a cursor; a delta is the tasks written after \`since\` and the ids removed; the
 * counts are each lane's number. Each machine has its own tasks (\`on(machine)\`); an unnamed machine reads \`default\`.
 *
 *     const daemon = fakeDaemon([boardTask('F1')]);
 *     daemon.on(laptop).set(boardTask('F2', { laneId: 'review' }));   // a write: it is in the log
 *     fakePort({ ...daemon.port })
 */
export interface FakeMachine {
  readonly tasks: Map<string, TaskView>;
  /** Every write, in order: the change counter is its length. */
  readonly log: { readonly id: string; readonly gone: boolean }[];
  set(task: TaskView): void;
  remove(id: string): void;
}

export const fakeDaemon = (
  initial: readonly TaskView[] = [],
  options: { readonly pageSize?: number; readonly laneSet?: LaneSet } = {},
) => {
  const laneSet = options.laneSet ?? laneSetFor();
  const machines = new Map<string, FakeMachine>();
  const calls: string[] = [];
  const on = (daemon: DaemonConnection): FakeMachine => {
    const known = machines.get(daemon.daemonId);
    if (known !== undefined) return known;
    const machine: FakeMachine = {
      tasks: new Map(initial.map(task => [task.id, task])),
      log: initial.map(task => ({ id: task.id, gone: false })),
      set: task => {
        machine.tasks.set(task.id, task);
        machine.log.push({ id: task.id, gone: false });
      },
      remove: id => {
        machine.tasks.delete(id);
        machine.log.push({ id, gone: true });
      },
    };
    machines.set(daemon.daemonId, machine);
    return machine;
  };
  const natural = (left: TaskView, right: TaskView): number =>
    left.id.localeCompare(right.id, undefined, { numeric: true });
  const port: Partial<BoardPort> & { readonly calls: string[] } = {
    calls,
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/x', laneSet }] as never,
    find: async (daemon, query, unit, cursor) => {
      calls.push(
        `find:${daemon.daemonId}:${unit.kind === 'lane' ? `${unit.lane}/${unit.visibility}` : unit.kind}:${cursor ?? ''}`,
      );
      const machine = on(daemon);
      const wanted = [...machine.tasks.values()]
        .filter(task => inUnit(task, unit) && taskMatchesQuery(task, laneSet, { ...query, laneIds: null, limit: null }))
        .sort(natural);
      const size = query.limit ?? options.pageSize ?? 50;
      const from = cursor === undefined ? 0 : Number(cursor.slice(1));
      const shown = wanted.slice(from, from + size);
      return {
        v: 1,
        tasks: shown,
        next: from + size < wanted.length ? `o${from + size}` : null,
        version: machine.log.length,
        category: null,
        laneSet: unit.kind === 'lane' ? laneSet : null,
      };
    },
    changes: async (daemon, query, since) => {
      calls.push(`changes:${daemon.daemonId}:${since}`);
      const machine = on(daemon);
      if (since > machine.log.length) return { v: 1, tasks: [], gone: [], reset: true, version: machine.log.length };
      const written = machine.log.slice(since);
      const ids = [...new Set(written.map(entry => entry.id))];
      const now = ids.flatMap(id => machine.tasks.get(id) ?? []);
      const inScope = (task: TaskView) => taskMatchesQuery(task, laneSet, { ...query, laneIds: null });
      return {
        v: 1,
        tasks: now.filter(inScope),
        // A task that is no longer here, or no longer in the scope, is gone from it (the daemon says so, as it does).
        gone: ids.filter(id => {
          const task = machine.tasks.get(id);
          return task === undefined || !inScope(task);
        }),
        reset: false,
        version: machine.log.length,
      };
    },
    counts: async daemon => {
      calls.push(`counts:${daemon.daemonId}`);
      const machine = on(daemon);
      const lanes: Record<string, number> = {};
      for (const task of machine.tasks.values())
        if (!isPrivateTask(task) && task.dropped === null) lanes[task.laneId] = (lanes[task.laneId] ?? 0) + 1;
      // A snoozed task still holds (its deadline is ahead) stays stored in its old lane and reads as parked: the daemon counts it apart.
      const snoozed: Record<string, number> = {};
      for (const task of machine.tasks.values())
        if (
          !isPrivateTask(task) &&
          task.dropped === null &&
          task.snoozed != null &&
          task.snoozed.laneId === task.laneId &&
          task.work === undefined &&
          Date.parse(task.snoozed.until) > Date.now()
        )
          snoozed[task.laneId] = (snoozed[task.laneId] ?? 0) + 1;
      // A dropped task is left out of the lane counts and counted apart, by the lane it is stored in.
      const dropped: Record<string, number> = {};
      for (const task of machine.tasks.values())
        if (!isPrivateTask(task) && task.dropped !== null) dropped[task.laneId] = (dropped[task.laneId] ?? 0) + 1;
      return {
        counts: COUNTS,
        lanes: { [PROJECT]: lanes },
        snoozed: { [PROJECT]: snoozed },
        dropped: { [PROJECT]: dropped },
        version: machine.log.length,
        quarantined: [],
      };
    },
    card: async (daemon, id) => {
      calls.push(`card:${daemon.daemonId}:${id}`);
      const found = on(daemon).tasks.get(id);
      return found === undefined ? null : { card: found, laneSet };
    },
  };
  return { port, on, calls, laneSet };
};

/** A ferret's agenda as the daemon answers it (`GET /v1/ferrets/:ferretId/agenda`), with these open items. */
export const agendaOf = (...items: Record<string, unknown>[]) => ({
  v: 1,
  sessionId: 'f1',
  items: items.map(item => ({
    source: 'agent-raised',
    sourceRef: null,
    subject: 'a question',
    why: 'nothing else can proceed',
    howToResolve: 'answer it',
    waitingSince: '2026-12-20T09:05:00.000Z',
    raisedBy: 'agent',
    raisedBySession: 'f1',
    raisedByName: null,
    ...item,
  })),
  resolved: [],
  count: items.length,
  parseErrors: 0,
  updatedAt: '2026-12-20T10:00:00.000Z',
});
