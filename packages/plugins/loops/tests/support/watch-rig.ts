import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { emptyStats } from '../../contract/index.ts';
import { type Observation, StartableWatchSpecSchema, type WatchSpec } from '../../contract/index.ts';
import type { LeadMode } from '../../daemon/lib/watch/look.ts';
import { bindingDigest } from '../../daemon/lib/watch/approval.ts';
import type { ProbeRun, ProbeRunner } from '../../daemon/lib/watch/probes.ts';
import { WatchStore } from '../../daemon/lib/watch/store.ts';
import { type TaskRead, type TimerDeps, WatchTimer } from '../../daemon/lib/watch/timer.ts';
import type { FilterInput, Verdicts } from '../../daemon/lib/watch/filters.ts';
import type { WakeSender } from '../../daemon/lib/watch/wake.ts';
import { memoryDb } from './memory-db.ts';

export const T0 = Date.UTC(2027, 0, 1, 17, 0, 0);
const LEAD = 'fy-lead' as FerretId;

export const spec = (over: Record<string, unknown> = {}): WatchSpec =>
  StartableWatchSpecSchema.parse({
    probe: { kind: 'command', target: 'tail -n 5 app.log', timeoutSec: 10 },
    everySec: 60,
    window: 'forever',
    rules: [{ kind: 'contains', text: 'ERROR' }],
    wake: ':aniya',
    decisionApi: false,
    modelFilter: false,
    ...over,
  });

/** A clock the test moves by hand. */
export const virtualClock = (start = T0) => {
  let now = start;
  const clock = {
    now: () => instantFromEpochMs(now),
    nowMs: () => now,
    after: () => () => undefined,
    every: () => () => undefined,
    sleep: async () => undefined,
  } as unknown as Clock;
  return { clock, set: (ms: number) => (now = ms), advance: (ms: number) => (now += ms) };
};

export const quiet = (clock: Clock, over: Partial<Observation> = {}): Observation => ({
  at: clock.now(),
  status: 'ok',
  exitCode: 0,
  text: 'all good',
  fingerprint: 'f1',
  ...over,
});

export async function timerRig(
  options: {
    settings?: { brokenAfter: number; maxProbes: number };
    /** `false`: the lead is gone; `'unknown'`: the Ferrets records are not loaded, so nobody can say. */
    leadExists?: boolean | 'unknown';
    /** The folder the lead's probes run in as the timer reads it (an approval is bound to it); `folder.current` can change mid-test. */
    folder?: string | undefined;
    /** What the decision API and the cheap model say (E13); a function so a test can hold or fail it. */
    filters?: (input: FilterInput) => Promise<Verdicts>;
    /** What the timer's delivery of ended windows does on each fire (E14); the real one is tested on its own. */
    deliver?: () => Promise<void>;
  } = {},
) {
  const time = virtualClock();
  const db = memoryDb(() => time.clock.nowMs());
  const store = new WatchStore(db);
  const runs: ProbeRun[] = [];
  const ran: string[] = [];
  let next: (() => ProbeRun) | undefined;
  let probeGate: Promise<void> | undefined;
  const runner = {
    run: async (approved: { task: string }) => {
      ran.push(approved.task);
      await probeGate;
      const scripted = next?.() ?? { startedAtMs: time.clock.nowMs(), observation: quiet(time.clock) };
      runs.push(scripted);
      return scripted;
    },
  } as unknown as ProbeRunner;
  const woke: { lead: string; sendId: string; message: string }[] = [];
  let wakeOk = true;
  let wakeThrows = false;
  let gate: Promise<void> | undefined;
  let entered: (() => void) | undefined;
  const wake: WakeSender = {
    send: async (lead, sendId, message) => {
      entered?.();
      await gate;
      if (wakeThrows) throw new Error('the conversation is unreachable');
      if (!wakeOk) return false;
      woke.push({ lead, sendId, message });
      return true;
    },
  };
  const folder = { current: 'folder' in options ? options.folder : '/lead-folder' };
  const folderOf = () => folder.current;
  const warnings: string[] = [];
  const asked: FilterInput[] = [];
  /** What the Ferrets port says of the lead now: `live`, `gone` (a complete roster) or `unknown` (still loading). */
  let standing: 'live' | 'gone' | 'unknown' =
    options.leadExists === 'unknown' ? 'unknown' : (options.leadExists ?? true) ? 'live' : 'gone';
  /** What the lead is now: `alive`, `ended` (somebody chose it), `waiting` (a crash) or `unknown`. */
  let alive: 'alive' | 'ended' | 'waiting' | 'unknown' = 'alive';
  /** What the lead's own mode runs unasked: `free` (any command) or `ask`. */
  let mode: LeadMode = 'free';
  /** The walls of the lead's runtime: `open` (none) unless a test says otherwise. */
  let walls: 'walls' | 'open' | 'unknown' = 'open';
  /** The one ferret whose walls they are; absent, everybody's. */
  let walledOnly: string | undefined;
  /** What the Board says of each task: set by the test; `off` answers nothing, `throws` is a Board that cannot be read. */
  const taskEnds = new Map<string, TaskRead>();
  let board: 'on' | 'off' | 'throws' = 'on';
  const boardAsked: string[] = [];
  /** The tasks whose topic is closed. */
  const closed = new Set<string>();
  /** Whether the lead is still at the last message of a watch: it never is unless a test says so. */
  let hearing = (): boolean => false;
  const deps: TimerDeps = {
    store,
    runner,
    clock: time.clock,
    wake,
    ends: { deliver: async () => await options.deliver?.() },
    filters: {
      ask: async input => {
        asked.push(input);
        return (await options.filters?.(input)) ?? {};
      },
    },
    folderOf,
    leadStanding: async () => standing,
    hearing: async () => hearing(),
    leadAlive: async () => alive,
    leadMode: async () => mode,
    walled: async ferret => (walledOnly === undefined || walledOnly === ferret ? walls : 'open'),
    taskEnd: async task => {
      boardAsked.push(task);
      if (board === 'throws') throw new Error('the Board is not running');
      return board === 'off' ? undefined : taskEnds.get(task);
    },
    topicClosed: async task => closed.has(task),
    settings: () => options.settings ?? { brokenAfter: 3, maxProbes: 4 },
    warn: what => warnings.push(what),
  };
  const timer = new WatchTimer(deps);
  /** `by: 'self'` is a watch its ferret started for itself and gave its own yes (creator = the lead). */
  const start = async (task: string, watch: WatchSpec, approved: boolean, again = 0, by: 'owner' | 'self' = 'owner') =>
    await store.start(by === 'self' ? LEAD : 'owner', `start-${task}-${String(again)}`, {
      task,
      spec: watch,
      stats: emptyStats(time.clock.now()),
      lead: LEAD,
      creator: by === 'self' ? LEAD : 'owner',
      approvedDigest: approved
        ? bindingDigest({
            spec: watch,
            lead: LEAD,
            folder: folder.current,
            startedAt: time.clock.nowMs(),
            generation: again + 1,
          })
        : null,
      approvedBy: approved ? by : null,
      startedAt: time.clock.nowMs(),
    });
  return {
    time,
    db,
    store,
    timer,
    folder,
    folderOf,
    setLead: (next: 'live' | 'gone' | 'unknown') => {
      standing = next;
    },
    setAlive: (next: 'alive' | 'ended' | 'waiting' | 'unknown') => {
      alive = next;
    },
    setHearing: (next: () => boolean) => {
      hearing = next;
    },
    setMode: (next: LeadMode) => {
      mode = next;
    },
    leadMode: async () => mode,
    setWalls: (next: 'walls' | 'open' | 'unknown', only?: string) => {
      walls = next;
      walledOnly = only;
    },
    walled: async () => walls,
    /** What the Board says of a task, as the service and the timer ask it. */
    taskEnd: deps.taskEnd,
    /** A daemon restart: a new timer on the same rows and the same ports. */
    restart: () => new WatchTimer(deps),
    /** The Board says this task ended. */
    endTask: (task: string, how: TaskRead) => taskEnds.set(task, how),
    /** The task is back in work. */
    reopenTask: (task: string) => taskEnds.delete(task),
    /** `off`: the Board answers nothing; `throws`: it cannot be read. */
    setBoard: (mode: 'on' | 'off' | 'throws') => {
      board = mode;
    },
    boardAsked,
    closed,
    ran,
    woke,
    warnings,
    asked,
    start,
    script: (fn: () => ProbeRun) => (next = fn),
    failWake: () => (wakeOk = false),
    restoreWake: () => {
      wakeOk = true;
      wakeThrows = false;
    },
    /** Makes every wake send THROW (a port that fails, not one that answers no). */
    throwWake: () => (wakeThrows = true),
    /** Holds every probe until `release()` (a probe still running when a stop arrives). */
    holdProbe: () => {
      const release = Promise.withResolvers<void>();
      probeGate = release.promise;
      return { release: () => release.resolve() };
    },
    /** Holds every wake send until `release()`; `inSend` settles when one is waiting. */
    holdWake: () => {
      const release = Promise.withResolvers<void>();
      const inSend = new Promise<void>(resolve => (entered = resolve));
      gate = release.promise;
      return { release: () => release.resolve(), inSend };
    },
    /** One timer fire and every probe it started, finished. */
    fire: async () => {
      await timer.tick();
      await timer.settled();
    },
  };
}
