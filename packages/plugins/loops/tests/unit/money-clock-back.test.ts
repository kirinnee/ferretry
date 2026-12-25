import { expect, test } from 'bun:test';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { moneyWorld } from '../support/money-world.ts';

/** A computer clock set BACK: a time that lies in the future is OLD (a figure read "in the future" is stale, never final). */
test('R1-1 (a): the clock is set back while a member runs: its figure counts as old, the spend is unknown', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  const read = (await w.usage.sessionSpend(['builder'])).get('builder')!;
  const future = { ...read, readAtMs: 10_000_000 } as typeof read;
  const source = moneySource({
    usage: () => ({ sessionSpend: async () => new Map([['builder', future]]) }) as never,
    rememberFinal: async () => {},
    nowMs: () => 10_000_000 - 3_600_000,
  });
  const members = [{ id: 'builder', ...w.run, endedAt: null, live: true }];
  const seen = await source.read(members as never);
  expect(seen[0]?.stale).toBe(true);
  expect(seen[0]?.unknown).toBeDefined();
});

test('R1-1 (b): the clock is set back, then the member ends: a read from BEFORE its end is never stored as its final figure', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  const read = (await w.usage.sessionSpend(['builder'])).get('builder')!;
  const future = { ...read, readAtMs: 10_000_000 } as typeof read;
  const finals: number[] = [];
  const source = moneySource({
    usage: () => ({ sessionSpend: async () => new Map([['builder', future]]) }) as never,
    rememberFinal: async (_member, usd) => void finals.push(usd),
    nowMs: () => 10_000_000 - 3_600_000 + 5_000,
  });
  const members = [{ id: 'builder', ...w.run, endedAt: 10_000_000 - 3_600_000, live: false }];
  await source.read(members as never);
  expect(finals).toEqual([]);
});

test('R1-1 (c): the clock is set back during a hanging look: tick() still answers and the look is given up', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  let calls = 0;
  w.store.heldRuns = (async () => {
    calls += 1;
    return await new Promise<never>(() => {});
  }) as typeof w.store.heldRuns;
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const money = new MoneyService({
    ...w.deps,
    after: (ms: number, fire: () => void) => {
      const timer = setTimeout(fire, Math.min(ms, 20));
      return () => clearTimeout(timer);
    },
  });
  void money.tick().catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 50));
  w.r.fakes.advance(-3_600_000);
  const answered = await Promise.race([
    money.tick().then(() => 'answered'),
    new Promise<string>(resolve => setTimeout(() => resolve('held'), 1_500)),
  ]);
  expect(answered).toBe('answered');
  w.r.fakes.advance(70_000);
  await money.tick().catch(() => undefined);
  await money.tick().catch(() => undefined);
  expect(calls).toBeGreaterThan(1);
});

test('R1-1 (d): the clock is set FORWARD an hour: the jump alone stops nothing', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  await w.money.tick();
  w.r.fakes.advance(3_600_000);
  await w.money.tick();
  expect(w.stopped).toEqual([]);
});
