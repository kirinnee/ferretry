import { expect, test } from 'bun:test';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from '../support/money-world.ts';

/** Every deadline of the money service is 5 ms here, so "never answers" is seen without waiting 15 s. */
const quick = (ms: number, fire: () => void): (() => void) => {
  void ms;
  const timer = setTimeout(fire, 5);
  return () => clearTimeout(timer);
};
const never = <T>(): Promise<T> => new Promise<T>(() => {});
const within = async <T>(work: Promise<T>): Promise<T | 'hung'> =>
  await Promise.race([work, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 1500))]);

async function world(override: Partial<ConstructorParameters<typeof MoneyService>[0]> = {}) {
  const w = await moneyWorld();
  const money = new MoneyService({ ...w.deps, after: quick, ...override } as never);
  return { w, money };
}

/** The look at a run over its limit must still stop it at the next look, however the other parts behave. */
async function overLimitIsStopped(w: Awaited<ReturnType<typeof moneyWorld>>, money: MoneyService) {
  await w.add('builder', 3.1);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).toContain('builder');
}

test('a send or an item write that never answers does not hold the look of another run', async () => {
  const { w, money } = await world({ tell: () => never() });
  expect(await within(money.tick())).not.toBe('hung');
  await overLimitIsStopped(w, money);
});

test('a stop that never answers does not hold the look', async () => {
  const { w, money } = await world({ stopRun: () => never() });
  await w.add('builder', 3.1);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(1);
  expect(await within(money.tick())).not.toBe('hung');
});

test('a start that never answers does not hold the look of another run', async () => {
  const w = await moneyWorld();
  const get = w.ferrets.get.bind(w.ferrets);
  (w.ferrets as unknown as { get: (id: string) => Promise<unknown> }).get = async id =>
    id === 'stuck' ? never() : await get(id as never);
  const money = new MoneyService({ ...w.deps, after: quick } as never);
  void money
    .admit({
      ferret: 'stuck',
      run: { task: w.run.task, generation: w.run.generation },
      by: 'start',
      signal: new AbortController().signal,
    })
    .catch(() => undefined);
  await overLimitIsStopped(w, money);
});

test('a Board read that never answers does not hold the look: money judges by what it stored', async () => {
  const { w, money } = await world({ facts: () => never() });
  await overLimitIsStopped(w, money);
});

test('s1: a Board that never answers costs ONE bound for all runs, not one per run (facts read side by side)', async () => {
  const w = await moneyWorld();
  const rows = ['F12', 'F13', 'F14'].map(task => ({ ...w.run, task }));
  const runs = new Proxy(w.deps.runs, {
    get: (target, property) =>
      property === 'active' ? async () => rows : ((target as never)[property] as () => unknown).bind(target),
  });
  let asked = 0;
  // Time is the test's own: a bound fires only when it says so.
  const timers = new Set<() => void>();
  const manual = (_ms: number, fire: () => void): (() => void) => {
    timers.add(fire);
    return () => timers.delete(fire);
  };
  const money = new MoneyService({
    ...w.deps,
    runs,
    after: manual,
    facts: () => {
      asked += 1;
      return never();
    },
  } as never);
  const look = money.tick();
  for (let turn = 0; turn < 400 && asked < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  // Side by side: every run's read is in flight BEFORE any bound has fired (one at a time it would be 1).
  expect(asked).toBe(3);
  for (let turn = 0; turn < 40 && asked < 99; turn += 1) {
    for (const fire of [...timers]) fire();
    timers.clear();
    for (let wait = 0; wait < 20; wait += 1) await Promise.resolve();
  }
  await look;
});

test('e1: a read that never answers (one member’s file, Usage’s spend) does not end the look: another run over its limit is stopped', async () => {
  const w = await moneyWorld();
  const get = w.ferrets.get.bind(w.ferrets);
  (w.ferrets as unknown as { get: (id: string) => Promise<unknown> }).get = async id =>
    id === 'builder' ? never() : await get(id as never);
  const money = new MoneyService({ ...w.deps, after: quick } as never);
  await w.add('builder', 0.2);
  await w.add('other', 3.1);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).toContain('other');
});

test('e1: Usage’s spend read never answers in look 1 and answers in look 2: the run over its limit is stopped in look 2', async () => {
  const w = await moneyWorld();
  let reads = 0;
  const usage = {
    ...w.usage,
    sessionSpend: (ids: readonly string[]) => (++reads === 1 ? never() : w.usage.sessionSpend(ids)),
  };
  const money = new MoneyService({ ...w.deps, usage: () => usage, after: quick } as never);
  await w.add('builder', 3.1);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(0);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).toContain('builder');
});

test('e2: two decisions about one run side by side make ONE stop row and stamp the run once', async () => {
  const w = await moneyWorld();
  const stop = (key: string) =>
    ({
      key,
      scope: 'run',
      subject: `${w.run.task}:${String(w.run.generation)}`,
      dayStart: 0,
      sentence: 'invented',
      at: 1,
      runs: [{ task: w.run.task, generation: w.run.generation, folder: '/work/example' }],
      resetsAtMs: 2,
      timeZone: 'America/Los_Angeles',
    }) as never;
  await w.store.rememberRun(w.run, undefined, undefined);
  await Promise.all([w.store.stop(stop('first'), [w.run]), w.store.stop(stop('second'), [w.run])]);
  const rows = await w.store.stops();
  expect(rows).toHaveLength(1);
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).toBe(rows[0]?.key);
});

test('d2: Ferrets never answers about 12 members: all twelve are asked side by side, so one bound is the whole cost of the look', async () => {
  const w = await moneyWorld();
  for (let index = 0; index < 12; index += 1) await w.add(`member-${String(index)}`, 0.01);
  let asked = 0;
  (w.ferrets as unknown as { get: (id: string) => Promise<unknown> }).get = () => {
    asked += 1;
    return never();
  };
  const timers = new Set<() => void>();
  const manual = (_ms: number, fire: () => void): (() => void) => {
    timers.add(fire);
    return () => timers.delete(fire);
  };
  const money = new MoneyService({ ...w.deps, after: manual } as never);
  const look = money.tick();
  for (let turn = 0; turn < 600 && asked < 12; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  // One at a time, only the first would have been asked before its bound fired.
  expect(asked).toBeGreaterThanOrEqual(12);
  for (let turn = 0; turn < 60; turn += 1) {
    for (const fire of [...timers]) fire();
    timers.clear();
    for (let wait = 0; wait < 20; wait += 1) await Promise.resolve();
  }
  expect(await within(look)).not.toBe('hung');
  // The look reads the members once to decide and once more inside the lane: every read is twelve at once, never one after another.
  expect(asked % 12).toBe(0);
  expect(asked).toBeLessThanOrEqual(24);
});

test('g6: a step that hangs is not started again while it still runs; when it has ended, the next one runs', async () => {
  const { oneAtATime } = await import('../../daemon/lib/bounded.ts');
  let clock = 0;
  const warned: string[] = [];
  const once = oneAtATime({ nowMs: () => clock, warn: what => warned.push(what) });
  let started = 0;
  let release = () => {};
  const hang = once(async () => {
    started += 1;
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  expect(await once(async () => (started += 1))).toBeUndefined();
  expect(started).toBe(1);
  expect(warned).toHaveLength(1);
  release();
  await hang;
  await once(async () => (started += 1));
  expect(started).toBe(2);
});

test('k2: a step that NEVER answers shuts the door for five minutes at most, and says so each minute; then a new one runs', async () => {
  const { oneAtATime } = await import('../../daemon/lib/bounded.ts');
  let clock = 0;
  const warned: string[] = [];
  const once = oneAtATime({ nowMs: () => clock, warn: what => warned.push(what) });
  let started = 0;
  void once(async () => {
    started += 1;
    await new Promise<void>(() => {});
  });
  for (let minute = 1; minute <= 4; minute += 1) {
    clock = minute * 60_000;
    expect(await once(async () => (started += 1))).toBeUndefined();
  }
  expect(started).toBe(1);
  expect(warned.length).toBeGreaterThanOrEqual(4);
  clock = 5 * 60_000;
  await once(async () => (started += 1));
  expect(started).toBe(2);
});
