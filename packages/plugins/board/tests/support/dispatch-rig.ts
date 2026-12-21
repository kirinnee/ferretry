import { err, ok, type Result } from '@ferretry/std';
import type { Task, WorkBlock, WorkDispatchTaker, WorkOrder } from '../../contract/index.ts';
import { type DispatchPorts, type Dispatchable, WorkDispatcher } from '../../daemon/lib/work/dispatch.ts';
import type { HolderEnd } from '../../daemon/lib/work/holder-action.ts';
import type { Plan } from '../../daemon/lib/work/scheduler.ts';
import { LATER } from './work-plan-rig.ts';
import { workTask } from './work.ts';
import { triage } from '../unit/work/fixtures.ts';
import { BoardIndex } from '../../daemon/lib/board/index.ts';
import { ACT_REVISION } from '../../daemon/lib/work/act-gate.ts';

export const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});

export const planOf = (over: Partial<Plan> = {}): Plan => ({
  assign: [],
  stalled: [],
  failed: [],
  preempt: [],
  ...over,
});

export const readable = (over: Partial<Dispatchable> = {}): Dispatchable => ({
  [ACT_REVISION]: 1,
  plan: planOf(),
  kept: [],
  closed: [],
  ...over,
});

/** Everything the dispatcher did through its ports, in order, and the knobs a test turns. */
export interface DispatchRig {
  readonly dispatcher: WorkDispatcher;
  readonly tasks: Map<string, Task>;
  readonly live: Set<string>;
  readonly calls: string[];
  readonly starts: { folder: string; title: string; prompt: string; lead: string; key: string }[];
  readonly resumes: { ferret: string; message: string }[];
  readonly stops: { ferret: string; how: string; reason: string }[];
  readonly told: { ferret: string; message: string; key: string }[];
  readonly focused: string[];
  readonly orders: WorkOrder[];
  readonly changed: string[];
  readonly warnings: string[];
  readonly set: {
    lead: string | undefined;
    folder: string | undefined;
    takers: WorkDispatchTaker[];
    /** What a start answers; the default mints one ferret per key. */
    start: (job: { key: string }) => Result<string, string> | Promise<Result<string, string>>;
    resume: Result<string, string>;
    /** Why a ferret that is not live ended (a crash unless a test says it was chosen). */
    end: (ferret: string) => HolderEnd;
    /** Whether Ferrets' lineage proves a ferret is a helper (it has a parent); a test says a lead or an unreadable one is not. */
    helper: (ferret: string) => boolean;
    stop: () => void;
    told: () => void;
    focus: () => void;
    liveFails: boolean;
    /** The switch `work.dispatch`: on unless a test turns it off. */
    enabled: boolean;
    write: (() => void) | undefined;
  };
}

export const dispatchRig = (tasks: readonly Task[], over: Partial<DispatchPorts> = {}): DispatchRig => {
  const map = new Map(tasks.map(task => [task.id as string, task]));
  const live = new Set<string>();
  const calls: string[] = [];
  const minted = new Map<string, string>();
  const rig: DispatchRig = {
    tasks: map,
    live,
    calls,
    starts: [],
    resumes: [],
    stops: [],
    told: [],
    focused: [],
    orders: [],
    changed: [],
    warnings: [],
    set: {
      lead: 'lead',
      folder: '/work/p',
      takers: [],
      start: job => {
        if (!minted.has(job.key)) minted.set(job.key, `ferret-${String(minted.size + 1)}`);
        return ok(minted.get(job.key) as string);
      },
      resume: ok('resumed'),
      end: () => 'crashed',
      helper: () => true,
      stop: () => undefined,
      told: () => undefined,
      focus: () => undefined,
      liveFails: false,
      enabled: true,
      write: undefined,
    },
    dispatcher: undefined as never,
  };
  const ports: DispatchPorts = {
    snapshot: async () => ({
      tasks: [...map.values()],
      eligible: [...map.values()],
      index: new BoardIndex([...map.values()], tasks[0]?.machineId ?? ''),
      revision: 1,
      live: new Set(live),
      roles: [],
    }),
    now: () => LATER,
    enabled: () => rig.set.enabled,
    task: async id => map.get(id),
    live: async () => {
      if (rig.set.liveFails) throw new Error('the roster is down');
      return new Set(live);
    },
    leadOf: async () => rig.set.lead,
    folderOf: async () => rig.set.folder,
    takers: () => rig.set.takers,
    ferrets: {
      startHelper: async job => {
        calls.push(`start:${job.key}`);
        rig.starts.push(job);
        return await rig.set.start(job);
      },
      resume: async (ferret, message) => {
        calls.push(`resume:${ferret}`);
        rig.resumes.push({ ferret, message });
        return rig.set.resume;
      },
      endOf: async ferret => rig.set.end(ferret),
      isHelper: async ferret => rig.set.helper(ferret),
      stop: async (ferret, how, reason) => {
        calls.push(`stop:${ferret}`);
        rig.stops.push({ ferret, how, reason });
        rig.set.stop();
      },
    },
    told: async (ferret, message, key) => {
      rig.told.push({ ferret, message, key });
      rig.set.told();
    },
    focus: async ferret => {
      rig.focused.push(ferret);
      rig.set.focus();
    },
    write: async (id, decide) => {
      rig.set.write?.();
      const out = await decide(map.get(id));
      if (out.task !== null) map.set(id, out.task);
      return out.result;
    },
    changed: list => rig.changed.push(...list.map(task => task.id as string)),
    diagnostics: { warn: message => rig.warnings.push(message) },
    bin: 'fy',
    ...over,
  };
  return Object.assign(rig, { dispatcher: new WorkDispatcher(ports) });
};

export const failing = (message: string): Result<string, string> => err(message);
