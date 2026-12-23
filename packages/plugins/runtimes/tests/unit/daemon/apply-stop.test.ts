/** What a stop does with the fleet's claim (`lib/service/apply-stop.ts`): who is waited for, who gives up, who may still begin. */
import { expect, test } from 'bun:test';
import { ApplyStop, type WatchedClaim } from '../../../daemon/lib/service/apply-stop.ts';

/** A claim that is free, or held by somebody else until the test frees it: then a taker looks again after each wait. */
function claims(applies: ApplyStop, free = true) {
  const state = { free, taken: 0, given: [] as string[], timers: new Set<() => void>() };
  const lock: WatchedClaim = {
    path: '/fleet/.lock',
    acquire: async () => {
      while (!state.free) {
        await applies.sleep(25, (_ms, then) => {
          state.timers.add(then);
          return () => void state.timers.delete(then);
        });
      }
      state.free = false;
      state.taken += 1;
      return `token-${state.taken}`;
    },
    release: async token => {
      state.free = true;
      state.given.push(token);
      return undefined;
    },
  };
  return { state, lock: applies.watched(lock) };
}

/** Whether it has ended by now, with nothing else moved. */
const over = async (run: Promise<unknown>): Promise<boolean> => {
  let ended = false;
  const end = () => void (ended = true);
  void run.then(end, end);
  await new Promise<void>(resolve => setImmediate(resolve));
  return ended;
};

test('nothing is being written: the stop is not held up', async () => {
  const applies = new ApplyStop();
  const { lock } = claims(applies);
  await lock.release(await lock.acquire());

  expect(await over(applies.end())).toBe(true);
});

test('the claim is held: the stop waits for its release, and a second release changes nothing', async () => {
  const applies = new ApplyStop();
  const { lock } = claims(applies);
  const token = await lock.acquire();

  const end = applies.end();
  expect(await over(end)).toBe(false);
  await lock.release(token);
  await lock.release(token);

  expect(await over(end)).toBe(true);
});

test('one that waits for the claim gives up at once, and leaves no timer behind', async () => {
  const applies = new ApplyStop();
  const { state, lock } = claims(applies, false);
  const waiting = lock.acquire();
  expect(await over(waiting)).toBe(false);

  const end = applies.end();

  await expect(waiting).rejects.toThrow('Ferretry is stopping');
  expect(await over(end)).toBe(true);
  expect(state.timers.size).toBe(0);
  expect(state.taken).toBe(0);
});

test('no other begins during the wait, nor after it', async () => {
  const applies = new ApplyStop();
  const { state, lock } = claims(applies);
  const token = await lock.acquire();
  const end = applies.end();

  await expect(lock.acquire()).rejects.toThrow('Ferretry is stopping');
  await lock.release(token);
  await end;
  await expect(lock.acquire()).rejects.toThrow('Ferretry is stopping');

  expect(state.taken).toBe(1);
});

test('a claim that was won while the stop began is given back, and the stop waits for that', async () => {
  const applies = new ApplyStop();
  const { state, lock } = claims(applies);
  const taking = lock.acquire();
  const end = applies.end();

  await expect(taking).rejects.toThrow('Ferretry is stopping');
  await end;

  expect(state.given).toEqual(['token-1']);
  expect(state.free).toBe(true);
});

test('the jobs are being stopped: a wait ends there already, and a free claim may still be taken', async () => {
  const applies = new ApplyStop();
  const jobs = new AbortController();
  applies.heed(jobs.signal);
  const { state, lock } = claims(applies, false);
  const waiting = lock.acquire();
  expect(await over(waiting)).toBe(false);

  jobs.abort();

  await expect(waiting).rejects.toThrow('Ferretry is stopping');
  await expect(lock.acquire()).rejects.toThrow('Ferretry is stopping');
  state.free = true;
  expect(await lock.acquire()).toBe('token-1');
});

test('a plugin that was paused runs its job again: a wait is a wait once more', async () => {
  const applies = new ApplyStop();
  const before = new AbortController();
  applies.heed(before.signal);
  before.abort();
  applies.heed(new AbortController().signal);
  const { state, lock } = claims(applies, false);

  const waiting = lock.acquire();
  expect(await over(waiting)).toBe(false);
  state.free = true;
  for (const then of state.timers) then();

  expect(await waiting).toBe('token-1');
});
