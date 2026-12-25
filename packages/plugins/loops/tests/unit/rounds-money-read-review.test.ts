import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { decideMoney, MONEY_UNKNOWN_GRACE_MS } from '../../daemon/lib/rounds/money.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

const priced = (usd: number, now: number) => ({
  status: 'read' as const,
  readAtMs: now,
  turns: 1,
  calls: 1,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

test('R8b: twenty refused starts after a machine-day stop create no additional stop or item', async () => {
  const w = await moneyWorld();
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, {
      ...DEFAULT_MACHINE_LOOP_CEILING,
      usdPerDay: 1,
    });
  await w.add('builder', 1.1);
  await w.money.tick();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  for (let n = 13; n < 33; n += 1)
    await expect(
      w.money.start({ ...facts, task: `F${n}` }, async () => {
        throw new Error('must not write a run');
      }),
    ).rejects.toMatchObject({ code: 'money_refused' });
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect(new Set(w.told.flat().map(row => row.key)).size).toBe(1);
});

test('R8b: two runs of one machine-day stop share one durable stop listing both', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async task => ({ ...facts, task });
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, {
      ...DEFAULT_MACHINE_LOOP_CEILING,
      usdPerDay: 1,
    });
  await w.add('first', 0.6);
  await w.r.runs.start('owner', 'other-run', {
    task: 'F13',
    project: 'unfiled',
    lead: w.run.lead,
    config: w.run.config,
    at: w.r.fakes.now,
  });
  const second = await w.r.runs.get('F13');
  if (second === undefined) throw new Error('no other run');
  w.records.set('second', {
    ...w.records.get('first'),
    id: 'second' as FerretId,
    loopRun: { task: 'F13', generation: 1 },
  } as FerretSummary);
  w.spends.set('second', priced(0.6, w.r.fakes.now));
  await w.store.admit({
    id: 'second',
    task: 'F13',
    generation: 1,
    project: 'unfiled',
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  });
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.runs.map(row => row.task).sort()).toEqual(['F12', 'F13']);
  expect((await w.r.runs.get('F12'))?.state).toBe('tripped');
  expect((await w.r.runs.get('F13'))?.state).toBe('tripped');
});

test('R1: losing Usage cannot count old lifetime history as today; the unknown stop waits five observed minutes', async () => {
  const w = await moneyWorld();
  w.r.fakes.now = Date.parse('2026-12-24T12:00:00.000Z');
  await w.add('current', 0.1);
  const ended = w.r.fakes.now - 2 * 86_400_000;
  await w.store.admit({
    id: 'ancient',
    task: 'F99',
    generation: 1,
    project: 'unfiled',
    startedAt: ended - 86_400_000,
    endedAt: ended,
    live: false,
  });
  const old = await w.store.member('ancient');
  if (old === undefined) throw new Error('no ancient member');
  await w.store.ended(old, ended);
  await w.store.closeMembership(old, 300_000_000, false);
  expect((await w.money.check(w.run, false)).kind).toBe('allow');
  w.deps.usage = () => {
    throw new Error('Usage unreachable');
  };
  const first = await w.money.check(w.run, false);
  expect(first.kind).toBe('refuse');
  expect(await w.store.stops()).toEqual([]);
  await elapse(w, MONEY_UNKNOWN_GRACE_MS, () => w.money.check(w.run, false));
  const later = await w.money.check(w.run, false);
  expect(later.kind).toBe('stop');
  if (later.kind === 'allow') throw new Error('no unknown stop');
  expect(later.sentence).toContain('spend could not be read');
  expect(later.sentence).not.toContain('$300');
});

test('R2: another task’s unreadable member holds new starts here without stopping this run', () => {
  const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
  const run = { task: 'F12', generation: 1, project: 'unfiled', startedAt: 100 };
  const input = {
    run,
    runs: [run],
    sessions: [
      {
        id: 'other',
        task: 'F13',
        generation: 1,
        project: 'unfiled',
        startedAt: 100,
        endedAt: null,
        live: true,
        usdMicros: 100_000,
        unknown: 'Other transcript unreadable.',
      },
    ],
    limits,
    now: 1000,
    day: { startMs: 0, endMs: 10_000 },
    unknownForMs: MONEY_UNKNOWN_GRACE_MS,
  };
  expect(decideMoney({ ...input, start: false }).kind).toBe('allow');
  expect(decideMoney({ ...input, start: true }).kind).toBe('refuse');
});

test('R3: a closed known lower bound adds one reserve and is never unknown', async () => {
  const source = moneySource({ usage: () => undefined, rememberFinal: async () => {} });
  const [read] = await source.read([
    {
      id: 'taken-out',
      task: 'F12',
      generation: 1,
      project: 'unfiled',
      startedAt: 100,
      endedAt: 200,
      live: false,
      closed: true,
      finalPartial: true,
      finalUsdMicros: 1_000_000,
    },
  ]);
  expect(read?.usdMicros).toBe(1_000_000);
  expect(read?.unknown).toBeUndefined();
});

test('R4: a failed first stop does not prevent the other two member stops in this tick', async () => {
  const w = await moneyWorld();
  for (const id of ['first', 'second', 'third']) await w.add(id, 1.1);
  const stop = w.ferrets.stop;
  w.ferrets.stop = async (id, ...args) => {
    if (id === 'first') throw new Error('first stop failed');
    await stop(id, ...args);
  };
  await w.money.tick().catch(() => undefined);
  expect(w.stopped).toContain('second');
  expect(w.stopped).toContain('third');
});

for (const newer of [false, true])
  test(`R7: an ended ordinary run is outside during final spend freeze (newer=${newer})`, async () => {
    const w = await moneyWorld();
    await w.add('member', 0.1);
    await w.r.runner.stopRun(w.run, 'Stopped by the owner.');
    if (newer)
      await w.r.runs.start('owner', 'newer-generation', {
        task: 'F12',
        project: 'unfiled',
        lead: w.run.lead,
        config: w.run.config,
        at: w.r.fakes.now,
      });
    const answer = await w.money.admit({
      ferret: 'member',
      run: { task: 'F12', generation: 1 },
      by: 'resume',
      signal: new AbortController().signal,
    });
    expect(answer.allow).toBe(true);
  });

test('R3: an ended money-held member freezes after five observed minutes but retains its run stamp', async () => {
  const w = await moneyWorld();
  await w.add('held', 3.1);
  expect((await w.money.check(w.run, false)).kind).toBe('stop');
  w.spends.set('held', { status: 'unreadable', note: 'Its final read is unavailable.' });
  await w.money.tick();
  expect((await w.store.member('held'))?.closed).toBe(false);
  await elapse(w, MONEY_UNKNOWN_GRACE_MS, () => w.money.tick());
  await w.money.tick();
  const member = await w.store.member('held');
  expect(member?.closed).toBe(true);
  expect(member?.detached).toBe(0);
  expect(member?.finalPartial).toBe(true);
  expect(member?.finalUsdMicros).toBe(3_100_000);
  expect(w.records.get('held')?.loopRun).toEqual({ task: 'F12', generation: 1 });
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async task => ({ ...facts, task });
  expect((await w.money.check({ ...w.run, task: 'F13' }, true)).kind).toBe('allow');
});

test('R3: a closed member with no figure holds only new starts of its own task', () => {
  const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
  const run = { task: 'F12', generation: 1, project: 'unfiled', startedAt: 100 };
  const input = {
    run,
    runs: [run],
    sessions: [
      {
        id: 'no-final-figure',
        task: 'F12',
        generation: 1,
        project: 'unfiled',
        startedAt: 100,
        endedAt: 200,
        live: false,
        closed: true,
        finalPartial: true,
        unknown: 'No final reading.',
      },
    ],
    limits,
    now: 1000,
    day: { startMs: 0, endMs: 10_000 },
    unknownForMs: MONEY_UNKNOWN_GRACE_MS,
  };
  expect(decideMoney({ ...input, start: false }).kind).toBe('allow');
  expect(decideMoney({ ...input, start: true }).kind).toBe('refuse');
  expect(decideMoney({ ...input, run: { ...run, task: 'F13' }, start: true }).kind).toBe('allow');
});

test('D8: a late boot repair stamps the root and a helper from the gap and counts both from their beginnings', async () => {
  const w = await moneyWorld();
  w.deps.limits = () =>
    effectiveLimits(
      { budget: { usdPerRun: 1 }, stop: {} },
      DEFAULT_PROJECT_LOOP_SETTINGS,
      DEFAULT_MACHINE_LOOP_CEILING,
    );
  await w.add('root', 0.4);
  const root = w.records.get('root');
  if (root === undefined) throw new Error('missing root');
  const { loopRun: _run, ...unstamped } = root;
  w.records.set('root', unstamped);
  // The bounded before-listen wait has ended; a child was created before the delayed repair finished.
  w.r.fakes.now += 6000;
  w.records.set('gap-helper', {
    ...unstamped,
    id: 'gap-helper' as FerretId,
    parent: 'root',
    createdAt: new Date(w.r.fakes.now).toISOString(),
  } as FerretSummary);
  w.spends.set('gap-helper', priced(0.8, w.r.fakes.now));
  w.spends.set('root', priced(0.4, w.r.fakes.now));
  const logs: string[] = [];
  w.deps.warn = message => {
    logs.push(message);
  };
  await w.money.tick();
  expect(w.records.get('root')?.loopRun).toMatchObject({ task: 'F12', generation: 1 });
  expect(w.records.get('gap-helper')?.loopRun).toMatchObject({ task: 'F12', generation: 1 });
  expect((await w.store.member('gap-helper'))?.startUsdMicros).toBe(0);
  expect(w.stopped.sort()).toEqual(['gap-helper', 'root']);
  expect((await w.store.stops())[0]?.sentence).toContain('$1.20');
  expect(logs).toContain('a missing run stamp was restored from the run’s member rows');
});

test('R7: a money-ended run never answers outside even if its stop row is unavailable', async () => {
  const w = await moneyWorld();
  await w.r.runner.stopForMoney(w.run, 'Stopped at $3.12 of $3.00.');
  const answer = await w.money.admit({
    ferret: 'held',
    run: { task: 'F12', generation: 1 },
    by: 'resume',
    signal: new AbortController().signal,
  });
  expect(answer.allow).toBe(false);
  expect(answer).not.toHaveProperty('outside');
});

test('S3: every money stop asks for the same polite stop as the independent login budget', async () => {
  const w = await moneyWorld();
  await w.add('builder', 3.1);
  const stop = w.ferrets.stop.bind(w.ferrets);
  const modes: string[] = [];
  w.ferrets.stop = async (id, how, reason) => {
    modes.push(how);
    await stop(id, how, reason);
  };
  await w.money.tick();
  expect(modes).toEqual(['polite']);
});
