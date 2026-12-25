/**
 * A slow start is tried again, not a missed round. A launch whose program showed no box in time uses up its request id; before, the next
 * looks heard only `over` three times and the round was missed (so ONE slow start cost a round and two stopped the loop). Now the SAME seat goes on
 * under a new request id (`:again2`, `:again3`: kept in round_starts.request_id), up to three real launches, one per look, and only on `over`: the
 * answer given when nothing of the launch lives. Time here is the fake clock, advanced a look (15 s) at a time.
 */
import { describe, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { CONFIG, failingLaunches, FAILED_LAUNCH, LAUNCH_OVER, rig, type Rig } from '../support/rounds-rig.ts';
import { HEAD_A } from '../support/rounds-facts.ts';

const LOOK = 15_000;
const look = async (r: Rig, using = r.runner) => {
  r.fakes.advance(LOOK);
  await r.ticks(1, using);
};
const looks = async (r: Rig, n: number, using = r.runner) => {
  for (let index = 0; index < n; index += 1) await look(r, using);
};
const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
/** Round 1 of the run: once it is missed the next tick opens round 2, so the latest round says nothing. */
const firstMissed = async (r: Rig): Promise<boolean | undefined> =>
  (await r.rounds.roundsOf('F12', 1)).find(round => round.n === 1)?.missed;
const seatId = async (r: Rig, slot = 'worker'): Promise<string | undefined> =>
  (await r.ledger.starts('F12', 1)).find(each => each.slot === slot)?.requestId;
const live = (r: Rig): string[] =>
  [...r.fakes.standings].filter(([id, standing]) => standing === 'live' && id !== 'fy-lead').map(([id]) => id);

describe('one slow start is tried again', () => {
  test('a slow start, then a good one: no round missed, ONE builder, the lead is told nothing, the second launch is :again2', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1); // opens the round
    await looks(r, 6);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(`${ids[0]}:again2`);
    expect(r.fakes.started).toHaveLength(1);
    expect(r.fakes.started[0]?.requestId).toBe(ids[1]);
    expect(live(r)).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
    expect(toLead(r).filter(line => line.includes('could not start'))).toHaveLength(0);
    expect(r.fakes.warnings.some(warning => warning.includes('started again after a launch that failed'))).toBe(true);
    expect(await seatId(r)).toBe(ids[1]);
  });

  test('the first answer may carry no over (the reservation could not be read): the lead hears that one, the next look goes on all the same', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1, 'plain');
    await r.ticks(1);
    await looks(r, 8);
    expect(ids).toHaveLength(2);
    expect(r.fakes.started).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
    expect(toLead(r).filter(line => line.includes('could not start'))).toHaveLength(1);
  });

  test('three slow starts: three launches (not nine), ONE missed round, and the note says tried 3 times and why', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 3);
    await r.ticks(1);
    await looks(r, 6);
    expect(await firstMissed(r)).toBe(true);
    expect(ids.slice(0, 3)).toEqual([ids[0] as string, `${ids[0]}:again2`, `${ids[0]}:again3`]);
    expect(ids.filter(id => id.startsWith(ids[0] as string))).toHaveLength(3);
    const note = [...r.fakes.notes, ...toLead(r)].find(line => line.includes('tried 3 times'));
    expect(note).toBeDefined();
    expect(note).toContain(FAILED_LAUNCH);
    expect(note).not.toContain(LAUNCH_OVER);
  });

  test('two rounds of three slow starts stop the loop, as before', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 6);
    await r.ticks(1);
    await looks(r, 30);
    expect(ids.length).toBeGreaterThanOrEqual(6);
    expect((await r.run())?.state).not.toBe('active');
    expect(r.fakes.started).toHaveLength(0);
  });

  test('ONE launch per look: a tick never launches twice, so other loops, stops and messages come in between', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 3);
    await r.ticks(1);
    let before = 0;
    for (let index = 0; index < 8; index += 1) {
      await look(r);
      expect(ids.length - before).toBeLessThanOrEqual(1);
      before = ids.length;
    }
    expect(ids.filter(id => id.startsWith(ids[0] as string))).toHaveLength(3); // round 2 is another seat
  });
});

describe('only on over, never two living builders in one folder', () => {
  test('a stop between the failure and the next launch: no launch', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r); // launch 1 fails, the new id is written
    expect(ids).toHaveLength(1);
    await r.runner.stopRun((await r.run()) as never, 'enough');
    await looks(r, 4);
    expect(ids).toHaveLength(1);
    expect(r.fakes.started).toHaveLength(0);
  });

  test('a run started meanwhile: the old run writes no new id and launches nothing', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r); // launch 1 fails, :again2 is written for the OLD run
    const old = (await r.ledger.starts('F12', 1)).find(each => each.slot === 'worker');
    expect(old?.requestId).toBe(`${ids[0]}:again2`);
    await r.runner.stopRun((await r.run()) as never, 'enough');
    const next = await r.service().start({ kind: 'owner' }, 'y', 'F12', {
      folder: CONFIG.folder,
      runtimes: CONFIG.runtimes,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      lead: 'fy-lead',
    } as never);
    expect(next.state).toBe('active');
    // the seat of the OLD run cannot be moved again by anybody, and nothing launches its :again2
    expect(
      await r.ledger.startAgain({ ...(old as never), requestId: old?.requestId as string }, `${ids[0]}:again3`),
    ).toBe(false);
    await looks(r, 6);
    expect(r.fakes.started.some(each => each.requestId === old?.requestId)).toBe(false);
  });

  test('the loop ends between the failure and the next launch (the family look of an ended loop): nothing is started, nothing is stopped, nothing complains', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r);
    await r.runner.stopRun((await r.run()) as never, 'enough');
    for (const fire of [...r.fakes.timers]) fire();
    await looks(r, 8);
    expect(ids).toHaveLength(1);
    expect(r.fakes.started).toHaveLength(0);
    expect(r.fakes.stopped).toHaveLength(0);
    expect(
      r.fakes.warnings.filter(warning => !warning.includes('could not start') && !warning.includes('started again')),
    ).toEqual([]);
  });

  test('a login limit between the failure and the next launch waits, counts nothing, and the launch comes when it is lifted', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r);
    r.fakes.startRefusal = 'the login has reached its limit';
    await looks(r, 40);
    expect(ids).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
    expect((await r.run())?.state).toBe('active');
    r.fakes.startRefusal = undefined;
    await looks(r, 2);
    expect(ids).toHaveLength(2);
    expect(r.fakes.started).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
  });

  test('a busy computer between the failure and the next launch waits, and counts nothing', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r);
    r.fakes.startRefusal = 'The machine is overloaded; try again in a moment.';
    await looks(r, 40);
    expect(ids).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
    r.fakes.startRefusal = undefined;
    await looks(r, 2);
    expect(r.fakes.started).toHaveLength(1);
  });

  test('a launch whose terminal could not be checked (no over) is never started under a new id', async () => {
    const r = await rig();
    const asked = new Set<string>();
    r.fakes.ferrets.start = async request => {
      asked.add(request.requestId);
      return err(
        'this request id started a ferret whose terminal could not be checked, so nothing was started: try again in a moment',
      );
    };
    await r.ticks(1);
    await looks(r, 40);
    expect([...asked]).toHaveLength(1);
    expect(r.fakes.started).toHaveLength(0);
    expect(await firstMissed(r)).toBe(false);
  });

  test('the seat is written ONCE, from the id it was read with: a seat that was launched, moved or stopped is not written again', async () => {
    const r = await rig();
    await r.ticks(2); // the round is open and the builder is launched
    const seat = (await r.ledger.starts('F12', 1)).find(each => each.slot === 'worker');
    expect(seat?.ferret).not.toBeNull();
    expect(await r.ledger.startAgain(seat as never, `${seat?.requestId}:again2`)).toBe(false);
    const other = await rig();
    const ids = failingLaunches(other, 1);
    await other.ticks(1);
    await look(other);
    const waiting = (await other.ledger.starts('F12', 1)).find(each => each.slot === 'worker');
    expect(waiting?.requestId).toBe(`${ids[0]}:again2`);
    expect(await other.ledger.startAgain({ ...(waiting as never) }, `${ids[0]}:again3`)).toBe(true);
    // the id it was read with is no longer the seat's
    expect(await other.ledger.startAgain({ ...(waiting as never) }, `${ids[0]}:again4`)).toBe(false);
    await other.runner.stopRun((await other.run()) as never, 'enough');
    const stopped = (await other.ledger.starts('F12', 1)).find(each => each.slot === 'worker');
    expect(await other.ledger.startAgain(stopped as never, `${ids[0]}:again5`)).toBe(false);
  });
});

describe('a restart in between', () => {
  test('after the failure, after the id write and during the second launch: never two living builders, three launches in all', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 2);
    await r.ticks(1);
    await look(r); // launch 1 fails, :again2 written
    const second = r.build();
    expect(await seatId(r)).toBe(`${ids[0]}:again2`);
    await look(r, second); // a new process: launch 2 under the SAVED id fails, :again3 written
    expect(ids).toEqual([ids[0] as string, `${ids[0]}:again2`]);
    expect(await seatId(r)).toBe(`${ids[0]}:again3`);
    expect(live(r)).toHaveLength(0);
    const third = r.build();
    await look(r, third);
    await look(r, third);
    expect(ids).toHaveLength(3);
    expect(live(r)).toHaveLength(1);
    expect(r.fakes.started).toHaveLength(1);
    expect(await firstMissed(r)).toBe(false);
  });

  test('a process that died between the id write and the launch goes on with the new id and starts ONCE', async () => {
    const r = await rig();
    const ids = failingLaunches(r, 1);
    await r.ticks(1);
    await look(r);
    for (let index = 0; index < 3; index += 1) await look(r, r.build());
    expect(ids).toHaveLength(2);
    expect(r.fakes.started).toHaveLength(1);
    expect(live(r)).toHaveLength(1);
  });
});

describe('every role alike', () => {
  test('a reviewer that started slowly is tried again too', async () => {
    const r = await rig();
    await r.ticks(1);
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(1); // the checkpoint
    const ids = failingLaunches(r, 1);
    await looks(r, 6);
    expect(ids.every(id => id.includes('reviewer-0'))).toBe(true);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(`${ids[0]}:again2`);
    expect(r.fakes.started.filter(each => each.requestId.includes('reviewer-0'))).toHaveLength(1);
    expect(toLead(r).filter(line => line.includes('could not start'))).toHaveLength(0);
  });
});
