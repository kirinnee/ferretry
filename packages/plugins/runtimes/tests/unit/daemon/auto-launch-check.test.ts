/** What an auto start waits for when its published row cannot answer (`lib/service/auto-launch-check.ts`), and for how long. */
import { expect, test } from 'bun:test';
import { RUNTIME_START_DEADLINE_MS } from '@ferretry/core-ferrets/contract';
import { AUTO_CHECK_WAIT_MS, autoLaunchCheck } from '../../../daemon/lib/service/auto-launch-check.ts';

const UNREADABLE = new Error('unreadable');
type Answer = { readonly autoRefusal?: string } | undefined | Error;

/** Each look answers the next of `answers`. The publish and the repair end when the test says so. */
function check(...answers: Answer[]) {
  const seen = { looks: 0, publishes: 0, log: [] as string[], timers: new Map<() => void, number>() };
  const publish = Promise.withResolvers<void>();
  const repair = Promise.withResolvers<void>();
  const ask = autoLaunchCheck({
    facts: async () => {
      const answer = answers[seen.looks];
      seen.looks += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    unreadable: error => error === UNREADABLE,
    publish: async () => {
      seen.publishes += 1;
      await publish.promise;
    },
    repaired: () => repair.promise,
    after: (ms, then) => {
      seen.timers.set(then, ms);
      return () => void seen.timers.delete(then);
    },
    log: sentence => void seen.log.push(sentence),
  });
  return { seen, publish, repair, asked: ask('play') };
}

const settle = async (): Promise<void> => await new Promise<void>(resolve => setImmediate(resolve));

test('the wait leaves time for the rest of the answer, which Ferrets drops as a whole', () => {
  expect(AUTO_CHECK_WAIT_MS).toBeLessThan(RUNTIME_START_DEADLINE_MS);
});

test('a row that is there answers at once, a refusal too, and nothing is said', async () => {
  const free = check({});
  const refused = check({ autoRefusal: 'not in auto' });

  expect(await free.asked).toBeUndefined();
  expect(await refused.asked).toBe('not in auto');
  expect([free.seen.log, free.seen.publishes, free.seen.timers.size]).toEqual([[], 0, 0]);
});

test('no row yet: one publish is waited for, and what the row then says counts', async () => {
  const { seen, publish, asked } = check(undefined, { autoRefusal: 'not in auto' });
  await settle();
  expect([seen.looks, seen.publishes, [...seen.timers.values()]]).toEqual([1, 1, [AUTO_CHECK_WAIT_MS]]);

  publish.resolve();

  expect(await asked).toBe('not in auto');
  expect([seen.looks, seen.publishes, seen.timers.size]).toEqual([2, 1, 0]);
});

test('no row when the time is over: refused, with no second publish', async () => {
  const { seen, asked } = check(undefined, undefined);
  await settle();

  for (const over of seen.timers.keys()) over();

  await expect(asked).rejects.toThrow('could not be checked');
  expect([seen.looks, seen.publishes]).toEqual([2, 1]);
  expect(seen.log).toEqual([
    'an auto start of runtime play could not be checked at once (it had no published row yet): it was refused',
  ]);
});

test('a list that cannot be read: its repair is waited for, never a publish', async () => {
  const { seen, repair, asked } = check(UNREADABLE, {});
  await settle();
  expect(seen.looks).toBe(1);

  repair.resolve();

  expect(await asked).toBeUndefined();
  expect(seen.publishes).toBe(0);
  expect(seen.log).toEqual([
    'an auto start of runtime play could not be checked at once (the published list could not be read): it could a moment later',
  ]);
});

test('any other failure: refused at once, and the log holds nothing of the error', async () => {
  const { seen, asked } = check(new Error('sk-secret at https://example.test'));

  await expect(asked).rejects.toThrow('the published runtime could not be checked');
  expect([seen.looks, seen.publishes, seen.timers.size]).toEqual([1, 0, 0]);
  expect(seen.log).toEqual([
    'an auto start of runtime play could not be checked at once (its published row could not be looked up): it was refused',
  ]);
});
