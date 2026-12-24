import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { emptyStats } from '../../contract/index.ts';
import { type Observation, StartableWatchSpecSchema, type WatchSpec } from '../../contract/index.ts';
import { bindingDigest } from '../../daemon/lib/watch/approval.ts';
import type { ProbeRun, ProbeRunner } from '../../daemon/lib/watch/probes.ts';
import { WatchStore } from '../../daemon/lib/watch/store.ts';
import { WakeFile } from '../../daemon/lib/watch/wake-file.ts';
import { WatchTimer } from '../../daemon/lib/watch/timer.ts';
import { WATCH_WAKES_STATE, WatchWakesFileSchema, type WatchWakesFile } from '../../contract/index.ts';
import type { FilterInput, Verdicts } from '../../daemon/lib/watch/filters.ts';
import type { WakeSender } from '../../daemon/lib/watch/wake.ts';
import { memoryDb } from './memory-db.ts';

/** The kernel's state port for `watch-wakes.json`, in memory: `read` and `update` as the real one answers them. `unreadable()` makes the file damaged. */
export const memoryWakeState = () => {
  let value: WatchWakesFile | undefined;
  let damaged = false;
  let readOnly = false;
  const port = {
    read: async (file: unknown) => {
      if (file !== WATCH_WAKES_STATE) throw new Error('only the wake file is declared here');
      return damaged ? { ok: false as const, error: { kind: 'damaged' } } : { ok: true as const, value };
    },
    update: async (file: unknown, fn: (current: WatchWakesFile | undefined) => WatchWakesFile) => {
      if (file !== WATCH_WAKES_STATE) throw new Error('only the wake file is declared here');
      if (damaged) return { ok: false as const, error: { kind: 'damaged' } };
      const next = fn(value);
      // The real port answers ok WITHOUT writing when the change returns the very object it was given.
      if (next === value) return { ok: true as const, value };
      if (readOnly) return { ok: false as const, error: { kind: 'damaged' } };
      value = WatchWakesFileSchema.parse(next);
      return { ok: true as const, value };
    },
  };
  return {
    port: port as unknown as ConstructorParameters<typeof WakeFile>[0],
    unreadable: () => (damaged = true),
    /** The file still reads but a write fails (no space, no permission). */
    unwritable: () => (readOnly = true),
    writable: () => (readOnly = false),
    readable: () => (damaged = false),
    now: () => value,
  };
};

export const T0 = Date.UTC(2027, 0, 1, 17, 0, 0);
export const LEAD = 'fy-lead' as FerretId;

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
    /** The wake file's state: shared by two rigs to model a restart (the same file, a new timer). */
    wakeState?: ReturnType<typeof memoryWakeState>;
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
  const wakeState = options.wakeState ?? memoryWakeState();
  const wakes = new WakeFile(wakeState.port);
  const limited: string[] = [];
  const timer = new WatchTimer({
    store,
    wakes,
    changed: task => limited.push(task),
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
    settings: () => options.settings ?? { brokenAfter: 3, maxProbes: 4 },
    warn: what => warnings.push(what),
  });
  const start = async (task: string, watch: WatchSpec, approved: boolean, again = 0) =>
    await store.start('owner', `start-${task}-${String(again)}`, {
      task,
      spec: watch,
      stats: emptyStats(time.clock.now()),
      lead: LEAD,
      creator: 'owner',
      approvedDigest: approved
        ? bindingDigest({
            spec: watch,
            lead: LEAD,
            folder: folder.current,
            startedAt: time.clock.nowMs(),
            generation: again + 1,
          })
        : null,
      approvedBy: approved ? 'owner' : null,
      startedAt: time.clock.nowMs(),
    });
  return {
    time,
    db,
    store,
    wakes,
    wakeState,
    limited,
    timer,
    folder,
    folderOf,
    setLead: (next: 'live' | 'gone' | 'unknown') => {
      standing = next;
    },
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
