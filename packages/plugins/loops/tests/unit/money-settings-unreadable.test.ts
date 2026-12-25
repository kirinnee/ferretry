import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';

/**
 * A settings file of the loop limits that is THERE but cannot be read, with no earlier good version, makes the limits UNKNOWN: never the usual
 * amounts. No file at all = the usual amounts (the world's default). Starts wait, a run that goes on stops after the ordinary five minutes, and
 * it reads well again = nothing stopped. The owner's own tighter amount is never judged by the usual one.
 */
type World = Awaited<ReturnType<typeof moneyWorld>>;
const FILE = 'loops.yaml';

const looks = async (w: World, ms: number) => {
  for (let passed = 0; passed < ms; passed += 15_000) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
};

test('no settings problem: the usual amounts, a start is allowed', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
});

test('a file that cannot be read and has no last good version: no new start, in true words, passing by itself', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  w.settings.file = FILE;
  const held = await w.money.check(w.run, true);
  expect(held).toMatchObject({ kind: 'refuse', refusal: { kind: 'unknown', passes: true } });
  expect(held.kind === 'allow' ? '' : held.sentence).toBe(
    'The settings for the loop limits cannot be read (loops.yaml), so no new ferret may start. Repair the file; it goes on by itself.',
  );
});

test('a run that goes on stops after the ordinary five minutes, not before, and the stop says what is true', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  w.settings.file = FILE;
  await looks(w, 4 * 60_000);
  expect(await w.store.stops()).toHaveLength(0);
  await looks(w, 90_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toBe(
    'Stopped: the settings for the loop limits could not be read for five minutes (loops.yaml). Repair the file, then press Go on.',
  );
});

test('good again after three minutes: nothing is stopped and starts go on', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  w.settings.file = FILE;
  await looks(w, 3 * 60_000);
  w.settings.file = undefined;
  await looks(w, 10 * 60_000);
  expect(await w.store.stops()).toHaveLength(0);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
});

test('the owner’s tighter amount stored for the run is kept while the file cannot be read: $1.20 is over $1, though under the usual $3', async () => {
  const w = await moneyWorld();
  await w.add('builder', 1.2);
  await w.store.rememberRun(w.run, 'digest', 1, {
    ...w.deps.limits(),
    runUsd: { value: 1, setBy: 'project' },
  } as never);
  w.settings.file = FILE;
  await looks(w, 30_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toContain('$1');
});

test('the page: while the file cannot be read the card promises no amount and offers no Go on; the usual $3 is never shown', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  const approved = { ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true };
  w.deps.facts = async () => approved;
  w.r.fakes.task = approved;
  await w.add('builder', 1.2);
  await w.store.rememberRun(w.run, 'digest', 1, {
    ...w.deps.limits(),
    runUsd: { value: 1, setBy: 'project' },
  } as never);
  w.settings.file = FILE;
  await looks(w, 30_000);
  const snapshot = await w.money.snapshot(w.run.task);
  expect(snapshot.allowAvailable).toBe(false);
  expect(snapshot.leftUsd).toBeUndefined();
  expect(snapshot.sentence).toBe(
    'The settings for the loop limits cannot be read (loops.yaml). Repair the file, then press Go on here.',
  );
  expect(snapshot.sentence).not.toContain('$3.00');
});

test('with no stored amounts, the usual $3 is not written down as the amounts the run was allowed under while the file cannot be read', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  w.settings.file = FILE;
  await looks(w, 30_000);
  expect((await w.store.run(w.run.task, w.run.generation))?.allowedLimits ?? null).toBeNull();
});
