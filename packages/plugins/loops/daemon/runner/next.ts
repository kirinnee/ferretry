/**
 * THE RULES (PLAN §5, §14). `next(state)` is PURE: it reads one snapshot (the time included) and answers what to enqueue,
 * start, skip, retry, halt, expire, arm, note and raise. No clock, no worker, no ferret, so every rule is a unit test over a
 * literal. The effectful shell (`runner.ts`) only builds the snapshot and applies the answer, then asks again until nothing
 * new is decided.
 *
 * Order inside one call: the machine notes, then per loop (its live runs, its dead workers, its triggers), then ONE
 * admission pass over every queued run of every loop, oldest first, with the tallies kept as it starts runs, so 200 loops
 * due at once start only what the limits allow and the rest stay queued.
 */
import { admit, NO_USAGE, type Usage } from './admit.ts';
import { latestSlotAtOrBefore, nextSlot, parseCron, slotKey } from './cron.ts';
import { parseWait } from './keys.ts';
import type { Decision, LoopView, RunnerState, RunView } from './state.ts';

/** A ferret that ended within this long of its start did nothing: a dead worker, not a failed round (§14 rule 1, G). */
export const DEAD_WORKER_WITHIN_MS = 2 * 60_000;
/** How soon a start refused by the per-minute rate is looked at again. */
export const RATE_RECHECK_MS = 5_000;
/** How soon a queued run that is waiting for any other limit is looked at again. */
export const QUEUE_RECHECK_MS = 30_000;

/** The loop's run that ended `dead-worker` twice in a row is not retried a third time. */
export const MAX_DEAD_IN_A_ROW = 2;

interface Out {
  readonly now: number;
  readonly decisions: Decision[];
  wake(at: number): void;
}

const note = (out: Out, loop: LoopView, reasonKey: string, text: string): void => {
  if (loop.lastReasonKey !== reasonKey) out.decisions.push({ kind: 'note', loopId: loop.id, reasonKey, text });
};

const skipAll = (out: Out, runs: readonly RunView[], reasonClass: 'loop-off' | 'blocked', text: string): void => {
  for (const run of runs) out.decisions.push({ kind: 'skip', runId: run.runId, reasonClass, text });
};

/** A run whose deadline passed is stopped; one whose ferret ended by itself is closed at once. */
const liveRuns = (out: Out, loop: LoopView): void => {
  for (const run of loop.live) {
    if (run.state !== 'running') continue;
    if (run.ferretEnded) {
      out.decisions.push({
        kind: 'ended',
        runId: run.runId,
        deadWorker: out.now - (run.startedAt ?? out.now) < DEAD_WORKER_WITHIN_MS,
      });
    } else if (run.deadlineAt !== null && out.now >= run.deadlineAt) {
      out.decisions.push({ kind: 'expire', runId: run.runId });
    } else if (run.deadlineAt !== null) out.wake(run.deadlineAt);
  }
};

/** §14 rule 1: one retry that spends no round; two dead workers in a row halt the loop and raise one ask. */
const deadWorkers = (out: Out, loop: LoopView): void => {
  if (loop.state !== 'on') return;
  const [head] = loop.deadHeads;
  if (head === undefined) return;
  if (loop.deadStreak >= MAX_DEAD_IN_A_ROW) {
    out.decisions.push({
      kind: 'halt',
      loopId: loop.id,
      runId: head.runId,
      reasonClass: 'dead-worker',
      raiseKey: `${loop.id}:dead-worker:${head.runId}`,
      text: `${loop.id} halted: ${String(loop.deadStreak)} runs in a row ended with no worker output (latest ${head.runId}). Resume it once the runtime works.`,
    });
    return;
  }
  for (const dead of loop.deadHeads) out.decisions.push({ kind: 'retry', run: dead });
};

const queueFull = (loop: LoopView, pending: number): boolean =>
  loop.queued.length + pending >= loop.limits.queueMax.value;

const overflow = (out: Out, loop: LoopView, triggerKey: string, round: number): void => {
  const text = `${loop.id} has ${String(loop.limits.queueMax.value)} runs queued: ${triggerKey} was skipped`;
  out.decisions.push({
    kind: 'enqueue',
    loopId: loop.id,
    project: loop.project,
    triggerKey,
    round,
    skip: { reasonClass: 'queue-overflow', text },
  });
  out.decisions.push({ kind: 'raise', raiseKey: `${loop.id}:queue-overflow:${triggerKey}`, loopId: loop.id, text });
};

/** `every`: compute the slot as an instant, fire it once, arm the next. A slot missed while down fires once (the latest). */
const cron = (out: Out, loop: LoopView, every: string): void => {
  const parsed = parseCron(every);
  if (!parsed.ok) {
    note(out, loop, `cron:${every}`, `${loop.id} has a cron that does not read: ${parsed.error}`);
    return;
  }
  const spec = parsed.value;
  if (loop.nextAt === null) {
    const first = nextSlot(spec, loop.zone, out.now);
    out.decisions.push({ kind: 'arm', loopId: loop.id, nextAt: first ?? null });
    if (first !== undefined) out.wake(first);
    return;
  }
  if (out.now < loop.nextAt) {
    out.wake(loop.nextAt);
    return;
  }
  const slot = latestSlotAtOrBefore(spec, loop.zone, loop.nextAt - 1, out.now) ?? loop.nextAt;
  for (const queued of loop.queued) out.decisions.push({ kind: 'supersede', runId: queued.runId });
  out.decisions.push({
    kind: 'enqueue',
    loopId: loop.id,
    project: loop.project,
    triggerKey: slotKey(slot, loop.zone),
    round: 1,
  });
  const after = nextSlot(spec, loop.zone, Math.max(out.now, slot));
  out.decisions.push({ kind: 'arm', loopId: loop.id, nextAt: after ?? null });
  if (after !== undefined) out.wake(after);
};

/** A key whose newest run `changed` something has more to do: the next round, after the loop's wait, up to `maxRuns` per key. */
const continuing = (out: Out, loop: LoopView, wait: number): void => {
  let pending = 0;
  for (const head of loop.heads) {
    if (head.state !== 'done' || head.outcome !== 'changed' || head.endedAt === null) continue;
    const due = head.endedAt + wait;
    if (out.now < due) {
      out.wake(due);
      continue;
    }
    const round = head.round + 1;
    if (round > loop.limits.maxRuns.value) {
      out.decisions.push({
        kind: 'enqueue',
        loopId: loop.id,
        project: loop.project,
        triggerKey: head.triggerKey,
        round,
        skip: {
          reasonClass: 'stop-rule',
          text: `${head.triggerKey} has had ${String(head.round)} rounds, the most ${loop.limits.maxRuns.setBy === 'loop' ? 'this loop' : loop.limits.maxRuns.setBy} allows`,
        },
      });
    } else if (queueFull(loop, pending)) overflow(out, loop, head.triggerKey, round);
    else {
      pending += 1;
      out.decisions.push({
        kind: 'enqueue',
        loopId: loop.id,
        project: loop.project,
        triggerKey: head.triggerKey,
        round,
      });
    }
  }
};

const triggers = (out: Out, loop: LoopView): void => {
  if (loop.state !== 'on') {
    skipAll(out, loop.queued, 'loop-off', `${loop.id} is ${loop.state}`);
    return;
  }
  if (!loop.gate.open) {
    skipAll(out, loop.queued, 'blocked', loop.gate.reason);
    note(out, loop, `gate:${loop.gate.reason}`, loop.gate.reason);
    // A slot that falls while nothing may start is not made up when the gate opens.
    if ('every' in loop.file.on && loop.nextAt !== null && out.now >= loop.nextAt) {
      const parsed = parseCron(loop.file.on.every);
      const after = parsed.ok ? nextSlot(parsed.value, loop.zone, out.now) : undefined;
      out.decisions.push({ kind: 'arm', loopId: loop.id, nextAt: after ?? null });
    }
    return;
  }
  if ('every' in loop.file.on) cron(out, loop, loop.file.on.every);
  else {
    const wait = 'after' in loop.file.on ? parseWait(loop.file.on.after) : undefined;
    continuing(out, loop, wait?.ok === true ? wait.value : 0);
  }
};

const bumped = (usage: Usage): Usage => ({
  alive: usage.alive + 1,
  dayRuns: usage.dayRuns + 1,
  dayUsdKnown: usage.dayUsdKnown,
  // Spend is not known until the run ends: fail tight, count it at the run budget.
  dayUnknown: usage.dayUnknown + 1,
});

/** One pass over every queued run, oldest first, with the tallies moving as runs are started. */
const admission = (out: Out, state: RunnerState): void => {
  let machine = state.machine;
  const projects = new Map(state.projects);
  const queue = state.loops
    .filter(loop => loop.state === 'on' && loop.gate.open)
    .flatMap(loop => {
      const held = { usage: loop.usage };
      return loop.queued.map(run => ({ loop, held, run }));
    })
    .sort((a, b) => a.run.seq - b.run.seq);
  const noted = new Set<string>();
  let starts = state.startsLastMinute;
  const waiting = (loop: LoopView, key: string, text: string, again: number): void => {
    if (!noted.has(loop.id)) note(out, loop, key, text);
    noted.add(loop.id);
    out.wake(again);
  };
  for (const { loop, held, run } of queue) {
    if (out.now < state.holdUntil) {
      waiting(
        loop,
        'breaker',
        'the runner is backing off after repeated boot failures: nothing starts yet',
        state.holdUntil,
      );
      continue;
    }
    if (loop.parkedUntil !== null && out.now < loop.parkedUntil) {
      waiting(
        loop,
        `parked:${String(loop.parkedUntil)}`,
        "waiting: the runtime's login is out of quota until its window resets",
        loop.parkedUntil,
      );
      continue;
    }
    const project = projects.get(loop.project) ?? NO_USAGE;
    const verdict = admit(loop.limits, { loop: held.usage, project, machine, startsLastMinute: starts });
    if (!verdict.ok) {
      const { refusal } = verdict;
      waiting(
        loop,
        refusal.key,
        refusal.text,
        out.now + (refusal.field === 'startsPerMinute' ? RATE_RECHECK_MS : QUEUE_RECHECK_MS),
      );
      continue;
    }
    out.decisions.push({ kind: 'start', runId: run.runId });
    held.usage = bumped(held.usage);
    projects.set(loop.project, bumped(project));
    machine = bumped(machine);
    starts += 1;
  }
};

export const next = (state: RunnerState): readonly Decision[] => {
  let earliest = Number.POSITIVE_INFINITY;
  const out: Out = {
    now: state.now,
    decisions: [],
    wake: at => {
      earliest = Math.min(earliest, at);
    },
  };
  if (!state.usageUp && state.lastMachineReasonKey !== 'usage-down')
    out.decisions.push({
      kind: 'note',
      loopId: null,
      reasonKey: 'usage-down',
      text: 'Usage cannot be reached: limits are counted by runs and minutes, and a run whose spend is unknown counts as its whole budget',
    });
  if (state.usageUp && state.lastMachineReasonKey === 'usage-down')
    out.decisions.push({ kind: 'note', loopId: null, reasonKey: 'usage-up', text: 'Usage answers again' });
  for (const loop of state.loops) {
    liveRuns(out, loop);
    deadWorkers(out, loop);
    triggers(out, loop);
  }
  admission(out, state);
  if (Number.isFinite(earliest)) out.decisions.push({ kind: 'wake', at: earliest });
  return out.decisions;
};
