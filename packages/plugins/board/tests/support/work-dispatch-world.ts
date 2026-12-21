import {
  type BoardConfig,
  BoardConfigSchema,
  type Task,
  type RoundRolesSource,
  type TaskId,
  type WorkBlock,
  type WorkDispatchTaker,
} from '../../contract/index.ts';
import type { HandOver } from '../../daemon/lib/work/intent.ts';
import { workPlanner, type WorkDispatchNeeds, type WorkPlannerNeeds } from '../../daemon/work-wiring.ts';
import { lanes, MACHINE, PROJECT } from './board.ts';
import { type BoardDbRig, boardDbRig } from './board-db-rig.ts';
import { TOPIC, workTask } from './work.ts';
import { triage } from '../unit/work/fixtures.ts';

/** The Work dispatch on the real board store (E6 integration): shared by every test file that plays a tick against it. */
const LATER = '2026-10-30T10:01:00.000Z';
/** The injected clock: a test moves it (a polite stop that takes a while), and every `world` starts it at LATER. */
export const clock = { now: LATER };
const rigs: BoardDbRig[] = [];
/** Disposes every database a test of this file opened: the file calls it from its own `afterEach`. */
export const disposeRigs = async (): Promise<void> => {
  for (const rig of rigs.splice(0)) await rig.dispose();
};

const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});
export const top = (): Task => named('F1', { kind: 'make', stage: 'spec', topic: TOPIC });
export const child = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  named(id, work, { parent: { id: 'F1' } as never, ...over });

/** A roster of ferrets that keeps what it was asked: a start is named by its request id, so the same name is the same ferret. */
export const roster = (initial: string[] = ['lead'], onStop: (ferret: string) => void = () => undefined) => {
  const live = new Set(initial);
  const minted = new Map<string, string>();
  const calls = { starts: [] as string[], stops: [] as string[], resumes: [] as string[] };
  /** How a ferret that is gone ended (Ferrets' end cause): none says a crash. */
  const ends = new Map<string, 'completed' | 'stopped'>();
  /** What a resume of a ferret answers when it is refused (a ferret absent here resumes). */
  const refusals = new Map<string, string>();
  /** Who started whom: every ferret but the topic's lead was started by it (a helper); a test names a ferret that has no parent (an owner's lead). */
  const parents = new Map<string, string | undefined>([['lead', undefined]]);
  const ferrets = {
    list: async () => [...live].map(id => ({ id })),
    get: async (id: string) =>
      live.has(id)
        ? {
            id,
            state: 'idle',
            ...(parents.has(id)
              ? parents.get(id) === undefined
                ? {}
                : { parent: parents.get(id) }
              : { parent: 'lead' }),
          }
        : ends.has(id)
          ? { id, state: 'stopped', cause: { kind: ends.get(id) } }
          : undefined,
    start: async (_request: unknown, _origin: unknown, call: { requestId: string }) => {
      calls.starts.push(call.requestId);
      if (!minted.has(call.requestId)) minted.set(call.requestId, `h-${String(minted.size + 1)}`);
      const id = minted.get(call.requestId) as string;
      live.add(id);
      return { ok: true, value: id };
    },
    reservationOf: async (key: string) => {
      const ferret = minted.get(key);
      return ferret === undefined
        ? undefined
        : { requestId: key, ferret, state: live.has(ferret) ? 'launched' : 'gone' };
    },
    reservationsWith: async (prefix: string) =>
      [...minted]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, ferret]) => ({
          requestId: key,
          ferret,
          state: live.has(ferret) ? ('launched' as const) : ('gone' as const),
        })),
    stop: async (ferret: string) => {
      calls.stops.push(ferret);
      live.delete(ferret);
      onStop(ferret);
    },
    resume: async (ferret: string) => {
      calls.resumes.push(ferret);
      const refused = refusals.get(ferret);
      if (refused !== undefined) return { ok: false, error: { reason: refused } };
      live.add(ferret);
      return { ok: true, value: ferret };
    },
  };
  return { live, calls, ferrets, ends, refusals, parents };
};

export const world = async (tasks: readonly Task[], config: unknown = {}, ferrets = roster()) => {
  clock.now = LATER;
  const told: { ferret: string; message: string }[] = [];
  /** The Mailbox, as a ledger that delivers at once: the hand-overs it was given, by their key (one key is one message). */
  const handed: { ferret: string; message: string; key: string }[] = [];
  const handOver: HandOver = {
    record: async (_ferret, key) => ({ fate: handed.some(each => each.key === key) ? 'delivered' : 'none' }),
    send: async (ferret, message, key) => {
      if (!handed.some(each => each.key === key)) handed.push({ ferret, message, key });
      return { fate: 'delivered' };
    },
    retrySend: async () => ({ fate: 'delivered' }),
  };
  /** Who runs rounds (the round-roles sources) and who takes a make task's orders: a test fills them. */
  const sources: RoundRolesSource[] = [];
  const takers: WorkDispatchTaker[] = [];
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  const needs = (store: WorkPlannerNeeds['store'] = rig.store): WorkPlannerNeeds => ({
    kernel: {
      log: { warn: () => undefined },
      clock: { now: () => clock.now, nowMs: () => Date.parse(clock.now) },
      events: { publish: () => undefined },
    } as never,
    store,
    service: { laneSetsFor: async () => new Map([[PROJECT, lanes(PROJECT)]]) } as never,
    obligations: { openAll: async () => new Map() },
    ferrets: ferrets.ferrets as never,
    machineId: () => MACHINE,
    config: (): BoardConfig => BoardConfigSchema.parse({ work: { dispatch: 'on', ...(config as object) } }),
    usage: () => undefined,
    projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    roundRoles: () => sources,
    zone: 'UTC',
  });
  const dispatch: WorkDispatchNeeds = {
    ferrets: ferrets.ferrets as never,
    focus: async () => undefined,
    tell: async (ferret, message) => void told.push({ ferret, message }),
    handOver,
    takers: () => takers,
    bin: 'fy',
  };
  return { rig, ferrets, needs, dispatch, sources, takers, told, handed, planner: workPlanner(needs(), dispatch) };
};

export const stored = async (rig: BoardDbRig, id: string): Promise<Task | undefined> =>
  await rig.store.get(id as TaskId);
