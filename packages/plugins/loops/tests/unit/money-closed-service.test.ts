import { expect, test } from 'bun:test';
import { elapse, moneyWorld } from '../support/money-world.ts';

/** A run of ANOTHER task on the same computer asks to start. */
const otherTask = (w: Awaited<ReturnType<typeof moneyWorld>>) => ({
  ...w.run,
  task: 'F99',
  generation: 1,
});

test('B: a member whose ferret record cannot be read stops holding every other task after five observed minutes; its own run is stopped', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  await w.add('damaged', 0.4);
  const real = w.ferrets.get as (id: string) => Promise<unknown>;
  (w.ferrets as { get: unknown }).get = async (id: string) => {
    if (id === 'damaged') throw new Error('the record is damaged');
    return await real(id);
  };
  // Three minutes: nobody is stopped for it yet, other tasks are still held.
  await elapse(w, 3 * 60_000, () => w.money.tick());
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  const early = await w.money.check(otherTask(w), true);
  expect(early.kind).not.toBe('allow');
  // Past five observed minutes: its own run has the ordinary stop (one), and the member no longer holds other tasks.
  await elapse(w, 3 * 60_000, () => w.money.tick());
  await w.money.tick();
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.scope).toBe('unknown');
  const late = await w.money.check(otherTask(w), true);
  expect(late.kind, late.kind === 'allow' ? '' : late.sentence).toBe('allow');
});

test('B1: a REALLY damaged record (get answers nothing, the roster is not whole) is waited out the same five minutes', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 0.5);
  await w.add('damaged', 0.4);
  const real = w.ferrets.get as (id: string) => Promise<unknown>;
  (w.ferrets as { get: unknown }).get = async (id: string) => (id === 'damaged' ? undefined : await real(id));
  (w.ferrets as { rosterComplete: unknown }).rosterComplete = async () => false;
  await elapse(w, 6 * 60_000, () => w.money.tick());
  await w.money.tick();
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect((await w.money.check(otherTask(w), true)).kind).toBe('allow');
  expect((await w.money.snapshot('F12')).sentence).toContain('We could not end');
});

test('B2: a stop that fails (the runner is away) never closes a ferret that lives: its growing figure goes on counting', async () => {
  const w = await moneyWorld();
  await w.add('builder', 3.1);
  (w.ferrets as { stop: unknown }).stop = async () => {
    throw new Error('the runner is away');
  };
  await elapse(w, 10 * 60_000, () => w.money.tick());
  await w.money.tick();
  const member = await w.store.member('builder');
  expect(member?.closed).toBeFalsy();
});

test('B3: a damaged DAY stop still reads: the page is not "unreadable" and gives the day recovery', async () => {
  const { moneyRecovery } = await import('../../daemon/lib/rounds/money-recovery.ts');
  const { LoopsStore } = await import('../../daemon/lib/store.ts');
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  const approved = { ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true };
  w.deps.facts = async () => approved;
  const limits = w.deps.limits();
  w.deps.limits = () => ({ ...limits, loopUsdPerDay: { value: 3, setBy: 'loop' } });
  await w.add('builder', 3.1);
  await w.money.tick();
  const [good] = await w.store.stops();
  if (good === undefined) throw new Error('no stop');
  await new LoopsStore(w.r.w.db).writeSelf(
    'test-damage',
    {},
    [{ sql: 'UPDATE round_money_stops SET details = ? WHERE key = ?', params: ['{not json', good.key] }],
    { entity: 'round', id: 'money' },
  );
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: async () => approved,
      hold: async () => ({ stage: 'work', title: 'Sort the pine ledger' }) as never,
    },
  });
  const page = await recovery.read(good.key);
  expect(page.runs[0]?.state).not.toBe('unreadable');
});
