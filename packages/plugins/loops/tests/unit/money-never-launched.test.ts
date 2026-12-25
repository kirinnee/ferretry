import { expect, test } from 'bun:test';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { SPEC, facts } from '../support/rounds-facts.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';

type World = Awaited<ReturnType<typeof moneyWorld>>;

/** A helper that exists only as a record in the start line, or that ended there. Only Ferrets' own launch facts say so. */
async function inLine(w: World, id: string, patch: Record<string, unknown> = {}, proof: boolean | 'unknown' = true) {
  w.proof.set(id, proof);
  await w.add(id, 0);
  const record = w.records.get(id);
  if (record === undefined) throw new Error('no record');
  w.spends.delete(id);
  w.records.set(id, { ...record, state: 'starting', ...patch } as typeof record);
}

const minutes = async (w: World, count: number) => {
  for (let n = 0; n < count * 4; n += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
};

test('a helper that waits ten minutes in the start line does not stop its run, and is counted when it launches', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(w, 'helper');
  await minutes(w, 10);
  expect((await w.r.run())?.state).toBe('active');
  expect(w.stopped).toEqual([]);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  await w.add('helper', 4);
  await w.money.tick();
  expect(w.stopped).toContain('helper');
});

for (const cause of ['start_failed', 'stopped'] as const)
  test(`a ${cause} helper that never launched is $0 and its run goes on`, async () => {
    const w = await moneyWorld();
    await w.add('builder', 0);
    await inLine(w, 'helper', { state: 'stopped', cause: { kind: cause } });
    await minutes(w, 7);
    expect((await w.r.run())?.state).toBe('active');
    expect(await w.store.member('helper', w.run)).toMatchObject({ finalUsdMicros: 0 });
    expect((await w.money.check(w.run, true)).kind).toBe('allow');
  });

test('a resumed ferret waiting in the start line with $2 spent is counted at $2', async () => {
  const w = await moneyWorld();
  await w.add('builder', 1.5);
  await inLine(
    w,
    'helper',
    { launchCount: 1, launches: [{ at: new Date(w.r.fakes.now).toISOString(), fresh: true }] },
    false,
  );
  const read = w.spends.get('builder');
  if (read === undefined || !('cost' in read)) throw new Error('no read');
  w.spends.set('helper', { ...read, cost: { usdMicros: 2_000_000, unpricedCalls: 0 } });
  await w.money.tick();
  expect(w.stopped.length).toBeGreaterThan(0);
  expect((await w.r.run())?.state).toBe('tripped');
});

test('a ferret stopped after a real launch with no readable transcript is still unknown spend', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(
    w,
    'helper',
    {
      state: 'stopped',
      cause: { kind: 'stopped' },
      launchCount: 1,
      launches: [{ at: new Date(w.r.fakes.now).toISOString(), fresh: true }],
    },
    false,
  );
  await minutes(w, 6);
  expect((await w.r.run())?.state).not.toBe('active');
});

test('a first task typed, the pane died in startup and start_failed: still unknown, not $0', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(w, 'helper', { state: 'stopped', cause: { kind: 'start_failed' } }, 'unknown');
  await minutes(w, 6);
  expect((await w.r.run())?.state).not.toBe('active');
});

test('a fork waiting in the start line for ten minutes keeps its run going with one reserve', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(w, 'fork', { harnessConversation: 'conv-1', spendFrom: { conversation: 'conv-1', offset: 10 } });
  await minutes(w, 10);
  expect((await w.r.run())?.state).toBe('active');
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
});

test('a taken-out member with no figure never blocks its task again', async () => {
  const w = await moneyWorld();
  w.r.fakes.task = facts({ specVersion: 1 });
  await w.add('builder', 3.1);
  await inLine(w, 'helper', { state: 'stopped', cause: { kind: 'stopped' } }, false);
  await minutes(w, 6);
  const before = await w.money.snapshot('F12');
  expect(before.allowAvailable).toBe(false);
  await w.money.detach('F12', before, 'helper');
  expect((await w.money.snapshot('F12')).allowAvailable).toBe(true);
});

test('after a money stop a never-launched member does not block Go on, and can be taken out', async () => {
  const w = await moneyWorld();
  w.r.fakes.task = facts({ specVersion: 1 });
  await w.add('builder', 4);
  await inLine(w, 'helper', { state: 'stopped', cause: { kind: 'start_failed' } });
  await w.money.tick();
  await w.money.tick();
  const read = await w.money.snapshot('F12');
  expect(read.allowAvailable).toBe(true);
  await w.money.detach('F12', read, 'helper');
  expect((await w.store.member('helper', w.run))?.closed).toBe(true);
});

const usual = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
const settings = (runUsd: number, spec?: { readonly maxUsd: number; readonly ownerMoneyApproved: boolean }) =>
  effectiveLimits(
    { budget: {}, stop: {} },
    { ...DEFAULT_PROJECT_LOOP_SETTINGS, run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: runUsd } },
    DEFAULT_MACHINE_LOOP_CEILING,
    spec,
  );
const withSpec = (maxUsd: number) => settings(3, { maxUsd, ownerMoneyApproved: true });
const unread = async () => {
  throw new Error('Board unavailable');
};

test('one failed Board read does not turn an approved $25 into the usual $3', async () => {
  const w = await moneyWorld();
  w.deps.limits = f => (f?.specMarkdown === undefined ? usual : withSpec(25));
  await w.add('builder', 0);
  await w.money.tick();
  await w.add('builder', 10);
  const board = w.deps.facts;
  w.deps.facts = unread;
  await w.money.tick();
  expect((await w.r.run())?.state).toBe('active');
  expect(w.stopped).toEqual([]);
  w.deps.facts = board;
});

test('a new unapproved spec version takes the original end path and creates no money hold', async () => {
  const w = await moneyWorld();
  w.deps.limits = f => (f?.specMarkdown === SPEC ? withSpec(25) : usual);
  await w.r.ticks(2);
  const builder = w.r.fakes.ferretOf(1, 'builder');
  await w.add(builder, 0);
  await w.money.tick();
  await w.add(builder, 10);
  w.r.fakes.task = facts({ specMarkdown: `${SPEC}\nMore.`, specApproved: false });
  w.r.fakes.money = w.money;
  await w.r.build().tick();
  expect((await w.r.run())?.state).toBe('stopped');
  expect(await w.store.stops()).toHaveLength(0);
});

for (const [name, from, to, spent, goesOn] of [
  ['raised from $3 to $4.5', 3, 4.5, 4, true],
  ['cut from $4.5 to $3', 4.5, 3, 4, false],
] as const)
  test(`a setting ${name} with a good read survives a Board fault at $${String(spent)}`, async () => {
    const w = await moneyWorld();
    let amount = from;
    // No spec amount: the setting alone decides. A read WITHOUT the spec sees only the usual $3.
    w.deps.limits = f => (f?.specMarkdown === undefined ? usual : settings(amount));
    await w.add('builder', 0);
    await w.money.tick();
    amount = to;
    await w.money.tick();
    await w.add('builder', spent);
    w.deps.facts = unread;
    await w.money.tick();
    expect((await w.r.run())?.state).toBe(goesOn ? 'active' : 'tripped');
  });

test('a $3 spec, $25 settings, a Board fault and $4 spent still stops', async () => {
  const w = await moneyWorld();
  w.deps.limits = f => (f?.specMarkdown === undefined ? settings(25) : withSpec(3));
  await w.add('builder', 0);
  await w.money.tick();
  await w.add('builder', 4);
  w.deps.facts = unread;
  await w.money.tick();
  expect((await w.r.run())?.state).toBe('tripped');
});

test('a floor never falls on a partial read: a move to a fresh conversation keeps $4.00, a first bite after a restart too', async () => {
  const whole = {
    status: 'read',
    turns: 1,
    calls: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    outputTokens: 1,
    readAtMs: 1,
  } as const;
  const reads = new Map<string, unknown>([['m', { ...whole, cost: { usdMicros: 4_000_000, unpricedCalls: 0 } }]]);
  const usage = { sessionSpend: async () => reads } as never;
  const member = { id: 'm', task: 'F12', generation: 1, project: 'unfiled', startedAt: 0, endedAt: null, live: true };
  const source = moneySource({ usage: () => usage, rememberFinal: async () => {} });
  expect((await source.read([member]))[0]?.usdMicros).toBe(4_000_000);
  reads.set('m', {
    ...whole,
    status: 'partial',
    note: 'An earlier conversation is not counted.',
    cost: { usdMicros: 100_000, unpricedCalls: 0 },
  });
  expect((await source.read([member]))[0]?.usdMicros).toBe(4_000_000);
  // After a restart nothing is remembered but the stored floor of the membership.
  const restarted = moneySource({ usage: () => usage, rememberFinal: async () => {} });
  reads.set('m', {
    ...whole,
    status: 'partial',
    note: 'Read in part.',
    cost: { usdMicros: 1_000_000, unpricedCalls: 0 },
  });
  const stored = { ...member, endedAt: 1, live: false, finalUsdMicros: 4_000_000, finalPartial: true };
  expect((await restarted.read([stored]))[0]?.usdMicros).toBe(4_000_000);
  // Only a whole read may lower it.
  reads.set('m', { ...whole, cost: { usdMicros: 2_000_000, unpricedCalls: 0 } });
  expect((await source.read([member]))[0]?.usdMicros).toBe(2_000_000);
});

test('eight hours of a sleeping computer between two looks do not stop a run by that alone', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  w.spends.delete('builder');
  await w.money.tick();
  w.r.fakes.advance(8 * 3_600_000);
  await w.money.tick();
  expect((await w.r.run())?.state).toBe('active');
});

test('a run that ends normally with a helper still in the start line does not hold the task’s next rounds', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(w, 'helper');
  await w.r.runner.stopRun(w.run, 'The person stopped this run.');
  await elapse(w, 6 * 60_000, () => w.money.tick());
  await w.money.tick();
  expect(await w.store.member('helper', w.run)).toMatchObject({ closed: true, finalUsdMicros: 0, finalPartialFlag: 0 });
  const next = { ...w.run, generation: w.run.generation + 1, startedAt: w.r.fakes.now };
  expect((await w.money.check(next, true)).kind).toBe('allow');
});

test('a helper that really launched but left no readable transcript still holds the next rounds after a normal end', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  await inLine(w, 'helper', { launchCount: 1 }, false);
  await w.r.runner.stopRun(w.run, 'The person stopped this run.');
  await elapse(w, 6 * 60_000, () => w.money.tick());
  await w.money.tick();
  const next = { ...w.run, generation: w.run.generation + 1, startedAt: w.r.fakes.now };
  expect((await w.money.check(next, true)).kind).toBe('refuse');
});

test('a reading below the figure a membership started with is unknown, never a negative spend', async () => {
  const whole = {
    status: 'read',
    readAtMs: 1_000,
    turns: 1,
    calls: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    outputTokens: 1,
    cost: { usdMicros: 1_000_000, unpricedCalls: 0 },
  };
  const usage = { sessionSpend: async () => new Map([['m', whole]]) } as never;
  const member = {
    id: 'm',
    task: 'F12',
    generation: 1,
    project: 'unfiled',
    startedAt: 0,
    endedAt: null,
    live: true,
    startUsdMicros: 5_000_000,
  };
  const source = moneySource({ usage: () => usage, rememberFinal: async () => {} });
  expect((await source.read([member]))[0]?.unknown).toBe(
    'The spend reading precedes this membership’s starting figure.',
  );
});
