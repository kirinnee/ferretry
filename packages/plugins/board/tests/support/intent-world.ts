/**
 * THE FAULT-INJECTION WORLD of the dispatcher's invariant (E6h-v2): the real planner, deadline sweep and reconciler, wired as the daemon wires
 * them (`workPlanner`), over the board's in-memory store, with fake Ferrets, Mailbox and taker that LOG EVERY CALL, and a fault plan that can
 * throw, or kill the process (a crash), at any call.
 *
 * A crash is exact: the call either never happened (`before`) or happened and its answer was lost (`after`); from then on every port answers
 * with the crash and logs nothing (a dead process makes no calls), the tick comes back, and `revive()` builds a FRESH planner from the store
 * alone, the way a restarted daemon does.
 */
import {
  type BoardConfig,
  BoardConfigSchema,
  type Task,
  type TaskId,
  type WorkBlock,
  type WorkDispatchTaker,
  type WorkIntent,
  type WorkOrder,
} from '../../contract/index.ts';
import { workPlanner, type WorkDispatchNeeds, type WorkPlannerNeeds } from '../../daemon/work-wiring.ts';
import { type Delivery, type HandOver, configDigestOf } from '../../daemon/lib/work/intent.ts';
import { MACHINE, MemoryBoardStore } from './board.ts';

/** A third project, for the machine shapes that carry three. */
export const THIRD_PROJECT = '33333333-3333-4333-8333-333333333333';

/** The caps a world runs under: the default project's, the machine's, and the projects that carry a cap of their own. */
export interface WorldCaps {
  project: number;
  machine: number;
  /** `project id → maxRunning` for the projects whose entry differs from the default. */
  by?: Readonly<Record<string, number>>;
}
import { APPROVED_SPEC, TOPIC, workTask } from './work.ts';
import { triage } from '../unit/work/fixtures.ts';

const START = '2026-12-20T10:00:00.000Z';

export const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});
export const top = (): Task => named('F1', { kind: 'make', stage: 'spec', topic: TOPIC });
/** The same task at work, with the owner's yes to its plan. */
export const topAtWork = (): Task => named('F1', { kind: 'make', stage: 'work', topic: TOPIC, spec: APPROVED_SPEC });
export const child = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  named(id, work, { parent: { id: 'F1' } as never, ...over });

/** Thrown by a fault; a `Crash` also means the process is dead. */
class Fault extends Error {}
class Crash extends Error {}

export type FaultMode = 'none' | 'throw' | 'before' | 'after';

/** One logged call of an effect (the calls that matter to the invariant), as it reached a fake. */
export interface Call {
  readonly op: 'start' | 'stop' | 'resume' | 'order' | 'send' | 'retry' | 'tell';
  readonly key?: string;
  readonly ferret?: string;
  readonly task?: string;
  /** The tick it was made in. */
  readonly tick: number;
  /** Whether the switch was on when it was made. */
  readonly on: boolean;
  /** The sequence number of the call among all calls of the run. */
  readonly seq: number;
  /** A fault (or crash) had been injected since the last call with this op and key. */
  readonly afterFault: boolean;
  /** The effect was made for an intent decided against a work config that has since moved (a start, send or retry must never be). */
  readonly moved: boolean;
  /** For a start: why it went over its project's cap (the live ferrets that hold a slot there, against the cap in force), else empty. */
  readonly over: string;
  /**
   * What the committed board said of this call when it was made: `intent` (an OPEN intent of this key, or of the ferret for a resume, existed), `closed`
   * (only a closed one did: a best-effort word after a commit), or, for a stop, why it was justified (`undo`, `stop`, `release`, `orphan`), else `none`.
   */
  readonly named: 'intent' | 'closed' | 'undo' | 'stop' | 'release' | 'orphan' | 'none';
}

interface Seen {
  /** Every intent id a write ever stored, by task: `key → outcome kind or 'open'` as of the latest write. */
  readonly intents: Map<string, { task: string; id: number; kind: WorkIntent['kind']; outcome: string }>;
}

export interface World {
  readonly store: MemoryBoardStore;
  readonly calls: Call[];
  readonly live: Set<string>;
  /** `request id → ferret`: what Ferrets minted for each start key (one ferret per key, whatever replays). */
  readonly minted: Map<string, string>;
  /** `ferret → how it ended`; a ferret in neither `live` nor here never existed or crashed. */
  readonly ends: Map<string, 'completed' | 'stopped'>;
  /** The Mailbox ledger by send key: how many times the message was really delivered, and its fate. */
  readonly ledger: Map<
    string,
    { ferret: string; delivered: number; fate: 'pending' | 'delivered' | 'failed'; attempts: number; retryAt?: number }
  >;
  /** Orders a taker executed, by key (a taker is idempotent by key). */
  readonly executed: Map<string, number>;
  /** The lines kept for the leads, in turn. */
  readonly heard: string[];
  /** What the dispatch said it could not do (the kernel's warnings). */
  readonly warnings: string[];
  readonly clock: { now: string };
  readonly knobs: {
    on: boolean;
    caps: WorldCaps;
    folder: boolean;
    conversation: boolean;
    takerFails: boolean;
    /** A taker that answers "no active rounds" (not taken). */
    takerDeclines: boolean;
    /** The Mailbox accepts a send and keeps NO record of it (the ledger answers none). */
    dropSends: boolean;
    /** No Mailbox at all: the hand-over port is absent. */
    noHandOver: boolean;
    /** A line for a lead cannot be kept: its store refuses. */
    linesFail: boolean;
    startRefuses: string | undefined;
    /** Ferrets refuses to resume a lead: the reason it gives. */
    resumeRefuses: string | undefined;
    /** Every stop of a ferret throws (a stop that cannot be made). */
    stopThrows: boolean;
    /** How many `settleStops` a stop takes to end its ferret (0: it ends inside the call). Ferrets stops asynchronously. */
    stopLag: number;
    /** Decides the fault of the NEXT port call: `name` is the port call, `n` the run's call counter. */
    fault: (name: string, n: number) => FaultMode;
    /** Changes the world in the middle of a tick, at a port call: a person edits a cap, flips the switch, takes a task. */
    perturb: ((name: string, n: number) => void) | undefined;
    /** Whether the carrier's held-tasks read (`store.ferretPage`) is a point `perturb` is told about (off: the model's random stream is unchanged). */
    pageReads: boolean;
  };
  /** `ferret → ticks left` for the stops that have been asked and have not yet taken effect. */
  readonly stopping: Map<string, number>;
  /** The tasks whose make rounds (or timer) are running: a taker stops the run it finds, and finds none the second time. */
  readonly rounds: Set<string>;
  /** Start keys whose reservation Ferrets has swept (older than 7 days): read as none, though the ferret may live. */
  readonly expired: Set<string>;
  /** Start keys whose record ended `start_failed`: their launch never ran. */
  readonly failedKeys: Set<string>;
  /** The live round ferrets (Loops' roles): `task`, `ferret`, `project`. */
  readonly roles: { task: string; ferret: string; project: string }[];
  readonly seen: Seen;
  tick: number;
  dead: boolean;
  counter: number;
  planner: ReturnType<typeof workPlanner>;
  /** Builds a fresh planner from the store alone: what a restarted daemon does. */
  revive(): void;
  /** One tick; a crash inside it ends it (the process is dead until `revive`). */
  run(): Promise<void>;
  /** The tasks as stored now. */
  rows(): readonly Task[];
}

/** The cap in force for one project. */
export const projectCapOf = (caps: WorldCaps, project: string): number => caps.by?.[project] ?? caps.project;

/**
 * The places held right now: each ferret that holds a task (a live assignee), each live round role and each live ferret an open start named,
 * per project and across the machine. One count for the per-start cap check and for the quiescence cap check of the model.
 *
 * `reserved` also counts an open start that has launched nothing live (it holds its place by its KEY before the ferret exists), once, and never
 * on top of the live launch of the same key. The per-start check leaves them out (the start being made is itself one); the quiescence check counts them.
 */
export const slotsHeld = (
  world: Pick<World, 'rows' | 'roles' | 'live' | 'minted'>,
  reserved = false,
): { readonly byProject: ReadonlyMap<string, ReadonlySet<string>>; readonly machine: ReadonlySet<string> } => {
  const byProject = new Map<string, Set<string>>();
  const machine = new Set<string>();
  const hold = (project: string, ferret: string): void => {
    byProject.set(project, (byProject.get(project) ?? new Set<string>()).add(ferret));
    machine.add(ferret);
  };
  for (const task of world.rows()) {
    if (task.assignee !== null && task.work !== undefined && world.live.has(task.assignee))
      hold(task.projectId, task.assignee);
    const intent = task.work?.intent;
    const ferret = intent === undefined || intent.outcome !== undefined ? undefined : world.minted.get(intent.key);
    if (ferret !== undefined && world.live.has(ferret)) hold(task.projectId, ferret);
    else if (reserved && intent?.kind === 'start' && intent.outcome === undefined)
      hold(task.projectId, `key:${intent.key}`);
  }
  for (const role of world.roles) if (world.live.has(role.ferret)) hold(role.project, role.ferret);
  return { byProject, machine };
};

export interface WorldOptions {
  readonly tasks: readonly Task[];
  readonly caps?: WorldCaps;
  readonly on?: boolean;
  /** Ferrets that are live before the first tick (a lead, a human's session, a lead's own helper), each with its parent. */
  readonly live?: Readonly<Record<string, string | undefined>>;
}

/** Takes the stops that have been asked one step closer to taking effect: a ferret whose stop is due ends now. */
export const settleStops = (world: Pick<World, 'stopping' | 'live' | 'ends'>): void => {
  for (const [ferret, left] of [...world.stopping]) {
    if (left > 1) world.stopping.set(ferret, left - 1);
    else {
      world.stopping.delete(ferret);
      world.live.delete(ferret);
      world.ends.set(ferret, 'stopped');
    }
  }
};

const addMs = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString();
export const advance = (world: Pick<World, 'clock'>, ms: number): void => {
  world.clock.now = addMs(world.clock.now, ms);
};

export const buildWorld = (options: WorldOptions): World => {
  const store = new MemoryBoardStore(options.tasks);
  const parents = new Map<string, string | undefined>(Object.entries(options.live ?? { lead: undefined }));
  const world: World = {
    store,
    calls: [],
    live: new Set(parents.keys()),
    minted: new Map(),
    ends: new Map(),
    ledger: new Map(),
    executed: new Map(),
    heard: [],
    warnings: [],
    clock: { now: START },
    knobs: {
      on: options.on ?? true,
      caps: options.caps ?? { project: 2, machine: 8 },
      folder: true,
      conversation: true,
      takerFails: false,
      takerDeclines: false,
      dropSends: false,
      noHandOver: false,
      linesFail: false,
      startRefuses: undefined,
      resumeRefuses: undefined,
      stopThrows: false,
      stopLag: 0,
      fault: () => 'none',
      perturb: undefined,
      pageReads: false,
    },
    stopping: new Map(),
    expired: new Set(),
    failedKeys: new Set(),
    rounds: new Set(),
    roles: [],
    seen: { intents: new Map() },
    tick: 0,
    dead: false,
    counter: 0,
    planner: undefined as never,
    revive: () => undefined,
    run: async () => undefined,
    rows: () => [...store.cards.values()],
  };
  const seenEpoch = new Map<string, number>();
  /** How many starts replayed under a key Ferrets had swept (each launches a new ferret and leaves the first alive). */
  let reminted = 0;
  let faultEpoch = 0;

  /**
   * The world changes in the middle of a tick (a person edits a card): every card it writes is a write of the board, which moves the change counter
   * the way every card write does, so a read that rests on one stable revision sees it.
   */
  const perturb = (name: string): void => {
    const before = new Map(store.cards);
    world.knobs.perturb?.(name, world.counter);
    for (const [id, card] of store.cards) if (before.get(id) !== card) store.feed.push({ id, tombstone: false });
  };

  /** Every port call goes through here: it can throw, die before, or die after. A dead process answers nothing and logs nothing. */
  const port = async <T>(
    name: string,
    log: Omit<Call, 'tick' | 'on' | 'seq' | 'afterFault' | 'named' | 'over' | 'moved'> | undefined,
    body: () => Promise<T> | T,
  ): Promise<T> => {
    if (world.dead) throw new Crash('the process is dead');
    world.counter += 1;
    perturb(name);
    noteDue();
    const mode = world.knobs.fault(name, world.counter);
    if (mode === 'throw') {
      faultEpoch += 1;
      throw new Fault(`${name} failed`);
    }
    if (mode === 'before') {
      world.dead = true;
      faultEpoch += 1;
      throw new Crash(`${name}: the process died before it`);
    }
    if (log !== undefined) {
      const id = `${log.op}\u0000${log.key ?? log.ferret ?? ''}`;
      const previous = seenEpoch.get(id);
      seenEpoch.set(id, faultEpoch);
      world.calls.push({
        ...log,
        tick: world.tick,
        on: world.knobs.on,
        seq: world.counter,
        afterFault: previous !== undefined && previous !== faultEpoch,
        named: justify(log),
        over: log.op === 'start' ? overCap(log.key ?? '') : '',
        moved: ['start', 'send', 'retry'].includes(log.op) && movedFor(log.key),
      });
    }
    let result: T;
    try {
      result = await body();
    } catch (error) {
      // an effect that failed on its own (a taker that is down) is a fault too: its replay is legitimate
      faultEpoch += 1;
      throw error;
    }
    if (mode === 'after') {
      world.dead = true;
      faultEpoch += 1;
      throw new Crash(`${name}: the process died after it`);
    }
    return result;
  };
  const digestNow = (): string => configDigestOf(config().work);
  /**
   * Whether an open start is DUE to be undone right now: the task no longer wants it (not at work, dropped, overdue, taken by someone else, no
   * folder), or the work config moved since the decision.
   */
  const dueNow = (task: Task, intent: WorkIntent): boolean =>
    intent.config !== digestNow() ||
    task.dropped !== null ||
    task.work?.stage !== 'work' ||
    (task.assignee !== null && task.assignee !== world.minted.get(intent.key)) ||
    (task.work?.deadline !== undefined && Date.parse(task.work.deadline) <= Date.parse(world.clock.now)) ||
    !world.knobs.folder;
  /**
   * An undo is decided from the facts read at one moment and made at a later one, and the world may change between them (a switch that flipped back).
   * So a start counts as due for the whole tick once it was due at ANY port call of it.
   */
  const dueSeen = new Set<string>();
  const noteDue = (): void => {
    for (const task of store.cards.values()) {
      const intent = task.work?.intent;
      if (intent !== undefined && intent.outcome === undefined && intent.kind === 'start' && dueNow(task, intent))
        dueSeen.add(`${String(world.tick)} ${intent.key}`);
    }
  };
  const movedFor = (key: string | undefined): boolean =>
    [...store.cards.values()].some(
      task =>
        task.work?.intent !== undefined &&
        task.work.intent.outcome === undefined &&
        task.work.intent.key === key &&
        task.work.intent.config !== digestNow(),
    );
  /** A start made while its project's, or the machine's, live slots already fill the cap in force (see {@link slotsHeld}). */
  const overCap = (key: string): string => {
    const id = key.split(':')[1] ?? '';
    const project = store.cards.get(id)?.projectId;
    // a replay of a start that already minted its ferret is the same ferret, not a new slot
    if (project === undefined || world.minted.has(key)) return '';
    const held = slotsHeld(world);
    const here = held.byProject.get(project)?.size ?? 0;
    const cap = projectCapOf(world.knobs.caps, project);
    if (here >= cap) return `${String(here)} slots held in the project against a cap of ${String(cap)}`;
    return held.machine.size >= world.knobs.caps.machine
      ? `${String(held.machine.size)} slots held on the machine against a cap of ${String(world.knobs.caps.machine)}`
      : '';
  };
  /** What the committed board says of a call as it is made. */
  const justify = (call: Pick<Call, 'op' | 'key' | 'ferret'>): Call['named'] => {
    const rows = [...store.cards.values()];
    const open = rows.flatMap(task =>
      task.work?.intent !== undefined && task.work.intent.outcome === undefined ? [task] : [],
    );
    const intents = open.map(task => ({ task, intent: task.work?.intent as WorkIntent }));
    if (call.op === 'stop') {
      const ferret = call.ferret ?? '';
      // An undo is justified only when it is DUE (see {@link dueNow}), now or at any read of this tick. A stop of a launch the task still wants and
      // nobody has taken is not an undo.
      if (
        intents.some(
          each =>
            each.intent.kind === 'start' &&
            world.minted.get(each.intent.key) === ferret &&
            // a helper that holds the task NOW is never undone: a current claim overrides an undo that was due earlier in the tick
            each.task.assignee !== ferret &&
            (dueNow(each.task, each.intent) || dueSeen.has(`${String(world.tick)} ${each.intent.key}`)),
        )
      )
        return 'undo';
      if (
        intents.some(
          each => each.intent.kind === 'stop' && each.task.assignee === ferret && each.task.work?.stage === 'failed',
        )
      )
        return 'stop';
      if (intents.some(each => each.intent.kind === 'continue' && each.intent.ferret === ferret)) return 'release';
      const keys = [...world.minted].filter(([, minted]) => minted === ferret).map(([key]) => key);
      const named =
        keys.some(key => intents.some(each => each.intent.key === key)) ||
        intents.some(each => each.intent.ferret === ferret) ||
        rows.some(task => task.assignee === ferret);
      return keys.length > 0 && !named ? 'orphan' : 'none';
    }
    if (call.op === 'resume')
      return intents.some(each => each.intent.kind === 'lead' && each.intent.ferret === call.ferret)
        ? 'intent'
        : 'none';
    if (intents.some(each => each.intent.key === call.key)) return 'intent';
    return call.key !== undefined && world.seen.intents.has(call.key) ? 'closed' : 'none';
  };
  const noteStored = (task: Task): void => {
    const intent = task.work?.intent;
    if (intent === undefined) return;
    world.seen.intents.set(intent.key, {
      task: task.id,
      id: intent.id,
      kind: intent.kind,
      outcome: intent.outcome?.kind ?? 'open',
    });
  };
  for (const task of options.tasks) noteStored(task);

  const stateOf = (ferret: string, key: string): 'launched' | 'gone' | 'failed' =>
    world.failedKeys.has(key) ? 'failed' : world.live.has(ferret) ? 'launched' : 'gone';
  const ferrets = {
    list: async () => await port('list', undefined, () => [...world.live].map(id => ({ id }))),
    get: async (id: string) =>
      await port('get', undefined, () =>
        world.live.has(id)
          ? { id, state: 'idle', ...(parents.get(id) === undefined ? {} : { parent: parents.get(id) }) }
          : world.ends.has(id)
            ? { id, state: 'stopped', cause: { kind: world.ends.get(id) } }
            : world.minted.size > 0 && [...world.minted.values()].includes(id)
              ? { id, state: 'stopped', cause: { kind: 'crashed' } }
              : undefined,
      ),
    start: async (_request: unknown, _origin: unknown, call: { requestId: string }) =>
      await port('start', { op: 'start', key: call.requestId }, () => {
        if (world.knobs.startRefuses !== undefined) {
          faultEpoch += 1;
          return { ok: false as const, error: { reason: world.knobs.startRefuses } };
        }
        const swept = world.expired.delete(call.requestId);
        if (swept) world.minted.delete(call.requestId);
        const ferret =
          world.minted.get(call.requestId) ?? `h-${String(world.minted.size + 1 + (swept ? ++reminted : 0))}`;
        world.minted.set(call.requestId, ferret);
        if (!world.ends.has(ferret)) {
          world.live.add(ferret);
          parents.set(ferret, 'lead');
        }
        return { ok: true as const, value: ferret };
      }),
    stop: async (ferret: string, _how: string, reason?: string) =>
      await port('stop', { op: 'stop', ferret }, () => {
        void reason;
        if (world.knobs.stopThrows) throw new Fault('the stop could not be made');
        // Ferrets stops asynchronously: the ferret is still live until the stop takes effect (`settleStops`).
        if (world.knobs.stopLag > 0)
          world.stopping.set(ferret, Math.min(world.stopping.get(ferret) ?? 99, world.knobs.stopLag));
        else {
          world.live.delete(ferret);
          world.ends.set(ferret, 'stopped');
        }
      }),
    resume: async (ferret: string) =>
      await port('resume', { op: 'resume', ferret }, () => {
        if (world.knobs.resumeRefuses !== undefined) return { ok: false as const, error: world.knobs.resumeRefuses };
        world.live.add(ferret);
        world.ends.delete(ferret);
        return { ok: true as const, value: ferret };
      }),
    reservationOf: async (key: string) =>
      await port('reservationOf', undefined, () => {
        const ferret = world.minted.get(key);
        return ferret === undefined || world.expired.has(key)
          ? undefined
          : { requestId: key, ferret, state: stateOf(ferret, key) };
      }),
    reservationsWith: async (prefix: string) =>
      await port('reservationsWith', undefined, () =>
        [...world.minted]
          .filter(([key]) => key.startsWith(prefix) && !world.expired.has(key))
          .map(([key, ferret]) => ({ requestId: key, ferret, state: stateOf(ferret, key) })),
      ),
  };

  const handOver: HandOver = {
    record: async (_ferret, key) =>
      await port('record', undefined, (): Delivery => {
        if (!world.knobs.conversation) return { fate: 'unknown' };
        const entry = world.ledger.get(key);
        if (entry === undefined) return { fate: 'none' };
        if (entry.fate === 'delivered') return { fate: 'delivered' };
        if (entry.fate === 'pending') return { fate: 'pending' };
        if (entry.attempts >= 4) return { fate: 'exhausted' };
        // the Mailbox fixes the retry time when the attempt fails, not each time it is read
        entry.retryAt ??= Date.parse(world.clock.now) + 60_000;
        return { fate: 'failed', retryAt: entry.retryAt };
      }),
    send: async (ferret, _message, key) => {
      await port('send', { op: 'send', key, ferret }, () => {
        if (!world.knobs.conversation || world.knobs.dropSends) return;
        const entry = world.ledger.get(key) ?? { ferret, delivered: 0, fate: 'pending' as const, attempts: 1 };
        // The same key twice is ONE message: the ledger keeps the first.
        world.ledger.set(key, entry);
      });
      return await handOver.record(ferret, key);
    },
    retrySend: async (ferret, key) => {
      await port('retry', { op: 'retry', key, ferret }, () => {
        const entry = world.ledger.get(key);
        if (entry !== undefined && entry.fate === 'failed')
          world.ledger.set(key, { ...entry, fate: 'pending', attempts: entry.attempts + 1, retryAt: undefined });
      });
      return await handOver.record(ferret, key);
    },
  };

  const taker: WorkDispatchTaker = {
    dispatch: async (order: WorkOrder) =>
      await port('order', { op: 'order', key: order.key, task: order.task }, () => {
        if (world.knobs.takerFails) throw new Fault('the taker is down');
        if (world.knobs.takerDeclines) return { taken: false as const, why: 'no active rounds' };
        // The production taker never reads the order's key: it stops the ACTIVE run it finds for the task, and finds none the second time.
        if (!world.rounds.has(order.task)) return { taken: false as const, why: 'no active rounds' };
        world.rounds.delete(order.task);
        world.executed.set(order.key, (world.executed.get(order.key) ?? 0) + 1);
        return { taken: true as const };
      }),
  };

  /** A message a ferret got is "delivered" once the ledger says pending and a tick passes: `settle` moves the pending ones. */
  const config = (): BoardConfig =>
    BoardConfigSchema.parse({
      work: {
        dispatch: world.knobs.on ? 'on' : 'off',
        capacity: {
          defaultProject: { maxRunning: world.knobs.caps.project },
          machine: { maxRunning: world.knobs.caps.machine },
          projects: Object.fromEntries(
            Object.entries(world.knobs.caps.by ?? {}).map(([project, maxRunning]) => [project, { maxRunning }]),
          ),
        },
      },
    });

  const wrapped = new Proxy(store, {
    get: (target, property, receiver) => {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== 'function') return value;
      // Every read the planner and the reconciler make can fail or kill the process, and the world can change between two of them.
      if (['openIntents', 'get', 'workAt', 'workHeldBy', 'version', 'read', 'many'].includes(String(property)))
        return async (...args: unknown[]) =>
          await port(
            `store.${String(property)}`,
            undefined,
            async () => await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args),
          );
      if (property === 'write')
        return async (id: TaskId, decide: never, ...rest: never[]) =>
          await port('write', undefined, async () => {
            const result = await (value as (...args: unknown[]) => Promise<unknown>).call(target, id, decide, ...rest);
            const stored = target.cards.get(id);
            if (stored !== undefined) noteStored(stored);
            return result;
          });
      // the carrier's held-tasks read is a point a directed test can change the world at (no fault of its own, and told only when asked)
      if (property === 'ferretPage')
        return (...args: unknown[]) => {
          if (world.knobs.pageReads) perturb('store.ferretPage');
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      return (value as (...args: unknown[]) => unknown).bind(target);
    },
  }) as unknown as MemoryBoardStore;

  const needs = (): WorkPlannerNeeds => ({
    kernel: {
      log: { warn: (message: string) => void world.warnings.push(message) },
      clock: { now: () => world.clock.now, nowMs: () => Date.parse(world.clock.now) },
      events: { publish: () => undefined },
    } as never,
    store: wrapped,
    ferrets: ferrets as never,
    machineId: () => MACHINE,
    config,
    usage: () => undefined,
    projects: () => ({ find: async () => (world.knobs.folder ? { path: '/work/p' } : undefined) }) as never,
    course: () => [{ workers: async () => await port('roles', undefined, () => world.roles) } as never],
    zone: 'UTC',
  });
  const keepLine = (line: string): void => {
    if (world.knobs.linesFail) throw new Error('the lines cannot be written');
    world.heard.push(line);
  };
  const dispatch = (): WorkDispatchNeeds => ({
    ferrets: ferrets as never,
    focus: async () => await port('focus', undefined, () => undefined),
    tell: async (ferret, _message, key) => await port('tell', { op: 'tell', ferret, key }, () => undefined),
    waits: async (task, why) => keepLine(`${task.id} waits: ${why}`),
    began: async (task, ferret) => keepLine(`${ferret} is on ${task.id}`),
    ...(world.knobs.noHandOver ? {} : { handOver }),
    takers: () => [taker],
    bin: 'fy',
  });

  world.revive = () => {
    world.dead = false;
    world.planner = workPlanner(needs(), dispatch());
  };
  world.revive();
  world.run = async () => {
    world.tick += 1;
    try {
      await world.planner.tick();
    } catch {
      // a crash or a port that threw past every guard: the tick is over, the store keeps what was committed
    }
  };
  return world;
};
