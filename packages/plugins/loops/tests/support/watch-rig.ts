import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { emptyStats } from '../../contract/index.ts';
import { type Observation, StartableWatchSpecSchema, type WatchSpec } from '../../contract/index.ts';
import { specDigest } from '../../daemon/lib/watch/approval.ts';
import type { ProbeRun, ProbeRunner } from '../../daemon/lib/watch/probes.ts';
import { WatchStore } from '../../daemon/lib/watch/store.ts';
import { WatchTimer } from '../../daemon/lib/watch/timer.ts';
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
  options: { settings?: { brokenAfter: number; maxProbes: number }; leadExists?: boolean } = {},
) {
  const time = virtualClock();
  const db = memoryDb(() => time.clock.nowMs());
  const store = new WatchStore(db);
  const runs: ProbeRun[] = [];
  const ran: string[] = [];
  let next: (() => ProbeRun) | undefined;
  const runner = {
    run: async (approved: { task: string }) => {
      ran.push(approved.task);
      const scripted = next?.() ?? { startedAtMs: time.clock.nowMs(), observation: quiet(time.clock) };
      runs.push(scripted);
      return scripted;
    },
  } as unknown as ProbeRunner;
  const woke: { lead: string; sendId: string; message: string }[] = [];
  let wakeOk = true;
  const wake: WakeSender = {
    send: async (lead, sendId, message) => {
      if (!wakeOk) return false;
      woke.push({ lead, sendId, message });
      return true;
    },
  };
  const warnings: string[] = [];
  const timer = new WatchTimer({
    store,
    runner,
    clock: time.clock,
    wake,
    leadExists: async () => options.leadExists ?? true,
    settings: () => options.settings ?? { brokenAfter: 3, maxProbes: 4 },
    warn: what => warnings.push(what),
  });
  const start = async (task: string, watch: WatchSpec, approved: boolean) =>
    await store.start('owner', `start-${task}`, {
      task,
      spec: watch,
      stats: emptyStats(time.clock.now()),
      lead: LEAD,
      creator: 'owner',
      approvedDigest: approved ? specDigest(watch) : null,
      approvedBy: approved ? 'owner' : null,
      startedAt: time.clock.nowMs(),
    });
  return {
    time,
    db,
    store,
    timer,
    ran,
    woke,
    warnings,
    start,
    script: (fn: () => ProbeRun) => (next = fn),
    failWake: () => (wakeOk = false),
    /** One timer fire and every probe it started, finished. */
    fire: async () => {
      await timer.tick();
      await timer.settled();
    },
  };
}
