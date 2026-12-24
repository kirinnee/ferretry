import { expect, test } from 'bun:test';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { facts } from '../support/rounds-facts.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { moneyViews } from '../../daemon/lib/rounds/money-view.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { decideMoney } from '../../daemon/lib/rounds/money.ts';
import { CONFIG } from '../support/rounds-rig.ts';
import type { TaskFacts } from '../../daemon/lib/rounds/ports.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';

async function reviewedWorld() {
  const w = await moneyWorld();
  w.r.fakes.task = facts({ specVersion: 1 });
  return w;
}

async function live() {
  const w = await reviewedWorld();
  await w.r.ticks(2);
  const builder = w.r.fakes.ferretOf(1, 'builder');
  await w.add(builder, 0);
  await w.money.tick();
  w.r.fakes.money = w.money;
  return { ...w, builder, runner: w.r.build() };
}

for (const used of [0, 4])
  test(`a changed approved spec ends the original run with a live builder at $${used}`, async () => {
    const w = await live();
    const cost = w.spends.get(w.builder);
    if (cost === undefined || !('cost' in cost)) throw new Error('missing cost');
    w.spends.set(w.builder, { ...cost, cost: { usdMicros: used * 1_000_000, unpricedCalls: 0 } });
    w.r.fakes.task = facts({ specDigest: 'changed' });
    await w.runner.tick();
    expect((await w.r.run())?.state).not.toBe('active');
    expect([...w.stopped, ...w.r.fakes.stopped]).toContain(w.builder);
  });

test('a deleted task reaches its original end path and stops its live builder', async () => {
  const w = await live();
  w.r.fakes.task = undefined;
  await w.runner.tick();
  expect((await w.r.run())?.state).toBe('stopped');
  expect(w.r.fakes.stopped).toContain(w.builder);
});

test('three failed Board reads cannot hide known spend past the project run limit', async () => {
  const w = await live();
  w.deps.facts = async () => {
    throw new Error('Board unavailable');
  };
  await w.add('helper', 4);
  for (let n = 0; n < 3; n += 1) await w.money.tick();
  expect(w.stopped).toContain('helper');
  expect((await w.r.run())?.state).toBe('tripped');
});

test('a new $25 spec cannot loosen the $3 run that was already allowed, including after restart', async () => {
  const w = await reviewedWorld();
  let maxUsd = 3;
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING, {
      maxUsd,
      ownerMoneyApproved: true,
    });
  await w.add('builder', 0);
  await w.money.tick();
  maxUsd = 25;
  w.r.fakes.task = facts({ specDigest: 'new-approved-spec', ownerMoneyApproved: true });
  await w.add('builder', 4);
  await new MoneyService(w.deps).tick();
  expect(w.stopped).toContain('builder');
  expect((await w.store.stops())[0]?.limitUsd).toBe(3);
});

test('a vanished observed member closes after five minutes and does not block tomorrow’s task', async () => {
  const w = await reviewedWorld();
  await w.add('purged', 0.2);
  await w.money.tick();
  w.records.delete('purged');
  w.spends.delete('purged');
  await w.money.tick();
  await elapse(w, 300_001, () => w.money.tick());
  await w.money.tick();
  expect((await w.store.member('purged', w.run))?.closed).toBe(true);
  w.r.fakes.advance(86_400_000);
  const next = { ...w.run, task: 'F13', startedAt: w.r.fakes.now };
  expect((await w.money.check(next, true)).kind).toBe('allow');
});

test('an incomplete roster never proves that a member vanished', async () => {
  const w = await reviewedWorld();
  await w.add('loading', 0);
  await w.money.tick();
  w.records.delete('loading');
  w.ferrets.rosterComplete = async () => false;
  await w.money.tick();
  expect((await w.store.member('loading', w.run))?.endedAt).toBeNull();
});

test('a saved unlaunched intent keeps one reserve and retries its original member after restart', async () => {
  const w = await reviewedWorld();
  await w.r.ticks(1);
  const round = await w.r.round();
  if (round === undefined || round.specDigest === null) throw new Error('no round');
  const intent = {
    slot: 'worker',
    visit: 1,
    role: 'builder' as const,
    requestId: 'saved-builder',
    runtime: 'claude-build',
    title: 'Invented builder',
    prompt: 'Invented work',
    baseSha: '0'.repeat(40),
  };
  await w.r.ledger.intend(
    { task: w.run.task, generation: w.run.generation, n: round.n, rev: round.rev, spec: round.specDigest },
    intent,
    w.r.fakes.now,
  );
  await w.store.admit({ id: 'reserved', ...w.run, endedAt: null, live: true }, intent.requestId);
  const restarted = new MoneyService(w.deps);
  await restarted.tick();
  await elapse(w, 300_001, () => restarted.tick());
  await restarted.tick();
  expect((await w.r.run())?.state).toBe('active');
  expect((await restarted.check(w.run, false)).kind).toBe('allow');
  expect(
    (
      await restarted.admit({
        ferret: 'reserved',
        run: w.run,
        intent: intent.requestId,
        by: 'start',
        signal: new AbortController().signal,
      })
    ).allow,
  ).toBe(true);
  expect((await w.store.members(null, [w.run])).filter(row => row.id === 'reserved')).toHaveLength(1);
  expect(await w.store.stops()).toHaveLength(0);
});

test('allow is unavailable and refused until the stopped generation has durably ended', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 4);
  await w.money.check(w.run, false);
  const read = await w.money.snapshot('F12');
  expect(read.allowAvailable).toBe(false);
  expect(read.sentence).toBe('Stopping. This takes a few seconds.');
  await expect(w.money.allow('F12', read)).rejects.toMatchObject({ code: 'conflict' });
  expect((await w.store.run('F12', 1))?.stopKey).not.toBeNull();
});

test('Board More rounds alone keeps an uncleared money item and offers allow plus direct start', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 4);
  await w.money.tick();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('no stop');
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: w.deps.facts,
      hold: async () => ({ stage: 'work', lastReason: 'more rounds: continue', hold: undefined }),
    },
  });
  expect(await recovery.pending(stop.key)).toBe(true);
  expect((await recovery.read(stop.key)).runs[0]).toMatchObject({ state: 'held', continuation: { kind: 'start' } });
});

test('a failed member stop keeps allowance closed until the member is confirmed stopped', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 4);
  const stop = w.ferrets.stop;
  w.ferrets.stop = async () => {
    throw new Error('stop failed');
  };
  await w.money.tick();
  const read = await w.money.snapshot('F12');
  expect(read.allowAvailable).toBe(false);
  expect(read.sentence).toBe('Stopping. This takes a few seconds.');
  await expect(w.money.allow('F12', read)).rejects.toMatchObject({ code: 'conflict' });
  w.ferrets.stop = stop;
  await w.money.tick();
  expect(w.records.get('builder')?.state).toBe('stopped');
  expect((await w.money.snapshot('F12')).allowAvailable).toBe(true);
});

test('a stuck stamp refresh never holds the money reading or another member stop', async () => {
  const w = await reviewedWorld();
  await w.add('stuck', 0);
  await w.add('builder', 4);
  w.ferrets.refreshLoopRun = async id => (id === 'stuck' ? await new Promise<boolean>(() => {}) : false);
  let finished = false;
  void w.money.tick().then(() => {
    finished = true;
  });
  for (let n = 0; n < 400; n += 1) await Promise.resolve();
  expect(w.stopped).toContain('builder');
  expect(finished).toBe(true);
});

test('a failed normal-end stamp clear leaves an open membership for the next tick', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 0.2);
  await w.money.tick();
  await w.r.runner.stopRun(w.run, 'finished by hand');
  const clear = w.ferrets.setLoopRun;
  w.ferrets.setLoopRun = async () => {
    throw new Error('write failed');
  };
  await w.money.tick();
  expect((await w.store.member('builder', w.run))?.closed).toBe(false);
  w.ferrets.setLoopRun = clear;
  await new MoneyService(w.deps).tick();
  expect(w.records.get('builder')?.loopRun).toBeUndefined();
  expect((await w.store.member('builder', w.run))?.closed).toBe(true);
});

test('a tiny asking spec cannot shrink the reserve of the shared machine day', async () => {
  const w = await reviewedWorld();
  w.deps.limits = () =>
    effectiveLimits(
      { budget: {}, stop: {} },
      DEFAULT_PROJECT_LOOP_SETTINGS,
      { ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: 5 },
      { maxUsd: 0.01, ownerMoneyApproved: false },
    );
  await w.store.admit({ id: 'other', ...w.run, task: 'F13', endedAt: null, live: true });
  await w.add('other', 4.6);
  // Keep the record, but only its other-task membership participates in this read.
  await w.store.release('other', w.run);
  const result = await w.money.check({ ...w.run, task: 'F14' }, true);
  // Just under the day limit with nobody working for F14: the runner's check makes the (own-run) stop; the reserve is still the day's tenth, not the tiny spec's.
  expect(result.kind).not.toBe('allow');
  if (result.kind !== 'allow') expect(result.bound?.scope).toBe('machine-day');
});

test('a sub-micro setting rounds down once before becoming effective or displayed', () => {
  const views = moneyViews({
    machine: () => DEFAULT_MACHINE_LOOP_CEILING,
    project: () => ({
      ...DEFAULT_PROJECT_LOOP_SETTINGS,
      run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 1.0000001 },
    }),
  });
  expect(views.effective(facts()).runUsd.value).toBe(1);
  expect(views.view.read('unfiled', '')?.settingUsd).toBe(1);
  expect(
    effectiveLimits(
      { budget: {}, stop: {} },
      {
        ...DEFAULT_PROJECT_LOOP_SETTINGS,
        run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 1.000001 },
      },
      DEFAULT_MACHINE_LOOP_CEILING,
    ).runUsd.value,
  ).toBe(1.000001);
});

test('the start transaction retains the $3 spec under $25 settings when Board fails after restart', async () => {
  const w = await reviewedWorld();
  const limits = effectiveLimits(
    { budget: {}, stop: {} },
    { ...DEFAULT_PROJECT_LOOP_SETTINGS, run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 25 } },
    DEFAULT_MACHINE_LOOP_CEILING,
  );
  w.deps.limits = (input?: Pick<TaskFacts, 'project' | 'specMarkdown'>) =>
    input?.specMarkdown === undefined
      ? limits
      : {
          ...limits,
          runUsd: { value: 3, setBy: 'spec' as const },
          loopUsdPerDay: { value: 3, setBy: 'spec' as const },
        };
  w.r.fakes.task = facts({ task: 'F13', specVersion: 1 });
  w.r.fakes.money = w.money;
  const run = await w.r.service().start({ kind: 'owner' }, 'start-with-bound', 'F13', { lead: 'fy-lead', ...CONFIG });
  const saved = await w.store.run('F13', run.generation);
  expect(saved?.allowedLimits).not.toBeNull();
  await w.add('builder', 4);
  await w.store.release('builder', w.run);
  await w.store.admit({ id: 'builder', ...run, endedAt: null, live: true });
  w.deps.facts = async () => {
    throw new Error('Board unavailable');
  };
  await new MoneyService(w.deps).tick();
  expect(w.stopped).toContain('builder');
  expect((await w.store.stops())[0]?.limitUsd).toBe(3);
});

test('a saved retry reuses its own $0.50 reservation when the day has $4.10 spent', async () => {
  const w = await reviewedWorld();
  w.deps.limits = () =>
    effectiveLimits(
      { budget: {}, stop: {} },
      { ...DEFAULT_PROJECT_LOOP_SETTINGS, run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 5 } },
      { ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: 5 },
    );
  await w.r.ticks(1);
  const round = await w.r.round();
  if (round === undefined || round.specDigest === null) throw new Error('no round');
  const intent = {
    slot: 'worker',
    visit: 1,
    role: 'builder' as const,
    requestId: 'saved-retry',
    runtime: 'claude-build',
    title: 'Invented builder',
    prompt: 'Invented work',
    baseSha: '0'.repeat(40),
  };
  await w.r.ledger.intend(
    { task: w.run.task, generation: w.run.generation, n: round.n, rev: round.rev, spec: round.specDigest },
    intent,
    w.r.fakes.now,
  );
  await w.store.admit({ id: 'finished', ...w.run, endedAt: null, live: true });
  await w.store.ended({ id: 'finished', ...w.run }, w.r.fakes.now);
  await w.store.closeMembership({ id: 'finished', ...w.run, endedAt: w.r.fakes.now, live: false }, 4_100_000, false);
  await w.store.admit({ id: 'pending', ...w.run, endedAt: null, live: true }, intent.requestId);
  const money = new MoneyService(w.deps);
  expect((await money.check(w.run, true)).kind).toBe('refuse');
  expect((await money.check(w.run, true, intent.requestId)).kind).toBe('allow');
  w.r.fakes.money = money;
  await w.r.build().tick();
  expect(w.r.fakes.started.map(start => start.requestId)).toContain(intent.requestId);
});

test('a stopped stale read keeps one reserve without making the next role unknown', async () => {
  const w = await reviewedWorld();
  const reading = w.spends;
  await w.add('finished', 4.1);
  const source = moneySource({ usage: () => w.usage, rememberFinal: async () => {} });
  const sessions = await source.read([{ id: 'finished', ...w.run, endedAt: w.r.fakes.now + 1, live: false }]);
  expect(sessions[0]).toMatchObject({ usdMicros: 4_100_000, finalPending: true });
  expect(sessions[0]?.unknown).toBeUndefined();
  expect(reading.size).toBe(1);
  const limits = effectiveLimits(
    { budget: {}, stop: {} },
    { ...DEFAULT_PROJECT_LOOP_SETTINGS, run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 5 } },
    { ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: 5 },
  );
  const input = {
    run: w.run,
    runs: [w.run],
    sessions,
    limits,
    now: w.r.fakes.now,
    day: { startMs: 0, endMs: 86_400_000 },
    start: true,
    unknownForMs: 0,
  };
  expect(decideMoney(input).kind).toBe('refuse');
  expect(decideMoney({ ...input, sessions: sessions.map(session => ({ ...session, usdMicros: 100_000 })) }).kind).toBe(
    'allow',
  );
});

test('a run-count recovery keeps its count and reset without borrowing the stop’s dollars', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 4);
  await w.money.tick();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('no stop');
  const snapshot = await w.money.snapshot('F12');
  const recovery = moneyRecovery({
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    money: {
      snapshot: async () => ({
        ...snapshot,
        allowAvailable: false,
        leftUsd: undefined,
        sentence: 'This project has used its 20 runs for today.',
        refusal: { kind: 'later', laterAtMs: stop.resetsAtMs },
      }),
    },
    board: { facts: w.deps.facts, hold: async () => ({ stage: 'work', hold: undefined }) },
  });
  const read = (await recovery.read(stop.key)).runs[0];
  expect(read).toMatchObject({ recovery: 'count' });
  expect(read?.sentence).toContain('20 runs for today');
  expect(read?.sentence).not.toContain('$');
  expect(read?.usedUsd).toBeUndefined();
});

test('a normal end clears an unreadable mark before the membership closes', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 0.2);
  await w.money.tick();
  const before = w.records.get('builder');
  if (before === undefined) throw new Error('no builder');
  const { loopRun: _stamp, ...plain } = before;
  w.records.set('builder', { ...plain, loopRunUnreadable: true });
  await w.r.runner.stopRun(w.run, 'finished by hand');
  const write = w.ferrets.setLoopRun;
  w.ferrets.setLoopRun = async (id, run) => {
    expect((await w.store.member(id, w.run))?.closed).toBe(false);
    await write?.(id, run);
  };
  await w.money.tick();
  expect(w.cleared).toContain('builder');
  expect((await w.store.member('builder', w.run))?.closed).toBe(true);
});
