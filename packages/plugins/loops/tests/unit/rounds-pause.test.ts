import { describe, expect, test } from 'bun:test';
import { HEAD_A } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const LINT = { kind: 'read' as const, checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' as const }] };

const pause = async (r: Rig) => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  return await r.runner.pauseAfterRound(run);
};
const resume = async (r: Rig) => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  await r.runner.resumeRun(run);
};

describe('a pause for an emergency ends at the end of the round, never in the middle of it', () => {
  test('a pause mid-round lets the round finish: no role is stopped, no next round opens, the run is held and not ended', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    expect(await pause(r)).toEqual({ running: true });
    expect((await r.run())?.pause).toBe('after-round');
    expect((await r.run())?.state).toBe('active');
    // the round goes on: nobody is stopped, the reviewer still has its seat
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual([]);
    // the builder ended and was seen; the reviewer is still on its seat
    expect((await r.rounds.unendedRoles()).map(role => role.ferret)).toEqual([reviewer]);
    // the reviewer says another round is needed: THIS round closes and no next one opens
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = LINT;
    await r.ticks(3);
    expect((await r.round(1))?.state).toBe('closed');
    expect(await r.round(2)).toBeUndefined();
    const held = await r.run();
    expect([held?.state, held?.pause, held?.endedAt]).toEqual(['active', 'held', null]);
    expect(r.fakes.stopped).toEqual([]);
    // a held run is not driven: nothing starts however long it waits, and its slot is free
    r.fakes.end(reviewer);
    const before = r.fakes.started.length;
    await r.ticks(3);
    expect(r.fakes.started).toHaveLength(before);
    expect(await r.round(2)).toBeUndefined();
    expect(await r.runs.active()).toEqual([]);
  });

  test('a resume clears the pause and the NEXT round opens', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await pause(r);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = LINT;
    await r.ticks(3);
    expect((await r.run())?.pause).toBe('held');
    await resume(r);
    expect((await r.run())?.pause).toBe('none');
    await r.ticks(2);
    expect((await r.round(2))?.state).toBe('building');
    expect(r.fakes.ferretOf(2, 'fixer')).toBeDefined();
    expect((await r.run())?.state).toBe('active');
  });

  test('a resume before the round ended just goes on: the round finishes and the next opens as usual', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await pause(r);
    await resume(r);
    expect((await r.run())?.pause).toBe('none');
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = LINT;
    await r.ticks(3);
    expect((await r.round(2))?.state).toBe('building');
  });

  test('a pause between rounds (nothing open yet) holds the run at once, and a resume opens the round', async () => {
    const r = await rig();
    expect(await pause(r)).toEqual({ running: false });
    await r.ticks(2);
    expect(await r.round()).toBeUndefined();
    expect((await r.run())?.pause).toBe('held');
    expect(r.fakes.started).toEqual([]);
    await resume(r);
    await r.ticks(1);
    expect((await r.round(1))?.state).toBe('building');
  });

  test('a pause after a missed round opens no next one either', async () => {
    const r = await rig();
    await r.ticks(2); // builder started
    await pause(r);
    r.fakes.advance(91 * 60_000);
    await r.ticks(3); // the builder ran past its time: the round is missed, and it is the last
    expect((await r.round(1))?.state).toBe('closed');
    expect(await r.round(2)).toBeUndefined();
    expect((await r.run())?.pause).toBe('held');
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

  test('a pause and a resume are asked again and again without harm (each is its own write)', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await pause(r);
    expect(await pause(r)).toEqual({ running: true });
    await resume(r);
    await resume(r);
    await pause(r);
    expect((await r.run())?.pause).toBe('after-round');
  });

  test('a stop is NOT a pause: it ends the run at once with every role stopped, even a held one', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await pause(r);
    const run = await r.run();
    if (run === undefined) throw new Error('no run');
    await r.runner.stopRun(run, 'it failed');
    expect(r.fakes.stopped).toContain(reviewer);
    expect((await r.run())?.state).toBe('stopped');
  });

  test('a run started again after it ended is not paused', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await pause(r);
    const run = await r.run();
    if (run === undefined) throw new Error('no run');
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

  test('a held run is skipped even when asked to step directly', async () => {
    const r = await rig();
    await pause(r);
    await r.ticks(1);
    const held = await r.run();
    if (held === undefined) throw new Error('no run');
    await r.runner.step(held);
    expect(await r.round()).toBeUndefined();
  });
});
