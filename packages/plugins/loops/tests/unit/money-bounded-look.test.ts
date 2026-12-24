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
  void money.admit({
    ferret: 'stuck',
    run: { task: w.run.task, generation: w.run.generation },
    by: 'start',
    signal: new AbortController().signal,
  });
  await overLimitIsStopped(w, money);
});

test('a Board read that never answers does not hold the look: money judges by what it stored', async () => {
  const { w, money } = await world({ facts: () => never() });
  await overLimitIsStopped(w, money);
});
