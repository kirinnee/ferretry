/** Five money cures that no row held: a saved stop outlives a raised limit, one run's stop is one run's, a doubt is never $0, and nothing that hangs is waited for for ever. */
import { expect, test } from 'bun:test';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { facts } from '../support/rounds-facts.ts';

async function reviewedWorld() {
  const w = await moneyWorld();
  w.r.fakes.task = facts({ specVersion: 1 });
  return w;
}

/** Whether a piece of work ends within this many turns of the event loop (no real wait: every bound of the look is the test’s own timer). */
async function ends(work: Promise<unknown>, turns: number): Promise<boolean> {
  let done = false;
  void work.then(() => {
    done = true;
  });
  for (let turn = 0; turn < turns && !done; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  return done;
}

test('a stop is saved but the run could not be ended: a raised limit and a restart do not let a ferret start', async () => {
  const w = await reviewedWorld();
  w.deps.stopRun = async () => {
    throw new Error('the runner is away');
  };
  await w.add('builder', 3.1);
  await new MoneyService(w.deps).tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect((await w.r.run())?.state).toBe('active');
  const usual = w.deps.limits();
  w.deps.limits = () => ({
    ...usual,
    runUsd: { ...usual.runUsd, value: 10 },
    loopUsdPerDay: { ...usual.loopUsdPerDay, value: 50 },
  });
  const restarted = new MoneyService(w.deps);
  expect((await restarted.check(w.run, true, 'next-seat')).kind).not.toBe('allow');
  const helper = await restarted.admit({
    ferret: 'helper',
    run: w.run,
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(helper.allow).toBe(false);
});

test('just under the project’s day limit: the run that wants a ferret stops, the other run of the project goes on', async () => {
  const w = await reviewedWorld();
  const usual = w.deps.limits();
  w.deps.limits = () => ({
    ...usual,
    runUsd: { ...usual.runUsd, value: 100 },
    loopUsdPerDay: { ...usual.loopUsdPerDay, value: 100 },
    projectUsdPerDay: { value: 10, setBy: 'project' },
  });
  await w.r.runs.start('owner', 'other-run', {
    task: 'F13',
    project: w.run.project,
    lead: w.run.lead,
    config: w.run.config,
    at: w.r.fakes.now,
  });
  await w.add('builder', 9.2);
  await w.ferrets.stop('builder' as never, 'polite');
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  expect((await w.money.check(w.run, true, 'next-seat')).kind).toBe('stop');
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops.map(stop => stop.scope)).toEqual(['project-day']);
  expect(stops[0]?.runs.map(each => each.task)).toEqual(['F12']);
  expect((await w.r.runs.get('F12'))?.state).not.toBe('active');
  expect((await w.r.runs.get('F13'))?.state).toBe('active');
});

test('the proof that a stopped ferret never ran cannot be read: its spend is unknown, never $0', async () => {
  const w = await reviewedWorld();
  await w.add('builder', 0);
  w.spends.delete('builder');
  await w.ferrets.stop('builder' as never, 'polite');
  (w.ferrets as { neverLaunched: unknown }).neverLaunched = async () => {
    throw new Error('the launch record could not be read');
  };
  await w.money.tick();
  expect((await w.money.check(w.run, true, 'next-seat')).kind).not.toBe('allow');
  expect((await w.store.member('builder', w.run))?.finalUsdMicros).not.toBe(0);
  await elapse(w, 6 * 60_000, () => w.money.tick());
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops.map(stop => stop.scope)).toEqual(['unknown']);
  expect(stops[0]?.sentence).not.toContain('$0');
});

test('a start that never answers holds the money lane 15 seconds, not for ever: the look still stops a run over its limit', async () => {
  const w = await reviewedWorld();
  const timers: { readonly ms: number; readonly fire: () => void; on: boolean }[] = [];
  const said: string[] = [];
  w.deps.warn = what => void said.push(what);
  w.deps.after = (ms, fire) => {
    const timer = { ms, fire, on: true };
    timers.push(timer);
    return () => {
      timer.on = false;
    };
  };
  await w.add('builder', 3.1);
  const money = new MoneyService(w.deps);
  const task = await w.deps.facts('F12');
  if (task === undefined) throw new Error('no facts');
  // Another task's start: its record is being written on a disk that does not answer.
  void money.start({ ...task, task: 'F13' }, async () => await new Promise<never>(() => {}));
  await ends(new Promise<never>(() => {}), 50);
  const held = timers.find(each => each.on);
  expect(held?.ms).toBe(15_000);
  const look = money.tick();
  expect(await ends(look, 200)).toBe(false);
  held?.fire();
  expect(await ends(look, 2_000)).toBe(true);
  expect(said).toContain('a money step did not answer; the next one goes on without waiting for it');
  expect((await w.store.stops())[0]?.runs.map(each => each.task)).toEqual(['F12']);
  expect((await w.r.run())?.state).not.toBe('active');
});

test('a stop that never answers is tried again after five minutes, not before and not never', async () => {
  const w = await reviewedWorld();
  // Only the 15 seconds of a settlement pass here, at once: every other bound of the look stays open.
  w.deps.after = (ms, fire) => {
    if (ms !== 15_000) return () => {};
    const timer = setTimeout(fire, 25);
    return () => clearTimeout(timer);
  };
  let asked = 0;
  const really = w.deps.stopRun;
  w.deps.stopRun = async (run, sentence) => {
    asked += 1;
    if (asked === 1) await new Promise<never>(() => {});
    await really(run, sentence);
  };
  await w.add('builder', 3.1);
  const money = new MoneyService(w.deps);
  await money.tick();
  expect(asked).toBe(1);
  await elapse(w, 4 * 60_000, () => money.tick());
  await money.tick();
  expect(asked).toBe(1);
  expect((await w.r.run())?.state).toBe('active');
  await elapse(w, 90_000, () => money.tick());
  await money.tick();
  expect(asked).toBe(2);
  expect((await w.r.run())?.state).not.toBe('active');
});
