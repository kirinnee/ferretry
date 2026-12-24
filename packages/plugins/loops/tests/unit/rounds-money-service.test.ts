import { elapse } from '../support/money-world.ts';
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { SessionSpend, UsageApi } from '@ferretry/plugin-usage/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { MoneyStore, type MoneyStop } from '../../daemon/lib/rounds/money-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { rig } from '../support/rounds-rig.ts';

const priced = (usd: number, at: number): SessionSpend => ({
  status: 'read',
  readAtMs: at,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

async function world() {
  const r = await rig();
  const run = await r.run();
  if (run === undefined) throw new Error('no test run');
  const records = new Map<string, FerretSummary>();
  const spends = new Map<string, SessionSpend>();
  const stopped: string[] = [];
  const cleared: string[] = [];
  const told: MoneyStop[][] = [];
  const store = new MoneyStore(new LoopsStore(r.w.db), r.w.db);
  const ferrets = {
    get: async (id: string) => records.get(id),
    list: async () => [...records.values()],
    rosterComplete: async () => true,
    setLoopRun: async (id: string, membership: { task: string; generation: number } | undefined) => {
      const before = records.get(id);
      if (before === undefined) throw new Error('missing record');
      if (membership === undefined) {
        const { loopRun: _old, ...rest } = before;
        records.set(id, rest);
        cleared.push(id);
      } else records.set(id, { ...before, loopRun: membership });
    },
    stop: async (id: string) => {
      const before = records.get(id);
      if (before !== undefined)
        records.set(id, { ...before, state: 'stopped', stateAt: new Date(r.fakes.now).toISOString() as never });
      stopped.push(id);
    },
  } as unknown as FerretsApi;
  const usage = {
    budgets: async () => ({ budgets: [], limits: {}, timeZone: 'America/Los_Angeles', etag: 'invented' }),
    sessionSpend: async (ids: readonly string[]) =>
      new Map(ids.map(id => [id, spends.get(id) ?? ({ status: 'pending', note: 'Not read yet.' } as SessionSpend)])),
  } as unknown as UsageApi;
  const deps = {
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
    stopRun: async (row: typeof run, sentence: string) => await r.runner.stopForMoney(row, sentence),
    tell: async (stops: readonly MoneyStop[]) => {
      told.push([...stops]);
    },
    warn: (_what: string, _detail: Readonly<Record<string, string>>) => {},
  };
  const money = new MoneyService(deps);
  const add = async (id: string, usd: number, parent?: string) => {
    records.set(id, {
      id: id as FerretId,
      name: 'Invented',
      role: 'helper',
      harness: 'fake',
      runner: 'tmux',
      folder: '/work/example',
      state: 'working',
      createdAt: new Date(r.fakes.now).toISOString(),
      stateAt: new Date(r.fakes.now).toISOString(),
      loopRun: { task: run.task, generation: run.generation },
      ...(parent === undefined ? {} : { parent }),
    } as FerretSummary);
    spends.set(id, priced(usd, r.fakes.now));
    await store.admit({
      id,
      task: run.task,
      generation: run.generation,
      project: run.project,
      startedAt: r.fakes.now,
      endedAt: null,
      live: true,
    });
  };
  return { r, run, records, spends, stopped, cleared, told, store, ferrets, usage, deps, money, add };
}

describe('durable money decisions and all run members', () => {
  test('another home’s unknown run is outside after Loops answers; the same home’s unknown run is refused', async () => {
    const w = await world();
    const messages: string[] = [];
    const money = new MoneyService({
      ...w.deps,
      home: 'here',
      warn: what => {
        messages.push(what);
      },
    });
    for (let n = 0; n < 2; n += 1)
      expect(
        (
          await money.admit({
            ferret: 'copied',
            run: { task: 'F99', generation: 1, home: 'there' },
            by: 'resume',
            signal: new AbortController().signal,
          })
        ).allow,
      ).toBe(true);
    expect(messages).toHaveLength(1);
    expect(
      (
        await money.admit({
          ferret: 'unknown',
          run: { task: 'F99', generation: 1, home: 'here' },
          by: 'resume',
          signal: new AbortController().signal,
        })
      ).allow,
    ).toBe(false);
  });
  test('a run start stores its spec version atomically and an old generation is unknown', async () => {
    const w = await world();
    expect(await w.store.hasRunFor('F12', 1)).toBe('unknown');
    expect(await w.store.hasRunFor('F13', 1)).toBe('no');
    await w.r.runs.start('owner', 'versioned-start', {
      task: 'F13',
      project: w.run.project,
      lead: w.run.lead,
      config: w.run.config,
      at: w.r.fakes.now,
      specVersion: 3,
      specDigest: '3:invented',
    });
    expect(await w.store.hasRunFor('F13', 3)).toBe('yes');
    expect(await w.store.hasRunFor('F13', 4)).toBe('no');
  });
  test('money stops the builder and a helper of a helper, including outside the open round', async () => {
    const w = await world();
    await w.add('builder', 2.5);
    await w.add('helper', 0.4, 'builder');
    await w.add('grandchild', 0.3, 'helper');
    await w.money.tick();
    expect((await w.r.run())?.state).toBe('tripped');
    expect((await w.r.run())?.reason).toContain('budget-used');
    expect([...w.stopped].sort()).toEqual(['builder', 'grandchild', 'helper']);
    expect(w.records.get('builder')?.loopRun).toEqual({ task: 'F12', generation: 1 });
    expect(w.told.at(-1)).toHaveLength(1);
  });
  test('a crash after the money marker but before the run ends still refuses a helper after restart', async () => {
    const w = await world();
    await w.add('builder', 3.1);
    expect((await w.money.check(w.run, false)).kind).toBe('stop');
    expect((await w.r.run())?.state).toBe('active');
    const restarted = new MoneyService(w.deps);
    const answer = await restarted.admit({
      ferret: 'late-helper',
      run: { task: 'F12', generation: 1 },
      by: 'start',
      signal: new AbortController().signal,
    });
    expect(answer.allow).toBe(false);
    await restarted.tick();
    expect((await w.r.run())?.state).toBe('tripped');
    expect(w.stopped).toContain('builder');
  });
  test('two admissions cannot both reserve the last money before either record is written', async () => {
    const w = await world();
    const answers = await Promise.all(
      ['first', 'second'].map(ferret =>
        w.money.admit({
          ferret,
          run: { task: 'F12', generation: 1 },
          by: 'start',
          signal: new AbortController().signal,
        }),
      ),
    );
    expect(answers.filter(answer => answer.allow)).toHaveLength(1);
    expect(answers.filter(answer => !answer.allow)).toHaveLength(1);
  });
  test('a vanished admission without a stored intent is released after a crash', async () => {
    const w = await world();
    expect(
      (
        await w.money.admit({
          ferret: 'lost',
          run: { task: 'F12', generation: 1 },
          by: 'start',
          signal: new AbortController().signal,
        })
      ).allow,
    ).toBe(true);
    const restarted = new MoneyService(w.deps);
    expect(
      (
        await restarted.admit({
          ferret: 'replacement',
          run: { task: 'F12', generation: 1 },
          by: 'start',
          signal: new AbortController().signal,
        })
      ).allow,
    ).toBe(true);
    expect(await w.store.member('lost')).toBeUndefined();
  });
  test('More rounds cannot bypass a persisted money stop', async () => {
    const w = await world();
    await w.add('builder', 3.1);
    await w.money.tick();
    let written = false;
    const facts = await w.deps.facts('F12');
    if (facts === undefined) throw new Error('no facts');
    await expect(
      w.money.start(facts, async () => {
        written = true;
      }),
    ).rejects.toMatchObject({ code: 'money_refused' });
    expect(written).toBe(false);
  });
  test('a queued start refused at the door keeps its reservation, its row and its stamp: it is asked once before it leaves the line, never ended by a second ask', async () => {
    const w = await world();
    expect(
      (
        await w.money.admit({
          ferret: 'waiting',
          run: { task: 'F12', generation: 1 },
          by: 'start',
          signal: new AbortController().signal,
        })
      ).allow,
    ).toBe(true);
    w.records.set('waiting', {
      id: 'waiting' as FerretId,
      state: 'starting',
      loopRun: { task: 'F12', generation: 1 },
    } as FerretSummary);
    await w.add('spent', 3.1);
    const answer = await w.money.admit({
      ferret: 'waiting',
      run: { task: 'F12', generation: 1 },
      by: 'start',
      signal: new AbortController().signal,
    });
    expect(answer.allow).toBe(false);
    const member = await w.store.member('waiting');
    expect(member?.endedAt).toBeNull();
    expect(member?.finalUsdMicros).toBeUndefined();
    expect(w.records.get('waiting')?.loopRun).toBeDefined();
  });
  test('unknown time survives a restart, but the night switched off is not added', async () => {
    const w = await world();
    await w.add('builder', 0.1);
    w.spends.set('builder', { status: 'unreadable', note: 'Cannot read invented transcript.' });
    expect((await w.money.check(w.run, false)).kind).toBe('refuse');
    await elapse(w, 120_000, () => w.money.check(w.run, false));
    expect((await w.money.check(w.run, false)).kind).toBe('refuse');
    // The night switched off adds one look, never eight hours.
    w.r.fakes.advance(12 * 60 * 60_000);
    const restarted = new MoneyService(w.deps);
    expect((await restarted.check(w.run, false)).kind).toBe('refuse');
    await elapse(w, 180_000, () => restarted.check(w.run, false));
    expect((await restarted.check(w.run, false)).kind).toBe('stop');
  });
});

describe('ending a membership without stopping for bookkeeping', () => {
  test('the owner detaches immediately from the last known snapshot; a restart retries clearing the stamp', async () => {
    const w = await world();
    await w.add('builder', 1.2);
    const facts = await w.deps.facts('F12');
    if (facts === undefined) throw new Error('no facts');
    w.deps.facts = async () => ({ ...facts, specVersion: 1 });
    await w.money.check(w.run, false);
    const saved = w.ferrets.setLoopRun;
    w.ferrets.setLoopRun = async () => {
      throw new Error('crash before core clear');
    };
    await expect(w.money.detach('F12', { generation: 1, version: 1, amountUsd: 3 }, 'builder')).rejects.toThrow(
      'crash',
    );
    expect((await w.store.member('builder', w.run))?.finalUsdMicros).toBe(1_200_000);
    expect((await w.store.member('builder', w.run))?.closed).toBe(true);
    w.ferrets.setLoopRun = saved;
    await new MoneyService(w.deps).tick();
    expect(w.records.get('builder')?.loopRun).toBeUndefined();
    expect(w.stopped).toEqual([]);
  });
  test('the first whole post-end read freezes the member, then hand use cannot grow its old sum', async () => {
    const w = await world();
    await w.add('builder', 1.2);
    await w.money.check(w.run, false);
    await w.r.runner.stopRun(w.run, 'The person stopped this run.');
    w.spends.set('builder', priced(1.3, w.r.fakes.now + 1));
    await w.money.tick();
    expect(w.stopped).toEqual([]);
    expect(w.cleared).toContain('builder');
    expect((await w.store.member('builder', w.run))?.finalUsdMicros).toBe(1_300_000);
    w.spends.set('builder', priced(40, w.r.fakes.now + 2));
    await w.money.tick();
    expect((await w.store.member('builder', w.run))?.finalUsdMicros).toBe(1_300_000);
  });
  test('five minutes without a whole read clears membership with a labelled lower bound, without a stop', async () => {
    const w = await world();
    await w.add('builder', 1.2);
    await w.money.check(w.run, false);
    await w.r.runner.stopRun(w.run, 'The person stopped this run.');
    w.spends.set('builder', { status: 'pending', note: 'Still reading.' });
    await w.money.tick();
    expect(w.cleared).toEqual([]);
    await elapse(w, 5 * 60_000, () => w.money.tick());
    await w.money.tick();
    expect(w.cleared).toContain('builder');
    expect(w.stopped).toEqual([]);
    expect((await w.store.member('builder', w.run))?.finalPartial).toBe(true);
  });
  test('one ferret can belong to B later, while its frozen A spend remains in the day', async () => {
    const w = await world();
    await w.add('builder', 1.2);
    await w.money.check(w.run, false);
    await w.r.runner.stopRun(w.run, 'The person stopped A.');
    w.spends.set('builder', priced(1.3, w.r.fakes.now + 1));
    await w.money.tick();
    await w.r.runs.start('owner', 'run-b', {
      task: 'F13',
      project: w.run.project,
      lead: w.run.lead,
      config: w.run.config,
      at: w.r.fakes.now,
      specVersion: 1,
    });
    const facts = await w.deps.facts('F12');
    if (facts === undefined) throw new Error('no facts');
    w.deps.facts = async task => ({ ...facts, task, specVersion: 1 });
    expect(
      (
        await w.money.admit({
          ferret: 'builder',
          run: { task: 'F13', generation: 1 },
          by: 'start',
          signal: new AbortController().signal,
        })
      ).allow,
    ).toBe(true);
    w.spends.set('builder', priced(1.8, w.r.fakes.now + 2));
    const a = await w.store.member('builder', { task: 'F12', generation: 1 });
    const b = await w.store.member('builder', { task: 'F13', generation: 1 });
    expect(a?.finalUsdMicros).toBe(1_300_000);
    expect(b?.startUsdMicros).toBe(1_300_000);
    expect((await w.store.members()).filter(member => member.id === 'builder')).toHaveLength(2);
    w.deps.limits = () =>
      effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, {
        ...DEFAULT_MACHINE_LOOP_CEILING,
        usdPerDay: 1.9,
      });
    const runB = await w.r.runs.get('F13');
    if (runB === undefined) throw new Error('no B');
    expect((await w.money.check(runB, false)).kind).toBe('allow'); // $1.30 for A plus $0.50 for B, never $1.30 + $1.80.
    expect((await w.store.member('builder', w.run))?.finalUsdMicros).toBe(1_300_000);
  });
});

test('the first update stamps old roots and descendants, retries a damaged record, and is idempotent', async () => {
  const w = await world();
  await w.add('root', 0.1);
  const old = w.records.get('root');
  if (old === undefined) throw new Error('no root');
  const { loopRun: _stamp, ...plain } = old;
  w.records.set('root', plain);
  w.records.set('child', { ...plain, id: 'child' as FerretId, parent: 'root' as FerretId });
  w.records.set('grandchild', { ...plain, id: 'grandchild' as FerretId, parent: 'child' as FerretId });
  for (const id of ['missing', 'damaged'])
    await w.store.admit({
      id,
      task: w.run.task,
      generation: w.run.generation,
      project: w.run.project,
      startedAt: w.r.fakes.now,
      endedAt: null,
      live: true,
    });
  const get = w.ferrets.get;
  w.ferrets.get = async id => {
    if (id === 'damaged') throw new Error('damaged');
    return await get(id);
  };
  const warnings: string[] = [];
  w.deps.warn = (_what, detail) => {
    warnings.push(detail.ferret ?? '');
  };
  await w.money.tick();
  for (const id of ['root', 'child', 'grandchild'])
    expect(w.records.get(id)?.loopRun).toEqual({ task: 'F12', generation: 1 });
  expect(warnings).toContain('missing');
  expect(warnings).toContain('damaged');
  const records = JSON.stringify([...w.records]);
  await new MoneyService(w.deps).tick();
  expect(JSON.stringify([...w.records])).toBe(records);
});

test('Loops repairs a missing or ended stamp while its member row is active and not detached', async () => {
  const w = await world();
  await w.add('root', 0.1);
  for (const tamper of ['missing', 'ended']) {
    const record = w.records.get('root');
    if (record === undefined) throw new Error('no root');
    const { loopRun: _run, ...outside } = record;
    w.records.set('root', outside); // Both disk readings project to no current membership.
    await w.money.tick();
    expect(w.records.get('root')?.loopRun, tamper).toEqual({ task: 'F12', generation: 1 });
  }
});

for (const scope of ['project-day', 'machine-day'] as const)
  test(`R8: raising and allowing a ${scope} limit still stops the next generation that same day, after a crash`, async () => {
    const w = await world();
    const initial = await w.deps.facts('F12');
    if (initial === undefined) throw new Error('no task');
    w.deps.facts = async task => ({ ...initial, task, specVersion: 1 });
    let ceiling = 1;
    w.deps.limits = () =>
      effectiveLimits(
        { budget: {}, stop: {} },
        { ...DEFAULT_PROJECT_LOOP_SETTINGS, ...(scope === 'project-day' ? { usdPerDay: ceiling } : {}) },
        { ...DEFAULT_MACHINE_LOOP_CEILING, ...(scope === 'machine-day' ? { usdPerDay: ceiling } : {}) },
      );
    await w.add('first-builder', 1.1);
    await w.money.tick();
    const first = (await w.store.stops())[0];
    expect(first?.scope).toBe(scope);
    ceiling = 2;
    const consent = await w.money.snapshot('F12');
    await w.money.allow('F12', consent);
    expect(await w.store.stops()).toEqual([]);
    await w.r.runs.start('owner', 'second-money-generation', {
      task: 'F12',
      project: w.run.project,
      lead: w.run.lead,
      config: w.run.config,
      at: w.r.fakes.now,
      specVersion: 1,
      specDigest: initial.specDigest,
    });
    const second = await w.r.runs.get('F12');
    if (second === undefined) throw new Error('no second run');
    const old = w.records.get('first-builder');
    if (old === undefined) throw new Error('no first record');
    w.records.set('second-builder', {
      ...old,
      id: 'second-builder' as FerretId,
      state: 'working',
      loopRun: { task: 'F12', generation: second.generation },
    });
    w.spends.set('second-builder', priced(1.1, w.r.fakes.now));
    await w.store.admit({
      id: 'second-builder',
      task: second.task,
      generation: second.generation,
      project: second.project,
      startedAt: w.r.fakes.now,
      endedAt: null,
      live: true,
    });
    // Die after the durable stop decision, before any lifecycle stop. A new process must finish it.
    expect((await w.money.check(second, false)).kind).toBe('stop');
    await new MoneyService(w.deps).tick();
    expect((await w.r.run())?.state).toBe('tripped');
    expect(w.stopped).toContain('second-builder');
    const next = (await w.store.stops())[0];
    expect(next?.scope).toBe(scope);
    expect(next?.key).not.toBe(first?.key);
    expect(new Set(w.told.flat().map(stop => stop.key)).size).toBe(2);
  });
