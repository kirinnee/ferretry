import { expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from '../support/money-world.ts';

/**
 * D2. The money lane lets go of a step that does not answer after 15 seconds (`LANE_HOLD_MS`), but the step itself goes on. This row
 * hangs the FIRST step and lets the SECOND one decide beside it: of two starts for the last dollar exactly one may get through, whatever
 * order the late write lands in. The fake clock fires the lane's own timer; time is moved by hand. (The same race for the last RUN of the
 * day is a known open fault, not proved here.)
 */

const settle = async () => {
  for (let times = 0; times < 20; times += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
};

/** The timers of the money service on a clock that only moves when the test says so. */
const clock = () => {
  let now = 0;
  const timers: { at: number; fire: () => void; live: boolean }[] = [];
  return {
    after: (ms: number, fire: () => void) => {
      const timer = { at: now + ms, fire, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    advance: async (ms: number) => {
      now += ms;
      for (const timer of timers)
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.fire();
        }
      await settle();
    },
  };
};

/** A step that does not answer until `release()`. */
const gate = () => {
  let release: () => void = () => {};
  const open = new Promise<void>(resolve => {
    release = resolve;
  });
  return { open, release: () => release() };
};

const settings = (over: { readonly runsPerDay?: number; readonly runUsd?: number }) =>
  effectiveLimits(
    { budget: {}, stop: {} },
    {
      ...DEFAULT_PROJECT_LOOP_SETTINGS,
      run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: over.runUsd ?? DEFAULT_PROJECT_LOOP_SETTINGS.run.usd },
    },
    { ...DEFAULT_MACHINE_LOOP_CEILING, runsPerDay: over.runsPerDay ?? DEFAULT_MACHINE_LOOP_CEILING.runsPerDay },
  );

test('D2: two starts for the last dollar, the first one slow to write: exactly one ferret is admitted', async () => {
  const w = await moneyWorld();
  const time = clock();
  // $3.00 for a run, $2.20 spent by one live builder: one more ferret fits ($2.20 + 2 x $0.30), two do not.
  w.deps.limits = () => settings({ runUsd: 3 });
  await w.add('builder', 2.2);
  const slow = gate();
  let slowed = false;
  const store = new Proxy(w.store, {
    get: (target, property) => {
      const value = Reflect.get(target, property, target) as unknown;
      if (property === 'admit')
        return async (...given: Parameters<typeof target.admit>) => {
          if (!slowed) {
            slowed = true;
            await slow.open;
          }
          return await target.admit(...given);
        };
      return typeof value === 'function' ? (value as (...all: unknown[]) => unknown).bind(target) : value;
    },
  });
  const money = new MoneyService({ ...w.deps, store, after: time.after });
  const run = { task: w.run.task, generation: w.run.generation };
  const aborted = new AbortController();
  const first = money.admit({ ferret: 'first', run, by: 'start', signal: aborted.signal });
  const second = money.admit({ ferret: 'second', run, by: 'start', signal: new AbortController().signal });
  // Ferrets gives a start five seconds; then the lane lets go at fifteen and the second one decides beside the still hanging write.
  await time.advance(5_000);
  aborted.abort();
  await time.advance(11_000);
  slow.release();
  const answers = await Promise.all([first, second]);
  await settle();
  expect(answers.filter(each => each.allow)).toHaveLength(1);
  const held = [await w.store.member('first', run), await w.store.member('second', run)].filter(
    each => each !== undefined,
  );
  expect(held).toHaveLength(1);
});
