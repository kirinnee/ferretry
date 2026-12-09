/** CORE-2b/2c: the loop meter ticks every 10 ms only while work that started in the last BUSY_AGE_MS is in flight, and every 1,000 ms otherwise. Driven clock, counts only. */
import { expect, test } from 'bun:test';
import { BUSY_AGE_MS, createLoopMeter, startLoopTicks } from '../../../host/loop-health.ts';
import { createSliceLog } from '../../../host/pacer.ts';
import { fixedClock } from '../../../testing/clock.ts';

function rig() {
  const driven = fixedClock();
  /** What a held loop looks like to the meter: the monotonic clock runs ahead of the timers by what was "blocked". */
  const skew = { ms: 0 };
  const clock = { ...driven, nowMs: () => driven.nowMs() + skew.ms };
  const lines: string[] = [];
  const slices = createSliceLog({ nowMs: clock.nowMs, onLong: line => lines.push(line), onBusy: () => ticks.wake() });
  const meter = createLoopMeter({ nowMs: clock.nowMs });
  const lags: number[] = [];
  let covered = false;
  meter.observe(lagMs => {
    lags.push(lagMs);
    covered = slices.tick(lagMs) === 'covered';
  });
  const ticks = startLoopTicks({
    meter,
    every: (ms, fn) => driven.every(ms, fn),
    busy: () => slices.working(BUSY_AGE_MS),
  });
  /** How many ticks the meter hears while the clock moves `ms`. */
  const heardIn = async (ms: number): Promise<number> => {
    const before = lags.length;
    await driven.advance(ms);
    return lags.length - before;
  };
  return { driven, clock, skew, slices, meter, lines, lags, ticks, heardIn, covered: () => covered };
}

test('idle: one tick per 1,000 ms; a route starts: one per 10 ms within a tick; it ends: back to one per 1,000 ms', async () => {
  const { slices, lags, heardIn, ticks } = rig();
  expect(await heardIn(10_000)).toBe(10);

  let finish: () => void = () => {};
  const before = lags.length;
  const route = slices.route('GET /v1/x', () => new Promise<void>(resolve => (finish = resolve)));
  // The edge itself ticks once, and the next period is 10 ms.
  expect(lags.length - before).toBe(1);
  expect(await heardIn(100)).toBe(10);

  finish();
  await route;
  // One more fast tick notices the work is over; after that it is 1,000 ms again.
  await heardIn(10);
  expect(await heardIn(10_000)).toBe(10);
  ticks.stop();
});

test('a job that never settles is fast for BUSY_AGE_MS and one tick, then ticks are 1,000 ms apart', async () => {
  const { slices, heardIn, ticks } = rig();
  slices.job('board-github-watch', () => new Promise<void>(() => {}));
  await heardIn(BUSY_AGE_MS + 10);
  expect(slices.inFlight()).toBe(1);
  expect(await heardIn(10_000)).toBe(10);
  ticks.stop();
});

test('a route that never settles is open, then a second route starts: 10 ms again within one tick', async () => {
  const { slices, lags, heardIn, ticks } = rig();
  slices.route('POST /v1/agent/tools', () => new Promise<void>(() => {}));
  await heardIn(BUSY_AGE_MS + 10);
  expect(await heardIn(1_000)).toBe(1);

  let finish: () => void = () => {};
  const before = lags.length;
  const second = slices.route('GET /v1/y', () => new Promise<void>(resolve => (finish = resolve)));
  // The start wakes the slow meter even though a parked wait is already open.
  expect(lags.length - before).toBe(1);
  expect(await heardIn(100)).toBe(10);
  finish();
  await second;
  await heardIn(BUSY_AGE_MS + 10);
  expect(await heardIn(1_000)).toBe(1);
  ticks.stop();
});

test('a job in flight counts the same as a route', async () => {
  const { slices, heardIn, ticks } = rig();
  let finish: () => void = () => {};
  const job = slices.job('index', () => new Promise<void>(resolve => (finish = resolve)));
  await heardIn(10);
  expect(await heardIn(100)).toBe(10);
  finish();
  await job;
  await heardIn(10);
  expect(await heardIn(1_000)).toBe(1);
  ticks.stop();
});

test('two overlapping runs keep it fast until the last one ends', async () => {
  const { slices, heardIn, ticks } = rig();
  const finish: (() => void)[] = [];
  const first = slices.route('GET /a', () => new Promise<void>(resolve => finish.push(resolve)));
  const second = slices.route('GET /b', () => new Promise<void>(resolve => finish.push(resolve)));
  finish[0]?.();
  await first;
  await heardIn(10);
  expect(await heardIn(100)).toBe(10);
  finish[1]?.();
  await second;
  await heardIn(10);
  expect(await heardIn(1_000)).toBe(1);
  ticks.stop();
});

test('a synchronous slice that throws is not left in flight', async () => {
  const { slices, ticks } = rig();
  expect(() =>
    slices.route('GET /boom', () => {
      throw new Error('x');
    }),
  ).toThrow('x');
  expect(slices.inFlight()).toBe(0);
  ticks.stop();
});

test('a stall while idle still shows, judged against the 1,000 ms interval in force', async () => {
  const { driven, skew, meter, ticks } = rig();
  await driven.advance(1_000);
  // The loop is held for 400 ms: the tick that was due is 400 ms late.
  skew.ms += 400;
  await driven.advance(1_000);
  expect(meter.view().maxLagMs).toBeGreaterThanOrEqual(300);
  expect(meter.view().stalls).toBeGreaterThanOrEqual(1);
  ticks.stop();
});

test('a 150 ms route slice is still logged with its route and covers the late tick, from an idle start', async () => {
  const { skew, slices, lines, meter, heardIn, ticks } = rig();
  await heardIn(1_100);
  slices.route('POST /v1/x', () => {
    // the handler's synchronous part holds the loop for 150 ms
    skew.ms += 150;
  });
  await heardIn(10);
  expect(lines).toEqual(['slice=150ms route=POST /v1/x']);
  expect(meter.view().stalls).toBe(1);
  ticks.stop();
});
