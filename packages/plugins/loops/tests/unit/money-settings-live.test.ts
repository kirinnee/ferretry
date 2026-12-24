import { expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { facts } from '../support/rounds-facts.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import { decideMoney } from '../../daemon/lib/rounds/money.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';

const settings = (run = 25, project = 40, machine = 80) =>
  effectiveLimits(
    { budget: {}, stop: {} },
    {
      ...DEFAULT_PROJECT_LOOP_SETTINGS,
      usdPerDay: project,
      run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: run },
      perLoop: { ...DEFAULT_PROJECT_LOOP_SETTINGS.perLoop, usdPerDay: 40 },
    },
    { ...DEFAULT_MACHINE_LOOP_CEILING, usdPerDay: machine },
  );
const flush = async () => {
  for (let n = 0; n < 500; n += 1) await Promise.resolve();
};

for (const scope of ['project', 'machine', 'run'] as const)
  test(`a confirmed ${scope} raise takes effect for a live run with the same spec`, async () => {
    const w = await moneyWorld();
    let limits = settings(scope === 'run' ? 5 : 25, scope === 'project' ? 5 : 40, scope === 'machine' ? 5 : 80);
    w.deps.limits = () => limits;
    await w.add('builder', 0);
    if (scope === 'machine') {
      await w.r.runs.start('owner', 'other-project', {
        task: 'F13',
        project: 'other',
        lead: w.run.lead,
        config: w.run.config,
        at: w.r.fakes.now,
      });
      const other = await w.r.runs.get('F13');
      if (other === undefined) throw new Error('no second run');
      await w.add('other', 0);
      await w.store.release('other', w.run);
      await w.store.admit({ id: 'other', ...other, endedAt: null, live: true });
      const record = w.records.get('other');
      if (record === undefined) throw new Error('no second member');
      w.records.set('other', { ...record, loopRun: { task: 'F13', generation: other.generation } });
    }
    await w.money.tick();
    limits = settings(scope === 'run' ? 10 : 25, scope === 'project' ? 10 : 40, scope === 'machine' ? 10 : 80);
    await w.add('builder', 6);
    await w.money.tick();
    expect((await w.r.run())?.state).toBe('active');
    if (scope === 'machine') expect((await w.r.runs.get('F13'))?.state).toBe('active');
    expect(w.stopped).toEqual([]);
  });

test('a confirmed cut from $10 to $5 stops $6 of known spend on the next tick', async () => {
  const w = await moneyWorld();
  let limits = settings(25, 10);
  w.deps.limits = () => limits;
  await w.add('builder', 6);
  await w.money.tick();
  limits = settings(25, 5);
  await w.money.tick();
  expect((await w.r.run())?.state).toBe('tripped');
  expect(w.stopped).toContain('builder');
});

test('a changed spec uses its end path without enforcing the old project day on another run', async () => {
  const w = await moneyWorld();
  let limits = settings(25, 5);
  w.deps.limits = () => limits;
  await w.r.ticks(2);
  const builder = w.r.fakes.ferretOf(1, 'builder');
  await w.add(builder, 0);
  await w.r.runs.start('owner', 'second-run', {
    task: 'F13',
    project: w.run.project,
    lead: w.run.lead,
    config: w.run.config,
    at: w.r.fakes.now,
  });
  const other = await w.r.runs.get('F13');
  if (other === undefined) throw new Error('no second run');
  await w.add('other', 0);
  await w.store.release('other', w.run);
  await w.store.admit({ id: 'other', ...other, endedAt: null, live: true });
  const record = w.records.get('other');
  if (record === undefined) throw new Error('no second member');
  w.records.set('other', { ...record, loopRun: { task: 'F13', generation: other.generation } });
  await w.money.tick();
  limits = settings(25, 10);
  // $3 + $3 passes the old project day of $5 but not the confirmed $10; each run stays under its own stored amounts.
  await w.add(builder, 3);
  await w.add('other', 3);
  await w.store.release('other', w.run);
  await w.store.admit({ id: 'other', ...other, endedAt: null, live: true });
  w.records.set('other', {
    ...(w.records.get('other') ?? record),
    loopRun: { task: 'F13', generation: other.generation },
  });
  w.r.fakes.task = facts({ specDigest: 'changed' });
  w.r.fakes.money = w.money;
  await w.r.build().tick();
  expect((await w.r.run())?.state).toBe('stopped');
  expect((await w.r.runs.get('F13'))?.state).toBe('active');
  expect(await w.store.stops()).toHaveLength(0);
});

test('a vanished money-held member freezes its known floor after restart and leaves the hold open', async () => {
  const w = await moneyWorld();
  await w.add('held', 4);
  const spend = w.spends.get('held');
  if (spend?.status !== 'read') throw new Error('no spend');
  w.spends.set('held', { ...spend, readAtMs: w.r.fakes.now - 1 });
  await w.money.tick();
  w.records.delete('held');
  w.spends.delete('held');
  const restarted = new MoneyService(w.deps);
  await restarted.tick();
  await elapse(w, 300_001, () => restarted.tick());
  await restarted.tick();
  expect(await w.store.member('held', w.run)).toMatchObject({
    closed: true,
    finalPartial: true,
    finalUsdMicros: 4_000_000,
  });
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).not.toBeNull();
  expect(await w.store.stops()).toHaveLength(1);
  w.r.fakes.advance(86_400_000);
  expect((await restarted.check({ ...w.run, task: 'F13', startedAt: w.r.fakes.now }, true)).kind).toBe('allow');
});

for (const mode of ['unpriced', 'unreachable'] as const)
  test(`a ${mode} final read remains unknown even with a known floor`, async () => {
    const w = await moneyWorld();
    await w.add('member', 0.1);
    const member = { id: 'member', ...w.run, endedAt: null, live: true };
    const source = moneySource({
      usage: () => (mode === 'unreachable' && gone ? undefined : w.usage),
      rememberFinal: async () => {},
    });
    let gone = false;
    await source.read([member]);
    const spend = w.spends.get('member');
    if (spend?.status !== 'read') throw new Error('no spend');
    w.spends.set('member', { ...spend, readAtMs: w.r.fakes.now + 1, cost: { ...spend.cost, unpricedCalls: 1 } });
    gone = true;
    const sessions = await source.read([{ ...member, endedAt: w.r.fakes.now, live: false }]);
    expect(sessions[0]?.unknown).toBeDefined();
    const decision = decideMoney({
      run: w.run,
      runs: [w.run],
      sessions,
      limits: settings(5, 5, 5),
      start: true,
      now: w.r.fakes.now,
      day: { startMs: 0, endMs: 86_400_000 },
      unknownForMs: 0,
    });
    expect(decision.kind).toBe('refuse');
    if (decision.kind !== 'allow') expect(decision.refusal.kind).toBe('unknown');
  });

const manifest = definePlugin({ id: 'access', title: 'Access', version: '5.0.0', api: 5, core: false, kinds: [] });
for (const stuck of [false, true])
  test(`boot ${stuck ? 'keeps its existing five-second deadline' : 'awaits a 200ms repair'} while ticks keep checking money`, async () => {
    const w = await moneyWorld();
    const clock = fixedClock(new Date(w.r.fakes.now).toISOString());
    w.deps.after = (ms, fire) => clock.after(milliseconds(ms), fire);
    await w.add('member', 0);
    const before = w.records.get('member');
    if (before === undefined) throw new Error('no member');
    const { loopRun: _stamp, ...plain } = before;
    w.records.set('member', plain);
    const entered = Promise.withResolvers<void>();
    w.ferrets.refreshLoopRun = async () => {
      entered.resolve();
      await (stuck ? new Promise<void>(() => {}) : clock.sleep(milliseconds(200)));
      return true;
    };
    let returned = false;
    const money = w.money as MoneyService & { boot?: () => Promise<void> };
    const plugin = implementDaemon(manifest, {
      build: () => ({
        beforeListen: async () => {
          await (money.boot?.() ?? money.tick());
        },
      }),
    });
    const starting = testHost({ plugins: [plugin], clock }).then(host => {
      returned = true;
      return host;
    });
    await entered.promise;
    await flush();
    expect(returned).toBe(false);
    await clock.advance(stuck ? 5000 : 200);
    const host = await starting;
    if (stuck) {
      expect(host.logs.some(line => line.message.includes('beforeListen timed out'))).toBe(true);
      await w.add('spender', 4);
      await w.money.tick();
      expect(w.stopped).toContain('spender');
      await clock.advance(10_000);
    } else expect(w.records.get('member')?.loopRun).toEqual({ task: w.run.task, generation: w.run.generation });
    await host.stop();
  });

test('a positive setting below a micro has the smallest readable effective amount', () => {
  expect(settings(0.0000001).runUsd.value).toBe(0.000001);
});
