import { describe, test } from 'bun:test';
import should from 'should';
import { NO_USAGE } from '../../../daemon/runner/admit.ts';
import { DEAD_WORKER_WITHIN_MS, next, QUEUE_RECHECK_MS, RATE_RECHECK_MS } from '../../../daemon/runner/next.ts';
import type { Decision, LoopView } from '../../../daemon/runner/state.ts';
import { liveRun, loopView, MINUTE, NOW, runnerState, runView } from '../../support/runner-fixtures.ts';

const kinds = (decisions: readonly Decision[], kind: Decision['kind']) => decisions.filter(each => each.kind === kind);
const run = (loop: LoopView, overrides: Parameters<typeof runView>[0] = {}) =>
  runView({ loopId: loop.id, project: loop.project, ...overrides });
const noText = (decisions: readonly Decision[]) =>
  decisions.map(each =>
    each.kind === 'note' || each.kind === 'halt' || each.kind === 'skip' || each.kind === 'raise'
      ? { ...each, text: '<text>' }
      : each.kind === 'enqueue' && each.skip !== undefined
        ? { ...each, skip: { ...each.skip, text: '<text>' } }
        : each,
  );
const queuedLoop = (
  id: string,
  seq: number,
  view: Partial<LoopView> = {},
  file: Record<string, unknown> = {},
  machine: Record<string, number> = { startsPerMinute: 100 },
) => {
  const base = loopView({ id, file, view, machine });
  return { ...base, queued: [run(base, { runId: `${id}:r1`, seq })] };
};

describe('next: the machine', () => {
  test('Usage down is said once, and so is its return', () => {
    const down = next(runnerState([], { usageUp: false }));
    should(noText(down)).eql([{ kind: 'note', loopId: null, reasonKey: 'usage-down', text: '<text>' }]);
    should(next(runnerState([], { usageUp: false, lastMachineReasonKey: 'usage-down' }))).eql([]);
    const back = next(runnerState([], { usageUp: true, lastMachineReasonKey: 'usage-down' }));
    should(back).eql([{ kind: 'note', loopId: null, reasonKey: 'usage-up', text: 'Usage answers again' }]);
    should(next(runnerState([]))).eql([]);
  });
});

describe('next: live runs', () => {
  test('a ferret that ended within two minutes of its start is a dead worker; later it is only a missing report', () => {
    const loop = loopView();
    const early = liveRun({ runId: 'L1:r1', startedAt: NOW - MINUTE, ferretEnded: true });
    const late = liveRun({ runId: 'L1:r2', startedAt: NOW - DEAD_WORKER_WITHIN_MS - 1, ferretEnded: true });
    const decisions = next(runnerState([{ ...loop, live: [early, late] }]));
    should(kinds(decisions, 'ended')).eql([
      { kind: 'ended', runId: 'L1:r1', deadWorker: true },
      { kind: 'ended', runId: 'L1:r2', deadWorker: false },
    ]);
  });

  test('a run past its deadline is expired; before it, the runner wakes at the deadline', () => {
    const loop = loopView();
    const over = liveRun({ runId: 'L1:r1', deadlineAt: NOW - 1 });
    const soon = liveRun({ runId: 'L1:r2', deadlineAt: NOW + 5 * MINUTE });
    const decisions = next(runnerState([{ ...loop, live: [over, soon] }]));
    should(kinds(decisions, 'expire')).eql([{ kind: 'expire', runId: 'L1:r1' }]);
    should(kinds(decisions, 'wake')).eql([{ kind: 'wake', at: NOW + 5 * MINUTE }]);
  });

  test('a starting run and a run with no deadline are left alone', () => {
    const loop = loopView();
    const starting = liveRun({ runId: 'L1:r1', state: 'starting', ferretEnded: true });
    const open = liveRun({ runId: 'L1:r2', deadlineAt: null });
    should(next(runnerState([{ ...loop, live: [starting, open] }]))).eql([]);
  });
});

describe('next: dead workers (§14 rule 1)', () => {
  test('the first dead worker is retried and no round is spent', () => {
    const loop = loopView();
    const dead = run(loop, { runId: 'L1:r4', state: 'failed', reasonClass: 'dead-worker', round: 2 });
    const decisions = next(runnerState([{ ...loop, deadHeads: [dead], deadStreak: 1 }]));
    should(decisions).eql([{ kind: 'retry', run: dead }]);
  });

  test('two in a row halt the loop with ONE raise key, and nothing is retried', () => {
    const loop = loopView();
    const first = run(loop, { runId: 'L1:r4.2', attempt: 2, state: 'failed', reasonClass: 'dead-worker' });
    const other = run(loop, { runId: 'L1:r5', state: 'failed', reasonClass: 'dead-worker' });
    const decisions = next(runnerState([{ ...loop, deadHeads: [first, other], deadStreak: 2 }]));
    should(kinds(decisions, 'retry')).eql([]);
    should(noText(kinds(decisions, 'halt'))).eql([
      {
        kind: 'halt',
        loopId: 'L1',
        runId: 'L1:r4.2',
        reasonClass: 'dead-worker',
        raiseKey: 'L1:dead-worker:L1:r4.2',
        text: '<text>',
      },
    ]);
  });

  test('a loop that is not on retries nothing; no dead run is nothing', () => {
    const loop = loopView();
    const dead = run(loop, { state: 'failed', reasonClass: 'dead-worker' });
    should(kinds(next(runnerState([{ ...loop, state: 'halted', deadHeads: [dead], deadStreak: 2 }])), 'halt')).eql([]);
    should(next(runnerState([loop]))).eql([]);
  });
});

describe('next: cron', () => {
  const daily = (view: Partial<LoopView> = {}) => loopView({ file: { on: { every: '0 9 * * 1-5' } }, view });

  test('a new loop is armed at its next slot, and the runner wakes then', () => {
    const decisions = next(runnerState([daily()]));
    const slot = Date.parse('2026-12-10T17:00:00Z');
    should(decisions).eql([
      { kind: 'arm', loopId: 'L1', nextAt: slot },
      { kind: 'wake', at: slot },
    ]);
  });

  test('a cron that never fires is armed to nothing', () => {
    const never = loopView({ file: { on: { every: '0 0 31 2 *' } } });
    should(next(runnerState([never]))).eql([{ kind: 'arm', loopId: 'L1', nextAt: null }]);
  });

  test('before the slot only a wake; at the slot one enqueue, the old queued run superseded, the next slot armed', () => {
    const slot = Date.parse('2026-12-09T17:00:00Z');
    should(next(runnerState([daily({ nextAt: slot + MINUTE })]))).eql([{ kind: 'wake', at: slot + MINUTE }]);
    const loop = daily({ nextAt: slot });
    const old = run(loop, { runId: 'L1:r1', triggerKey: '2026-12-08T09:00-08:00' });
    const decisions = next(runnerState([{ ...loop, queued: [old] }]));
    should(kinds(decisions, 'supersede')).eql([{ kind: 'supersede', runId: 'L1:r1' }]);
    should(kinds(decisions, 'enqueue')).eql([
      { kind: 'enqueue', loopId: 'L1', project: 'unfiled', triggerKey: '2026-12-09T09:00-08:00', round: 1 },
    ]);
    should(kinds(decisions, 'arm')).eql([{ kind: 'arm', loopId: 'L1', nextAt: Date.parse('2026-12-10T17:00:00Z') }]);
  });

  test('down across three slots: ONE enqueue, the latest missed slot', () => {
    const decisions = next(runnerState([daily({ nextAt: Date.parse('2026-12-07T17:00:00Z') })]));
    should(kinds(decisions, 'enqueue')).eql([
      { kind: 'enqueue', loopId: 'L1', project: 'unfiled', triggerKey: '2026-12-09T09:00-08:00', round: 1 },
    ]);
  });

  test('an armed slot the edited cron no longer has still fires once, at the armed instant', () => {
    const edited = loopView({ file: { on: { every: '0 3 * * *' } }, view: { nextAt: NOW } });
    should(kinds(next(runnerState([edited])), 'enqueue')).eql([
      { kind: 'enqueue', loopId: 'L1', project: 'unfiled', triggerKey: '2026-12-09T09:00-08:00', round: 1 },
    ]);
  });

  test('the last slot there will ever be arms nothing', () => {
    const once = loopView({
      file: { on: { every: '0 9 9 12 *' } },
      view: { nextAt: NOW, zone: 'America/Los_Angeles' },
    });
    const decisions = next(runnerState([{ ...once, file: { ...once.file, on: { every: '0 9 31 2 *' } } }]));
    should(kinds(decisions, 'arm')).eql([{ kind: 'arm', loopId: 'L1', nextAt: null }]);
  });

  test('a cron that does not read is said once', () => {
    const bad = loopView({ file: { on: { every: '0 9 * * *' } } });
    const broken = { ...bad, file: { ...bad.file, on: { every: '99 * * * *' } } };
    const decisions = next(runnerState([broken]));
    should(noText(decisions)).eql([{ kind: 'note', loopId: 'L1', reasonKey: 'cron:99 * * * *', text: '<text>' }]);
    should(JSON.stringify(decisions)).containEql('does not read');
    should(next(runnerState([{ ...broken, lastReasonKey: 'cron:99 * * * *' }]))).eql([]);
  });
});

describe('next: continuing a key (rounds)', () => {
  const head = (loop: LoopView, overrides: Parameters<typeof runView>[0] = {}) =>
    run(loop, { runId: 'L1:r1', state: 'done', outcome: 'changed', endedAt: NOW - MINUTE, ...overrides });

  test('a run that changed something is followed by the next round of the same key', () => {
    const loop = loopView();
    const decisions = next(runnerState([{ ...loop, heads: [head(loop, { round: 2 })] }]));
    should(decisions).eql([{ kind: 'enqueue', loopId: 'L1', project: 'unfiled', triggerKey: 'pr:2871', round: 3 }]);
  });

  test('rounds 1..5 then stop: the sixth is recorded skipped (stop-rule), once', () => {
    const loop = loopView();
    const decisions = next(runnerState([{ ...loop, heads: [head(loop, { round: 5 })] }]));
    should(JSON.stringify(decisions)).containEql('5 rounds, the most project allows');
    should(noText(decisions)).eql([
      {
        kind: 'enqueue',
        loopId: 'L1',
        project: 'unfiled',
        triggerKey: 'pr:2871',
        round: 6,
        skip: { reasonClass: 'stop-rule', text: '<text>' },
      },
    ]);
    const tighter = loopView({ file: { stop: { maxRuns: 2 } } });
    const own = next(runnerState([{ ...tighter, heads: [head(tighter, { round: 2 })] }]));
    should(JSON.stringify(own)).containEql('the most this loop allows');
  });

  test('only a finished run that changed something continues', () => {
    const loop = loopView();
    const heads = [
      head(loop, { outcome: 'nothing' }),
      head(loop, { outcome: 'blocked', runId: 'L1:r2' }),
      head(loop, { state: 'failed', runId: 'L1:r3' }),
      head(loop, { endedAt: null, runId: 'L1:r4' }),
    ];
    should(next(runnerState([{ ...loop, heads }]))).eql([]);
  });

  test("an `after` loop waits its span from the run's end, and the runner wakes then", () => {
    const loop = loopView({ file: { on: { after: '10m' } } });
    const decisions = next(runnerState([{ ...loop, heads: [head(loop, { endedAt: NOW - 4 * MINUTE })] }]));
    should(decisions).eql([{ kind: 'wake', at: NOW + 6 * MINUTE }]);
    const ready = next(runnerState([{ ...loop, heads: [head(loop, { endedAt: NOW - 10 * MINUTE })] }]));
    should(kinds(ready, 'enqueue')).eql([
      { kind: 'enqueue', loopId: 'L1', project: 'unfiled', triggerKey: 'pr:2871', round: 2 },
    ]);
  });

  test('a wait that does not read is no wait at all', () => {
    const loop = loopView({ file: { on: { after: '10m' } } });
    const broken = { ...loop, file: { ...loop.file, on: { after: 'soon' } as never } };
    should(kinds(next(runnerState([{ ...broken, heads: [head(broken)] }])), 'enqueue')).have.length(1);
  });

  test('queueMax: the overflowing round is skipped and ONE raise is written, the rest still enqueue', () => {
    const loop = loopView({ machine: { queueMax: 2 } });
    const queued = [run(loop, { runId: 'L1:r8', seq: 8, triggerKey: 'pr:1' })];
    const heads = [
      head(loop, { triggerKey: 'pr:10' }),
      head(loop, { triggerKey: 'pr:11', runId: 'L1:r2' }),
      head(loop, { triggerKey: 'pr:12', runId: 'L1:r3' }),
    ];
    const decisions = next(runnerState([{ ...loop, queued, heads }]));
    should(
      kinds(decisions, 'enqueue').map(each =>
        each.kind === 'enqueue' ? [each.triggerKey, each.skip?.reasonClass] : [],
      ),
    ).eql([
      ['pr:10', undefined],
      ['pr:11', 'queue-overflow'],
      ['pr:12', 'queue-overflow'],
    ]);
    should(kinds(decisions, 'raise')).have.length(2);
    should(kinds(decisions, 'raise')[0]).eql({
      kind: 'raise',
      raiseKey: 'L1:queue-overflow:pr:11',
      loopId: 'L1',
      text: 'L1 has 2 runs queued: pr:11 was skipped',
    });
  });
});

describe('next: loops that may not start', () => {
  test('a loop that is not on has its queued runs skipped, and nothing is enqueued', () => {
    const loop = queuedLoop('L1', 1, { state: 'paused' });
    should(next(runnerState([loop]))).eql([
      { kind: 'skip', runId: 'L1:r1', reasonClass: 'loop-off', text: 'L1 is paused' },
    ]);
  });

  test('a closed gate (halt row, no last-good file) skips queued runs, notes once, and starts nothing', () => {
    const loop = queuedLoop('L1', 1, { gate: { open: false, reason: 'all loops are halted' } });
    const decisions = next(runnerState([loop]));
    should(decisions).eql([
      { kind: 'skip', runId: 'L1:r1', reasonClass: 'blocked', text: 'all loops are halted' },
      { kind: 'note', loopId: 'L1', reasonKey: 'gate:all loops are halted', text: 'all loops are halted' },
    ]);
    const quiet = next(runnerState([{ ...loop, lastReasonKey: 'gate:all loops are halted' }]));
    should(kinds(quiet, 'note')).eql([]);
  });

  test('a slot that falls while the gate is closed is not made up: the loop is re-armed past it', () => {
    const loop = loopView({
      file: { on: { every: '0 9 * * 1-5' } },
      view: { nextAt: NOW, gate: { open: false, reason: 'halted' } },
    });
    const decisions = next(runnerState([loop]));
    should(kinds(decisions, 'enqueue')).eql([]);
    should(kinds(decisions, 'arm')).eql([{ kind: 'arm', loopId: 'L1', nextAt: Date.parse('2026-12-10T17:00:00Z') }]);
    const unreadable = { ...loop, file: { ...loop.file, on: { every: 'bad' } } };
    should(kinds(next(runnerState([unreadable])), 'arm')).eql([{ kind: 'arm', loopId: 'L1', nextAt: null }]);
    const early = { ...loop, nextAt: NOW + MINUTE };
    should(kinds(next(runnerState([early])), 'arm')).eql([]);
    const event = loopView({ view: { nextAt: NOW, gate: { open: false, reason: 'halted' } } });
    should(kinds(next(runnerState([event])), 'arm')).eql([]);
  });
});

describe('next: admission', () => {
  test('200 loops due at once: the project default of 4 start, the rest stay queued, none dropped', () => {
    const loops = Array.from({ length: 200 }, (_, index) => queuedLoop(`L${String(index + 1)}`, index + 1));
    const decisions = next(runnerState(loops));
    should(kinds(decisions, 'start')).have.length(4);
    should(kinds(decisions, 'skip')).have.length(0);
    should(kinds(decisions, 'start').map(each => (each.kind === 'start' ? each.runId : ''))).eql([
      'L1:r1',
      'L2:r1',
      'L3:r1',
      'L4:r1',
    ]);
    should(kinds(decisions, 'wake')).eql([{ kind: 'wake', at: NOW + QUEUE_RECHECK_MS }]);
    const notes = kinds(decisions, 'note');
    should(notes).have.length(196);
    should(notes[0]).containEql({ reasonKey: 'projectConcurrentRuns:project:4' });
  });

  test('oldest first across loops, whatever order the loops come in', () => {
    const late = queuedLoop('L1', 9, {}, {}, { startsPerMinute: 2 });
    const early = queuedLoop('L2', 3, {}, {}, { startsPerMinute: 2 });
    const decisions = next(runnerState([late, early], { startsLastMinute: 1 }));
    should(kinds(decisions, 'start')).eql([{ kind: 'start', runId: 'L2:r1' }]);
    should(kinds(decisions, 'wake')).eql([{ kind: 'wake', at: NOW + RATE_RECHECK_MS }]);
  });

  test("the loop's own queued runs share its tally; another project's alive runs do not block this one", () => {
    const loop = loopView();
    const two = {
      ...loop,
      queued: [run(loop, { runId: 'L1:r1', seq: 1 }), run(loop, { runId: 'L1:r2', seq: 2, triggerKey: 'pr:2' })],
    };
    should(kinds(next(runnerState([two])), 'start')).eql([{ kind: 'start', runId: 'L1:r1' }]);
    const alive = new Map([['other-project', { ...NO_USAGE, alive: 4 }]]);
    should(kinds(next(runnerState([queuedLoop('L1', 1)], { projects: alive })), 'start')).have.length(1);
  });

  test('a refusal is journalled only when its reason changes (§14 rule 6)', () => {
    const waiting = queuedLoop('L1', 1);
    const full = runnerState([waiting], { projects: new Map([['unfiled', { ...NO_USAGE, alive: 4 }]]) });
    should(kinds(next(full), 'note')).have.length(1);
    const again = runnerState([{ ...waiting, lastReasonKey: 'projectConcurrentRuns:project:4' }], {
      projects: full.projects,
    });
    should(kinds(next(again), 'note')).eql([]);
    should(kinds(next(again), 'wake')).eql([{ kind: 'wake', at: NOW + QUEUE_RECHECK_MS }]);
    const changed = runnerState([{ ...waiting, lastReasonKey: 'startsPerMinute:machine:2' }], {
      projects: full.projects,
    });
    should(kinds(next(changed), 'note')).have.length(1);
  });

  test('parked on a quota reset: queued, no round spent, woken at the reset', () => {
    const until = NOW + 90 * MINUTE;
    const loop = queuedLoop('L1', 1, { parkedUntil: until });
    const decisions = next(runnerState([loop]));
    should(kinds(decisions, 'start')).eql([]);
    should(kinds(decisions, 'skip')).eql([]);
    should(kinds(decisions, 'wake')).eql([{ kind: 'wake', at: until }]);
    should(kinds(decisions, 'note')[0]).containEql({ reasonKey: `parked:${String(until)}` });
    const over = queuedLoop('L1', 1, { parkedUntil: NOW });
    should(kinds(next(runnerState([over])), 'start')).have.length(1);
  });

  test('the crash-loop hold keeps everything queued until it ends', () => {
    const loop = queuedLoop('L1', 1);
    const decisions = next(runnerState([loop], { holdUntil: NOW + 5 * MINUTE }));
    should(kinds(decisions, 'start')).eql([]);
    should(kinds(decisions, 'wake')).eql([{ kind: 'wake', at: NOW + 5 * MINUTE }]);
    should(kinds(decisions, 'note')[0]).containEql({ reasonKey: 'breaker' });
  });

  test('Usage down: unknown spend fills the day by the run budget, so the 7th run of a $20 day waits', () => {
    const loops = Array.from({ length: 7 }, (_, index) => queuedLoop(`L${String(index + 1)}`, index + 1)).map(loop => ({
      ...loop,
      limits: { ...loop.limits, loopUsdPerDay: { value: 100, setBy: 'machine' as const } },
    }));
    const lifted = loops.map(loop => ({
      ...loop,
      limits: {
        ...loop.limits,
        projectConcurrentRuns: { value: 99, setBy: 'project' as const },
        machineConcurrentRuns: { value: 99, setBy: 'machine' as const },
        machineUsdPerDay: { value: 20, setBy: 'machine' as const },
        projectUsdPerDay: { value: 100, setBy: 'machine' as const },
        startsPerMinute: { value: 100, setBy: 'machine' as const },
      },
    }));
    const decisions = next(runnerState(lifted, { usageUp: false }));
    should(kinds(decisions, 'start')).have.length(6);
    should(
      kinds(decisions, 'note').some(each => each.kind === 'note' && each.reasonKey === 'machineUsdPerDay:machine:20'),
    ).equal(true);
  });
});
