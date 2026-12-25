import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { moneyWorld } from '../support/money-world.ts';

type World = Awaited<ReturnType<typeof moneyWorld>>;

const warnings = (w: World): string[] => {
  const told: string[] = [];
  w.deps.warn = (what: string) => {
    told.push(what);
  };
  return told;
};
const open = (): AbortSignal => new AbortController().signal;
const whole = (usd: number, at: number) => ({
  status: 'read' as const,
  readAtMs: at,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});
/** A money stop is written and the run's builder is a stopped record: the state "Go on" is asked in. */
async function stopped(spend = 3.1) {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', spend);
  await w.money.tick();
  return w;
}

test('a task that already has an active run is checked again, and refused with its money reason when it is over', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  await w.add('builder', 1);
  expect(await w.money.start(facts, async () => 'started')).toBe('started');
  w.spends.set('builder', whole(3.5, w.r.fakes.now));
  await expect(w.money.start(facts, async () => 'started')).rejects.toMatchObject({
    status: 409,
    code: 'money_refused',
  });
});

test('a proof from Ferrets that cannot be read leaves the member unknown, not free', async () => {
  const w = await moneyWorld();
  await w.add('helper', 0);
  const record = w.records.get('helper');
  if (record === undefined) throw new Error('no record');
  w.records.set('helper', { ...record, state: 'starting' } as FerretSummary);
  w.spends.delete('helper');
  w.ferrets.neverLaunched = async () => {
    throw new Error('the ledger is unreadable');
  };
  w.r.fakes.advance(10 * 60_000);
  await w.money.tick();
  expect((await w.store.member('helper', w.run))?.finalUsdMicros).toBeUndefined();
});

test('a start of a resumed ferret needs its starting figure read, and a refusal that arrives after the check is still a refusal', async () => {
  const w = await moneyWorld();
  w.records.set('stray', {
    id: 'stray' as FerretId,
    state: 'working',
    loopRun: { task: 'F12', generation: 1 },
  } as FerretSummary);
  const ask = (signal: AbortSignal) =>
    w.money.admit({ ferret: 'stray', run: { task: 'F12', generation: 1 }, by: 'start', signal });
  // Nothing says what it spent so far: its starting figure is not known, so it may not join.
  expect(await ask(open())).toMatchObject({ allow: false, refusal: { kind: 'unknown' } });
  // The same, when the check runs out of time after the figure was read.
  w.spends.set('stray', whole(0.5, w.r.fakes.now + 1));
  let looks = 0;
  const lateAbort = {
    get aborted() {
      looks += 1;
      return looks > 2;
    },
  } as unknown as AbortSignal;
  expect(await ask(lateAbort)).toMatchObject({ allow: false, refusal: { kind: 'unknown' } });
  // With the figure read and time left it joins at that figure.
  expect((await ask(open())).allow).toBe(true);
});

test('a ferret that was never recorded is released and forgotten; a recorded one is left, and membership is told or none', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0);
  expect(await w.money.membership('builder', open())).toBe('known');
  expect(await w.money.membership('nobody', open())).toBe('none');
  await expect(w.money.membership('builder', AbortSignal.abort())).rejects.toThrow('timed out');
  await w.money.release('builder', w.run);
  expect((await w.store.member('builder', w.run))?.pending).toBeDefined();
  w.records.delete('builder');
  await w.money.release('builder', w.run);
  expect(await w.money.membership('builder', open())).toBe('none');
});

test('a spec whose version cannot be read refuses the money view; a stale consent or changed run refuses an allowance', async () => {
  const w = await stopped();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  const snapshot = await w.money.snapshot('F12');
  await expect(w.money.allow('F12', { ...snapshot, amountUsd: snapshot.amountUsd + 1 })).rejects.toMatchObject({
    code: 'version-conflict',
  });
  const before = w.r.runs.get.bind(w.r.runs);
  let reads = 0;
  w.r.runs.get = async task => {
    reads += 1;
    const run = await before(task);
    return reads > 1 && run !== undefined ? { ...run, generation: run.generation + 1 } : run;
  };
  await expect(w.money.allow('F12', snapshot)).rejects.toMatchObject({ code: 'version-conflict' });
  w.r.runs.get = before;
  w.deps.facts = async () => ({ ...facts, specVersion: undefined, specDigest: 'no-version' });
  await expect(w.money.snapshot('F12')).rejects.toMatchObject({ status: 503, code: 'unavailable' });
});

test('an allowance waits while a member is still running, is refused with no hold, and goes on when a member is gone', async () => {
  const w = await stopped();
  const snapshot = await w.money.snapshot('F12');
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no record');
  w.records.set('builder', { ...record, state: 'working' } as FerretSummary);
  await expect(w.money.allow('F12', snapshot)).rejects.toMatchObject({ code: 'conflict' });
  // The record is gone from a complete roster: nothing is left to wait for.
  w.records.delete('builder');
  await w.money.allow('F12', await w.money.snapshot('F12'));
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();
  // Allowed once: a second allowance finds no hold.
  await expect(w.money.allow('F12', snapshot)).rejects.toMatchObject({ status: 409 });
});

test('the tick says what it could not do, and goes on', async () => {
  const w = await stopped(0);
  const told = warnings(w);
  const list = w.ferrets.list.bind(w.ferrets);
  w.ferrets.list = async () => {
    throw new Error('roster unreadable');
  };
  await w.money.tick();
  w.ferrets.list = list;
  expect(told).toContain('membership could not be refreshed; existing stops are still enforced');
  const remember = w.store.rememberRun.bind(w.store);
  w.store.rememberRun = async () => {
    throw new Error('the store is busy');
  };
  await w.money.tick();
  w.store.rememberRun = remember;
  // MUST 3: a save that fails never skips the check (it used to end the check of that run: the first row of money-blind.test.ts).
  expect(told).toContain('what the task spent could not be saved; its limits are still checked');
  expect(told).not.toContain('the task’s money could not be checked; no new member may start');
});

test('an item that cannot be updated is said, and the stops stay enforced', async () => {
  const w = await stopped(3.1);
  const told = warnings(w);
  w.deps.tell = async () => {
    throw new Error('the Inbox is closed');
  };
  await w.money.tick();
  expect(told).toContain('the money item could not be updated; saved stops are still enforced');
});

test('a repair that is still running is said once a minute, and a ferret that cannot be stamped is said', async () => {
  const w = await moneyWorld();
  const told = warnings(w);
  await w.add('builder', 0);
  (w.ferrets as unknown as { refreshLoopRun: () => Promise<boolean> }).refreshLoopRun = () => new Promise(() => {});
  await w.money.tick();
  w.r.fakes.advance(61_000);
  await w.money.tick();
  expect(told).toContain('a money settlement is still running; another was not started');
  const member = w.store.member.bind(w.store);
  w.store.member = (async (id: string, run?: unknown) => {
    if (run !== undefined && id === 'builder') throw new Error('the store is busy');
    return await member(id, run as never);
  }) as typeof w.store.member;
  await w.money.tick();
  expect(told).toContain('a loop ferret could not be stamped during the update');
});

test('a ferret that runs again after its end figure was saved starts a fresh membership, and its old final read is void', async () => {
  const w = await moneyWorld();
  await w.add('builder', 1);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no record');
  w.records.set('builder', {
    ...record,
    state: 'stopped',
    stateAt: new Date(w.r.fakes.now).toISOString() as never,
  } as FerretSummary);
  await w.money.tick();
  expect((await w.store.member('builder', w.run))?.endedAt).not.toBeNull();
  w.records.set('builder', { ...record, state: 'working' } as FerretSummary);
  await w.money.tick();
  expect((await w.store.member('builder', w.run))?.endedAt).toBeNull();
});

test('a new ferret may not start while the spec has changed since the run was remembered', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  await w.store.rememberRun(w.run, '1:old', 1);
  w.deps.facts = async () => ({ ...facts, specVersion: 2, specDigest: '2:new', specApproved: true });
  const answer = await w.money.admit({
    ferret: 'newbie',
    run: { task: 'F12', generation: 1 },
    by: 'start',
    signal: open(),
  });
  expect(answer).toMatchObject({ allow: false });
  expect(answer.allow === false && answer.sentence).toContain('The approved spec changed');
});

test('an allowance is refused when the day is still over, and a repair of a ferret that vanished does nothing', async () => {
  const w = await stopped(5.1);
  await expect(w.money.allow('F12', await w.money.snapshot('F12'))).rejects.toMatchObject({ code: 'money_refused' });
  const gone = await moneyWorld();
  await gone.add('builder', 0);
  (gone.ferrets as unknown as { refreshLoopRun: () => Promise<boolean> }).refreshLoopRun = async () => {
    gone.records.delete('builder');
    return false;
  };
  const told = warnings(gone);
  await gone.money.tick();
  await gone.money.tick();
  expect(told).not.toContain('a missing run stamp was restored from the run’s member rows');
});
