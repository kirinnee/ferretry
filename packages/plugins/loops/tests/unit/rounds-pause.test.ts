import { describe, expect, test } from 'bun:test';
import { PAUSED_END } from '../../daemon/lib/rounds/runner.ts';
import { PAUSED_END as SOURCE } from '../../daemon/lib/rounds/paused-end.ts';
import { workDispatchTaker } from '../../daemon/lib/rounds/work-dispatch-taker.ts';
import { facts, HEAD_A } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const LINT = { kind: 'read' as const, checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' as const }] };

const pause = async (r: Rig) => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  return await r.runner.pauseAfterRound(run);
};
const current = async (r: Rig) => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  return run;
};

/** Ticks one at a time until the round has closed: the run is then held for ONE tick (the round's end holds it). */
const untilRoundClosed = async (r: Rig, n: number): Promise<void> => {
  for (let index = 0; index < 8; index += 1) {
    if ((await r.round(n))?.state === 'closed') return;
    await r.ticks(1);
  }
  throw new Error(`round ${String(n)} did not close`);
};

describe('a pause for an emergency ends at the end of the round, never in the middle of it, and never stays held', () => {
  test('a pause mid-round lets the round finish: no role is stopped, no next round opens, and the run ENDS on the tick after the round', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    expect(await pause(r)).toEqual({ running: true });
    expect((await r.run())?.pause).toBe('after-round');
    expect((await r.run())?.state).toBe('active');
    // the round goes on: nobody is stopped, the reviewer still has its seat
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual([]);
    expect((await r.rounds.unendedRoles()).map(role => role.ferret)).toEqual([reviewer]);
    // the reviewer says another round is needed: THIS round closes and no next one opens
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = LINT;
    await untilRoundClosed(r, 1);
    expect(await r.round(2)).toBeUndefined();
    // for one tick the round's end holds the run; the very next tick ENDS it (nothing keeps it held)
    const held = await r.run();
    expect([held?.state, held?.pause, held?.endedAt]).toEqual(['active', 'held', null]);
    expect(r.fakes.stopped).toEqual([]);
    await r.ticks(1);
    const ended = await r.run();
    expect([ended?.state, ended?.pause, ended?.reason]).toEqual(['stopped', 'held', PAUSED_END]);
    // the run's lead (the helper that holds the task) is TOLD its rounds stopped, as a message that wakes it (r4: it was a board note only)
    expect(r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message)).toEqual([
      expect.stringContaining('or start them yourself'),
    ]);
    expect(r.fakes.notes.some(note => note.includes('or start them yourself'))).toBe(true);
    // nothing starts however long it waits, its slot is free, and the rounds ledger is kept
    r.fakes.end(reviewer);
    const before = r.fakes.started.length;
    await r.ticks(3);
    expect(r.fakes.started).toHaveLength(before);
    expect(await r.round(2)).toBeUndefined();
    expect(await r.runs.active()).toEqual([]);
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('a pause between rounds (nothing open yet) opens no round and ends the run the same way', async () => {
    const r = await rig();
    expect(await pause(r)).toEqual({ running: false });
    await r.ticks(1);
    expect(await r.round()).toBeUndefined();
    await r.ticks(2);
    expect(r.fakes.started).toEqual([]);
    expect([(await r.run())?.state, (await r.run())?.reason]).toEqual(['stopped', PAUSED_END]);
  });

  test('a pause after a missed round opens no next one either', async () => {
    const r = await rig();
    await r.ticks(2); // builder started
    await pause(r);
    r.fakes.advance(91 * 60_000);
    await r.ticks(5); // the builder ran past its time: the round is missed, and it is the last
    expect((await r.round(1))?.state).toBe('closed');
    expect(await r.round(2)).toBeUndefined();
    expect([(await r.run())?.state, (await r.run())?.reason]).toEqual(['stopped', PAUSED_END]);
  });

  test('a pause that comes after the round passed changes nothing: the run is already over', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = LINT;
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(await r.runs.pauseAfterRound({ task: 'F12', generation: 1 })).toBe(false);
    expect((await r.run())?.pause).toBe('none');
  });

  test('a pause is asked again and again without harm (each is its own write)', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await pause(r);
    expect(await pause(r)).toEqual({ running: true });
    expect((await r.run())?.pause).toBe('after-round');
  });

  test('a stop is NOT a pause: it ends the run at once with every role stopped, even one held for its last tick', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await pause(r);
    await r.runner.stopRun(await current(r), 'it failed');
    expect(r.fakes.stopped).toContain(reviewer);
    expect((await r.run())?.state).toBe('stopped');
    // only the board's pause ending wakes the lead: a stop is a note, as before
    await r.ticks(1);
    expect(r.fakes.sent.filter(each => each.ferret === 'fy-lead')).toEqual([]);
  });

  test('a run started again after it ended is not paused', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await pause(r);
    const run = await current(r);
    await r.runner.stopRun(run, 'done with it');
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: run.config,
      at: r.fakes.now,
    });
    expect([(await r.run())?.state, (await r.run())?.pause]).toEqual(['active', 'none']);
  });

  test('a run held after its round is ended when it is stepped directly: never skipped, so it cannot outlive its holder', async () => {
    const r = await rig();
    await pause(r);
    await r.ticks(1);
    const held = await current(r);
    expect([held.state, held.pause]).toEqual(['active', 'held']);
    // the lead is gone and nobody ticked: the run still ends, because a held run is read like any other
    r.fakes.leads.delete('fy-lead');
    await r.runner.step(held);
    expect((await r.run())?.state).toBe('stopped');
    expect(await r.round()).toBeUndefined();
    // a lead that is gone is not woken: its message is voided, never an error
    await r.ticks(1);
    expect(r.fakes.sent.filter(each => each.ferret === 'fy-lead')).toEqual([]);
  });
});

describe('a run the scheduler’s pause ended is started AGAIN as a fresh run (the same holder resumed)', () => {
  /** A make task paused after round 1, its run ended: what the board leaves when it stops a holder for an emergency. */
  const pausedAfterRound = async (): Promise<Rig> => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await pause(r);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = LINT;
    await untilRoundClosed(r, 1);
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
    return r;
  };

  test('the restart is a NEW generation under the same lead, folder and runtimes, and it continues the kept ledger', async () => {
    const r = await pausedAfterRound();
    const old = await current(r);
    expect(await r.service().restart(old)).toEqual({ ok: true });
    const fresh = await current(r);
    expect([fresh.state, fresh.pause, fresh.generation, fresh.lead]).toEqual([
      'active',
      'none',
      old.generation + 1,
      old.lead,
    ]);
    expect(fresh.config).toEqual(old.config);
    // round 1 is kept (closed, with its words); the next round continues the numbering instead of starting over
    expect((await r.round(1))?.state).toBe('closed');
    await r.ticks(2);
    expect((await r.round(2))?.state).toBe('building');
    // a fresh run reviews nothing yet, so its first worker is a builder; it is round 2, not round 1 again
    expect(r.fakes.ferretOf(2, 'builder')).toBeDefined();
  });

  /** The board's orders through the real taker, run store and service. */
  const real = (r: Rig) => {
    const taker = workDispatchTaker({
      get: async () => await r.run(),
      stopRun: async (run, reason) => await r.runner.stopRun(run, reason),
      pauseAfterRound: async run => await r.runner.pauseAfterRound(run),
      restartRun: async run => await r.service().restart(run),
    });
    const order = (action: 'pause' | 'stop' | 'start', emergency = true) => ({
      action,
      task: 'F12',
      project: 'unfiled',
      as: 'helper' as const,
      kind: 'make' as const,
      key: 'work:F12:1',
      ...(emergency ? { for: 'F9' } : {}),
      why: 'for the emergency &F9',
    });
    return { taker, order };
  };

  test('the scheduler’s end is the ONE restartable cause: a pause before the FIRST round ends the run, and the plan’s start restarts it ONCE (never a stop of anyone else’s)', async () => {
    const r = await rig();
    const { taker, order } = real(r);
    expect(SOURCE).toBe(PAUSED_END);
    // a run that is going: a start is idle (nothing the scheduler ended)
    expect(await taker.dispatch(order('start'))).toMatchObject({ taken: false, idle: true });
    // the pause lands before any round opened: the answer says the slot is free, the board stops the run at once with the emergency named
    expect(await taker.dispatch(order('pause'))).toEqual({ taken: true });
    expect(await taker.dispatch(order('stop'))).toEqual({ taken: true });
    const ended = await current(r);
    expect([ended.state, ended.pause, ended.reason]).toEqual(['stopped', 'after-round', PAUSED_END]);
    expect(await taker.startFerrets?.('F12')).toBe(2 + ended.config.runtimes.reviewers.length);
    // the plan assigns the task: one restart per ended run, and the next start is idle again
    expect(await taker.dispatch(order('start'))).toEqual({ taken: true });
    const fresh = await current(r);
    expect([fresh.state, fresh.pause, fresh.generation]).toEqual(['active', 'none', ended.generation + 1]);
    expect(await taker.dispatch(order('start'))).toMatchObject({ taken: false, idle: true });
    // a lead's own stop of the fresh run is its own end: never started again, tick after tick
    await r.runner.stopRun(fresh, 'the lead stopped its rounds');
    for (let tick = 0; tick < 3; tick += 1)
      expect(await taker.dispatch(order('start'))).toMatchObject({ taken: false, explicit: true });
    expect((await current(r)).state).toBe('stopped');
  });

  test.each([
    ['the run’s lead', { kind: 'ferret' as const, ferret: 'fy-lead' }],
    ['the owner', { kind: 'owner' as const }],
  ])(
    'GPT r5 1, real stack: %s stops the rounds AFTER the pause was asked, and the next start is NEVER taken (no second generation)',
    async (_name, caller) => {
      const r = await rig();
      await toReviewing(r, HEAD_A);
      const { taker, order } = real(r);
      expect(await taker.dispatch(order('pause'))).toEqual({ taken: true, running: true });
      expect((await current(r)).pause).toBe('after-round');
      await r.service().stop(caller, 'F12', { reason: 'I stop these rounds' });
      const stopped = await current(r);
      expect([stopped.state, stopped.pause, stopped.generation, stopped.reason]).toEqual([
        'stopped',
        'after-round',
        1,
        'I stop these rounds',
      ]);
      for (let tick = 0; tick < 2; tick += 1)
        expect(await taker.dispatch(order('start'))).toEqual({
          taken: false,
          why: expect.stringContaining('their own stop'),
          explicit: true,
        });
      const after = await current(r);
      expect([after.state, after.generation]).toEqual(['stopped', 1]);
      expect(await r.runs.active()).toEqual([]);
    },
  );

  test('the weight of a start: the helper, the builder or fixer and every reviewer of the run it kept', async () => {
    const r = await pausedAfterRound();
    const taker = workDispatchTaker({
      get: async () => await r.run(),
      stopRun: async () => undefined,
      pauseAfterRound: async () => ({ running: false }),
      restartRun: async () => ({ ok: true }),
    });
    const run = await current(r);
    expect(await taker.startFerrets?.('F12')).toBe(2 + run.config.runtimes.reviewers.length);
  });

  test('the restart is asked of the same checks as the lead’s own start: not its holder, no lead, no work stage, a closed gate are refused in words', async () => {
    const r = await pausedAfterRound();
    const old = await current(r);
    r.fakes.task = facts({ holder: 'someone-else' });
    expect(await r.service().restart(old)).toEqual({
      ok: false,
      why: expect.stringContaining('held by someone-else'),
    });
    r.fakes.task = facts({ stage: 'built' });
    expect(await r.service().restart(old)).toEqual({ ok: false, why: expect.stringContaining('work stage') });
    r.fakes.task = facts();
    r.fakes.gateRefusal = 'halted by the owner';
    expect(await r.service().restart(old)).toEqual({ ok: false, why: expect.stringContaining('halted by the owner') });
    r.fakes.gateRefusal = undefined;
    r.fakes.leads.delete('fy-lead');
    expect(await r.service().restart(old)).toEqual({ ok: false, why: expect.stringContaining('does not exist') });
    // nothing was started by any of the refusals
    expect((await r.run())?.state).toBe('stopped');
  });

  test('a failure that is no refusal is not turned into one', async () => {
    const r = await pausedAfterRound();
    const old = await current(r);
    r.fakes.ferrets.leadExists = async () => {
      throw new Error('boom');
    };
    await expect(r.service().restart(old)).rejects.toThrow('boom');
  });

  test('a restart asked twice for the same ended run is one run (the request names the run it restarts)', async () => {
    const r = await pausedAfterRound();
    const old = await current(r);
    await r.service().restart(old);
    await r.service().restart(old);
    expect((await r.run())?.generation).toBe(old.generation + 1);
  });
});
