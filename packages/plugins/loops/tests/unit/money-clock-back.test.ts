import { expect, test } from 'bun:test';
import { effectiveLimits, DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../contract/index.ts';
import { decideMoney } from '../../daemon/lib/rounds/money.ts';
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
      // The time a real timer takes passes on the test clock when it fires.
      const timer = setTimeout(() => {
        w.r.fakes.advance(ms);
        fire();
      }, 0);
      return () => clearTimeout(timer);
    },
  });
  void money.tick().catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 50));
  w.r.fakes.advance(-3_600_000);
  const answered = await Promise.race([
    money.tick().then(() => 'answered'),
    (async () => {
      for (let i = 0; i < 100; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
      return 'held';
    })(),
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

test('R1-1 tight: just under a limit with a living member and the clock set back an hour: the jump alone stops nothing; the wait starts again', async () => {
  const w = await moneyWorld();
  await w.add('builder', 2.8);
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  w.r.fakes.advance(-3_600_000);
  w.spends.set('builder', { ...(w.spends.get('builder') as object), readAtMs: w.r.fakes.now } as never);
  const after = await w.money.check(w.run, true);
  expect(after.kind).toBe('refuse');
  expect(await w.store.stops()).toHaveLength(0);
});

/** Only the DAY can see it: the member is of the task's EARLIER run, $5.10 of the $5.00 the task may use a day; this run used nothing. */
const decideDay = (startedAt: number) => {
  const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
  const run = { task: 'F12', generation: 2, project: 'invented-project', startedAt: 100 };
  const earlier = { ...run, generation: 1, startedAt };
  return decideMoney({
    run,
    runs: [earlier, run],
    sessions: [{ id: 'invented-builder', ...earlier, endedAt: null, live: true, closed: false, usdMicros: 5_100_000 }],
    limits,
    now: 1000,
    day: { startMs: 0, endMs: 10_000 },
    start: false,
    unknownForMs: 0,
    settleTight: true,
  });
};
test('R1-1 C control: started today, $5.10 of the $5.00 a day: stopped', () => expect(decideDay(50).kind).toBe('stop'));
test('R1-1 C: "started tomorrow" (the clock was set back since): stopped just the same', () => expect(decideDay(20_000).kind).toBe('stop'));
