/**
 * A REST OF THE CARD DATABASE ENDS ON A TEST'S STANDING CLOCK. The daemon rests half a second before it asks the card database again; on a clock the test
 * moved once and then left, that rest waited for ever and the row ran into its time limit. The world of these tests now ends such a rest by itself; a
 * pause taken on purpose (longer) is still the test's to move.
 */
import { describe, expect, test } from 'bun:test';
import type { WorkersPort } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { DB_LIMITS } from '@ferretry/kernel/worker-db';
import { milliseconds } from '@ferretry/std';
import { boardTestDb } from '../../support/board-db-rig.ts';
import { as, boot, makeTask, restsOnRealTime, WRITE_AGAIN_MS } from './harness.ts';

/** Whether `waiting` ended within `ms` real milliseconds. */
const endsWithin = async (waiting: Promise<unknown>, ms: number): Promise<boolean> =>
  await Promise.race([waiting.then(() => true), Bun.sleep(ms).then(() => false)]);

describe('a rest on a clock nobody moves', () => {
  test('hangs on the plain test clock, which is what ran rows into their time limit', async () => {
    expect(await endsWithin(fixedClock().sleep(milliseconds(WRITE_AGAIN_MS)), 1_500)).toBe(false);
  });

  test('ends after the same time on the real clock, moves the test clock by nothing and leaves no timer', async () => {
    const plain = fixedClock();
    const world = restsOnRealTime(plain);
    const at = plain.nowMs();
    const began = performance.now();
    await world.clock.sleep(milliseconds(WRITE_AGAIN_MS));
    expect(performance.now() - began).toBeGreaterThanOrEqual(WRITE_AGAIN_MS - 50);
    expect([plain.nowMs(), plain.pending(), world.resting()]).toEqual([at, 0, 0]);
  });

  test('ends at once when the test moves the clock, or at a stop, and leaves no timer', async () => {
    const plain = fixedClock();
    const world = restsOnRealTime(plain);
    const moved = world.clock.sleep(milliseconds(WRITE_AGAIN_MS));
    expect(world.resting()).toBe(1);
    await plain.advance(WRITE_AGAIN_MS);
    expect(world.resting()).toBe(0);
    await moved;
    const stop = new AbortController();
    const stopped = world.clock.sleep(milliseconds(WRITE_AGAIN_MS), stop.signal);
    stop.abort(new Error('stopped'));
    await expect(stopped).rejects.toThrow('stopped');
    await expect(world.clock.sleep(milliseconds(WRITE_AGAIN_MS), stop.signal)).rejects.toThrow('stopped');
    expect([plain.pending(), world.resting()]).toEqual([0, 0]);
  });

  test('has no timer left when the world ends', () => {
    const world = restsOnRealTime(fixedClock());
    void world.clock.sleep(milliseconds(WRITE_AGAIN_MS));
    world.end();
    expect(world.resting()).toBe(0);
  });

  test('leaves a pause taken on purpose to the test: it ends when the clock moves, not before', async () => {
    const plain = fixedClock();
    const pause = restsOnRealTime(plain).clock.sleep(milliseconds(WRITE_AGAIN_MS + 1));
    expect(await endsWithin(pause, 800)).toBe(false);
    await plain.advance(WRITE_AGAIN_MS + 1);
    await pause;
  });

  test('a loop that rests "until 10 s are over" ends with an error instead of turning for ever; one whose clock moves goes on', async () => {
    const plain = fixedClock();
    const { clock } = restsOnRealTime(plain, 300);
    let turns = 0;
    const until = async (moves: boolean): Promise<void> => {
      const end = clock.nowMs() + 10_000;
      for (turns = 0; clock.nowMs() < end; turns += 1) {
        await clock.sleep(milliseconds(50));
        if (moves) await plain.advance(1_000);
      }
    };
    await expect(until(false)).rejects.toThrow("the test's clock stood still: move the clock");
    expect(turns).toBeGreaterThan(1);
    // The clock moves: the count of the rests in a row begins anew.
    await plain.advance(1);
    await until(true);
    expect(turns).toBe(10);
    // Two rests far apart are no loop.
    await clock.sleep(milliseconds(50));
    await Bun.sleep(WRITE_AGAIN_MS + 100);
    await clock.sleep(milliseconds(50));
  });
});

test('a read of the Board that ran out is answered although nobody moves the clock again', async () => {
  const cards = boardTestDb();
  /** How many reads the thread never hears, and how many of them were asked. */
  let lose = 0;
  let lost = 0;
  const workers: WorkersPort = {
    ...cards.workers,
    start: (url, options) => {
      const handle = cards.workers.start(url, options);
      return {
        ...handle,
        post: (message, transfer) => {
          if (lose > 0 && (message as { op?: string }).op === 'read') {
            lose -= 1;
            lost += 1;
            return;
          }
          handle.post(message, transfer);
        },
      };
    },
  };
  const clock = fixedClock();
  const { host } = await boot({ clock, cards: { ...cards, workers } });
  const { id } = await makeTask(host);
  lose = 1;
  const read = host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') });
  while (lost === 0) await Bun.sleep(5);
  await clock.advance(DB_LIMITS.deadlineMs);
  expect(await endsWithin(read, 10_000)).toBe(true);
  expect((await read).status).toBe(200);
  await host.stop();
});
