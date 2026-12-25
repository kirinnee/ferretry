/**
 * A role that can never start is not asked for again for ever (paulene: 1,439 tries in 6 hours, one message to the lead). A refusal no wait
 * clears is missed after two minutes of observed time, a request id that a failed launch used up after three answers. Any OTHER refusal
 * (a login's limit, a busy computer) waits without end and the role starts when it is lifted. Time here is the fake clock, advanced a
 * look (15 s) at a time.
 */
import { describe, expect, test } from 'bun:test';
import { rig } from '../support/rounds-rig.ts';

const LOOK = 15_000;
const looks = async (r: Awaited<ReturnType<typeof rig>>, ms: number, step = LOOK) => {
  for (let spent = 0; spent < ms; spent += step) {
    r.fakes.advance(step);
    await r.ticks(1);
  }
};
const toLead = (r: Awaited<ReturnType<typeof rig>>): string[] =>
  r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);

/** Round 1 of the run: once it is missed the next tick opens round 2, so the latest round says nothing. */
const firstMissed = async (r: Awaited<ReturnType<typeof rig>>): Promise<boolean | undefined> =>
  (await r.rounds.roundsOf('F12', 1)).find(round => round.n === 1)?.missed;

describe('a refused start does not go on for ever', () => {
  test('a sure refusal (no such harness): told once, still waiting at one minute, missed after two', async () => {
    const r = await rig(undefined, f => {
      f.startRefusal = { certain: true, sentence: 'the harness is not installed' };
    });
    await r.ticks(2);
    await looks(r, 60_000);
    expect(await firstMissed(r)).toBe(false);
    expect(toLead(r).filter(line => line.includes('could not start'))).toHaveLength(1);
    await looks(r, 75_000);
    expect(await firstMissed(r)).toBe(true);
  });

  test('another refusal (a login’s limit): still active after 24 hours, no round missed, and the role starts when it is lifted', async () => {
    const r = await rig(undefined, f => {
      f.startRefusal = 'the login has reached its limit';
    });
    await r.ticks(2);
    await looks(r, 24 * 60 * 60_000, 10 * 60_000);
    expect(await firstMissed(r)).toBe(false);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.started).toHaveLength(0);
    r.fakes.startRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.started).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
  });

  test('a request id a failed launch used up: missed on the third answer, not waited for', async () => {
    const r = await rig(undefined, f => {
      f.startRefusal = { over: true, sentence: 'the last launch of this request failed' };
    });
    await r.ticks(2);
    await r.ticks(1);
    expect(await firstMissed(r)).toBe(false);
    await r.ticks(2);
    expect(await firstMissed(r)).toBe(true);
  });

  test('a refusal that clears starts the role, and the clock is forgotten', async () => {
    const r = await rig(undefined, f => {
      f.startRefusal = { certain: true, sentence: 'the harness is being updated' };
    });
    await r.ticks(2);
    await looks(r, 90_000);
    r.fakes.startRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.started.length).toBe(1);
    expect(await firstMissed(r)).toBe(false);
  });
});
