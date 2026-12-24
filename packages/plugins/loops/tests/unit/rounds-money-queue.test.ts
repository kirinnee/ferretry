import { expect, test } from 'bun:test';
import type { FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { UsageApi, SessionSpend } from '@ferretry/plugin-usage/contract';
import { effectiveLimits, DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../contract/index.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { MoneyStore } from '../../daemon/lib/rounds/money-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { rig } from '../support/rounds-rig.ts';

test('a helper holding its lifecycle queue and a money stop cannot wait for each other', async () => {
  const r = await rig();
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  const store = new MoneyStore(new LoopsStore(r.w.db), r.w.db);
  await store.admit({
    id: 'root',
    task: run.task,
    generation: run.generation,
    project: run.project,
    startedAt: r.fakes.now,
    endedAt: null,
    live: true,
  });
  const reading = Promise.withResolvers<void>();
  const mayRead = Promise.withResolvers<void>();
  const lifecycleFree = Promise.withResolvers<void>();
  const stopped: string[] = [];
  const root = {
    id: 'root',
    state: 'working',
    loopRun: { task: run.task, generation: run.generation },
  } as FerretSummary;
  const ferrets = {
    get: async (id: string) => (id === 'root' ? root : undefined),
    list: async () => [root],
    stop: async (id: string) => {
      await lifecycleFree.promise;
      stopped.push(id);
    },
  } as unknown as FerretsApi;
  const price: SessionSpend = {
    status: 'read',
    readAtMs: r.fakes.now,
    turns: 1,
    calls: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    outputTokens: 1,
    cost: { usdMicros: 3_100_000, unpricedCalls: 0 },
  };
  const usage = {
    budgets: async () => ({ timeZone: 'America/Los_Angeles' }),
    sessionSpend: async () => {
      reading.resolve();
      await mayRead.promise;
      return new Map([['root', price]]);
    },
  } as unknown as UsageApi;
  const money = new MoneyService({
    store,
    runs: r.runs,
    ferrets,
    usage: () => usage,
    facts: r.fakes.board.facts,
    limits: () =>
      effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING),
    nowMs: () => r.fakes.now,
    hostTimeZone: () => 'America/Los_Angeles',
    after: (_ms: number, _fire: () => void) => () => {},
    stopRun: async (row, sentence) => await r.runner.stopForMoney(row, sentence),
    tell: async () => {},
    warn: () => {},
  });
  const stopping = money.tick();
  await reading.promise; // The tick owns the money queue; the helper now owns a lifecycle queue and waits for it.
  const helper = money
    .admit({ ferret: 'helper', run: root.loopRun!, by: 'start', signal: new AbortController().signal })
    .finally(() => lifecycleFree.resolve());
  mayRead.resolve();
  expect((await helper).allow).toBe(false);
  await stopping;
  expect(stopped).toEqual(['root']);
}, 1000);
