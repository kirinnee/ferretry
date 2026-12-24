import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';

async function world() {
  const w = await moneyWorld();
  const first = await w.deps.facts('F12');
  if (first === undefined) throw new Error('no facts');
  let facts = { ...first, specVersion: 1, specDigest: '1:invented', specApproved: true };
  w.deps.facts = async () => facts;
  let held = {
    stage: 'stalled',
    title: 'Sort the pine ledger',
    hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
    lastReason: 'money stop',
  } as { stage: string; title: string; hold: { ask: string; words: string } | undefined; lastReason: string };
  await w.add('builder', 3.1);
  await w.money.tick();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('no stop');
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: { facts: async () => facts, hold: async () => held },
  });
  return {
    ...w,
    stop,
    recovery,
    board: (stage: string, hold = false, lastReason = '') => {
      held = {
        ...held,
        stage,
        hold: hold ? { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' } : undefined,
        lastReason,
      };
    },
    unapprove: () => {
      facts = { ...facts, specApproved: false };
    },
  };
}

test('R19: the server selects the hold call, names its members, and keeps the item open', async () => {
  const w = await world();
  const read = await w.recovery.read(w.stop.key);
  expect(read.runs[0]).toMatchObject({
    state: 'held',
    continuation: { kind: 'hold', ask: 'loops.trip:F12:g1:1' },
    members: [{ id: 'builder', name: 'Invented' }],
  });
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
});

test('R19: allowance alone stays recoverable; accepted More rounds settles the item', async () => {
  const w = await world();
  await w.money.allow('F12', await w.money.snapshot('F12'));
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  expect((await w.recovery.read(w.stop.key)).runs[0]).toMatchObject({
    state: 'allowed',
    money: { allowAvailable: true },
  });
  w.board('work', false, 'more rounds: keep the tests');
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state).toBe('answered');
});

test('R19: an approved task at work gets only the server’s prior lead and configuration', async () => {
  const w = await world();
  w.board('work');
  expect((await w.recovery.read(w.stop.key)).runs[0]?.continuation).toEqual({
    kind: 'start',
    request: { lead: w.run.lead, ...w.run.config },
  });
  for (const stage of ['parked', 'spec', 'done', 'dropped', 'superseded']) {
    w.board(stage, stage === 'parked');
    expect((await w.recovery.read(w.stop.key)).runs[0]?.continuation).toBeUndefined();
  }
});

test('R19: a pending replacement spec cannot allow money but can still be read for a proved detach', async () => {
  const w = await world();
  w.unapprove();
  const snapshot = await w.money.snapshot('F12');
  expect(snapshot.allowAvailable).toBe(false);
  await expect(w.money.allow('F12', snapshot)).rejects.toMatchObject({ code: 'version-conflict' });
  expect((await w.store.run('F12', 1))?.stopKey).toBe(w.stop.key);
  await w.money.detach('F12', snapshot, 'builder');
  expect((await w.store.member('builder', w.run))?.detached).toBe(1);
});

test('R19: the original generation still stopping is unfinished; only a newer generation settles it', async () => {
  const w = await world();
  const before = w.r.runs.get.bind(w.r.runs);
  w.r.runs.get = async task => {
    const run = await before(task);
    return run === undefined ? undefined : { ...run, state: 'active' };
  };
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  w.r.runs.get = async task => {
    const run = await before(task);
    return run === undefined ? undefined : { ...run, state: 'active', generation: run.generation + 1 };
  };
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
});

test('R19: a shared stop stays open until its last run settles, while the settled block is done', async () => {
  const w = await world();
  w.store.stopSnapshot = async () => ({
    ...w.stop,
    runs: [...w.stop.runs, { task: 'F13', generation: 1, folder: '/work/cedar' }],
  });
  const before = w.r.runs.get.bind(w.r.runs);
  w.r.runs.get = async task => (task === 'F13' ? { ...w.run, task: 'F13', state: 'tripped' } : await before(task));
  let lastDone = false;
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: w.deps.facts,
      hold: async task => ({ title: task, stage: task === 'F12' || lastDone ? 'dropped' : 'stalled', hold: undefined }),
    },
  });
  expect(await recovery.pending(w.stop.key)).toBe(true);
  expect((await recovery.read(w.stop.key)).runs.find(run => run.task === 'F12')?.state).toBe('answered');
  lastDone = true;
  expect(await recovery.pending(w.stop.key)).toBe(false);
});

test('R19: current spec refusal replaces the old stop’s cause and never offers day Settings', async () => {
  const w = await world();
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING, {
      maxUsd: 1,
      ownerMoneyApproved: false,
    });
  const current = (await w.recovery.read(w.stop.key)).runs[0];
  expect(current?.sentence).toContain('its spec allows.');
  expect(current?.sentence).toContain('Approve a new spec with a higher amount');
  expect(current?.sentence).not.toContain('Settings');
  expect(current?.money?.allowAvailable).toBe(false);
});
