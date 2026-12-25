import { expect, test } from 'bun:test';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from '../support/money-world.ts';

/** Every deadline is 5 ms here, so "never answers" is seen without waiting 5 s. */
const quick = (ms: number, fire: () => void): (() => void) => {
  void ms;
  const timer = setTimeout(fire, 5);
  return () => clearTimeout(timer);
};
const never = <T>(): Promise<T> => new Promise<T>(() => {});
const within = async <T>(work: Promise<T>): Promise<T | 'hung'> =>
  await Promise.race([work, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 1500))]);

/** The one agent file of a member that hangs must not end the look for every run on the computer. */
test('an agent file read that never answers does not hold the look: a run over its limit is still stopped, its own member is unknown', async () => {
  const w = await moneyWorld();
  (w.ferrets as unknown as { reading: (id: string) => Promise<unknown> }).reading = async () => ({
    innerAgents: () => never(),
  });
  const money = new MoneyService({ ...w.deps, after: quick } as never);
  await w.add('builder', 3.1);
  expect(await within(money.tick())).not.toBe('hung');
  expect(await w.store.stops()).toHaveLength(1);
  expect(w.stopped).toContain('builder');
});

test('the reading of a ferret that never answers is unknown for that member only, and its run stops after the grace', async () => {
  const w = await moneyWorld();
  (w.ferrets as unknown as { reading: (id: string) => Promise<unknown> }).reading = () => never();
  const money = new MoneyService({ ...w.deps, after: quick } as never);
  await w.add('builder', 0.6);
  for (let passed = 0; passed < 6 * 60_000; passed += 15_000) {
    w.r.fakes.advance(15_000);
    expect(await within(money.tick())).not.toBe('hung');
  }
  expect(await w.store.stops()).toHaveLength(1);
});
