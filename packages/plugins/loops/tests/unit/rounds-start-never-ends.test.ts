/**
 * A role that can never start is not asked for again for ever (paulene: 1,439 tries in 6 hours, one message to the lead). A refusal no wait
 * clears is missed after two minutes of observed time, any other after the 45 minutes a role may take, a request id that a failed launch
 * used up after three answers. Time here is the fake clock, advanced a look (15 s) at a time.
 */
import { describe, expect, test } from 'bun:test';
import { rig } from '../support/rounds-rig.ts';

const LOOK = 15_000;
const looks = async (r: Awaited<ReturnType<typeof rig>>, ms: number) => {
  for (let spent = 0; spent < ms; spent += LOOK) {
    r.fakes.advance(LOOK);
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

  test('another refusal (a login away): still waiting after 40 minutes, missed after 45', async () => {
    const r = await rig(undefined, f => {
      f.startRefusal = 'the login is away';
    });
    await r.ticks(2);
    await looks(r, 40 * 60_000);
    expect(await firstMissed(r)).toBe(false);
    await looks(r, 6 * 60_000);
    expect(await firstMissed(r)).toBe(true);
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
