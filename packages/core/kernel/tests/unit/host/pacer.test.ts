/** CORE-2: the Pacer holds background work to its share, and the slice log names who held the loop. Counts only, never timings. */
import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import type { SliceRecord } from '../../../contract/pacer.ts';
import { Dispatcher, type MountedRoute, type Owner } from '../../../host/dispatch.ts';
import { JobRunner } from '../../../host/jobs.ts';
import { createLoopMeter, LAG_WINDOW } from '../../../host/loop-health.ts';
import { createPacer, createSliceLog, describeSlice } from '../../../host/pacer.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { jsonResponse } from '../../../contract/http.ts';
import type { PluginId } from '../../../contract/ids.ts';
import { recordingAdmission, request, silentLog } from './fixtures.ts';

const flush = async (): Promise<void> => {
  for (let round = 0; round < 20; round += 1) await new Promise(resolve => setImmediate(resolve));
};

const job = (took: number): SliceRecord => ({ job: 'index', took: milliseconds(took), attribution: 'job' });

describe('the Pacer', () => {
  test('a job that always asks and runs 2 s each time holds 20 % of ten seconds', () => {
    let now = 0;
    const pacer = createPacer({ nowMs: () => now });
    let busy = 0;
    while (now < 10_000) {
      const grant = pacer.ask({ job: 'index' });
      if (grant.run) {
        now += 2_000;
        busy += 2_000;
        pacer.done(job(2_000));
      } else now += grant.wait;
    }
    expect(busy / 10_000).toBeLessThanOrEqual(0.2);
    expect(busy).toBe(2_000);
  });

  test('a refused ask says how long to wait, and the first ask of a quiet pacer runs', () => {
    let now = 5_000;
    const pacer = createPacer({ nowMs: () => now, share: 0.5 });
    expect(pacer.ask({ job: 'a' })).toEqual({ run: true });
    now += 100;
    pacer.done(job(100));
    expect(pacer.ask({ job: 'b' })).toEqual({ run: false, wait: milliseconds(100) });
    now += 100;
    expect(pacer.ask({ job: 'b' })).toEqual({ run: true });
  });

  test('a route slice or an unattributed one is never charged', () => {
    const pacer = createPacer({ nowMs: () => 0 });
    pacer.done({ route: 'GET /x', took: milliseconds(900), attribution: 'route' });
    pacer.done({ took: milliseconds(900), attribution: 'unattributed' });
    expect(pacer.ask({ job: 'a' })).toEqual({ run: true });
  });

  test('a share outside (0, 1] is refused', () => {
    expect(() => createPacer({ nowMs: () => 0, share: 0 })).toThrow(RangeError);
    expect(() => createPacer({ nowMs: () => 0, share: 1.5 })).toThrow(RangeError);
  });

  test('the job runner asks before each background run: a 2 s job on a 1 s schedule starts once in ten seconds', async () => {
    const driven = fixedClock();
    let busyMs = 0;
    const clock = { ...driven, nowMs: () => driven.nowMs() + busyMs };
    const pacer = createPacer({ nowMs: () => clock.nowMs() });
    const runner = new JobRunner(clock, silentLog, () => true, { backgroundDelayMs: 0, pacer });
    let starts = 0;
    runner.portFor('usage').add({
      id: 'ingest',
      lane: 'worker',
      schedule: { every: milliseconds(1_000) },
      run: async () => {
        starts += 1;
        busyMs += 2_000;
      },
    });
    runner.start();
    const move = async (ms: number): Promise<void> => {
      await driven.advance(ms);
      await flush();
    };
    for (let step = 0; step < 15; step += 1) await move(500);
    expect(starts).toBe(1);
    // The 2 s run is paid back by 8 s of waiting (the runner's own clock counts the run's time),
    // so the second run comes many seconds after the first, never sooner.
    for (let step = 0; step < 12; step += 1) await move(500);
    expect(starts).toBe(2);
    await runner.stop();
  });

  test('a job held back by the Pacer is still one waiting copy, and stop drops it', async () => {
    const driven = fixedClock();
    let busyMs = 0;
    const clock = { ...driven, nowMs: () => driven.nowMs() + busyMs };
    const runner = new JobRunner(clock, silentLog, () => true, {
      backgroundDelayMs: 0,
      pacer: createPacer({ nowMs: () => clock.nowMs() }),
    });
    const port = runner.portFor('usage');
    let starts = 0;
    port.add({
      id: 'ingest',
      lane: 'worker',
      schedule: { onceAfterStart: true },
      run: async () => {
        starts += 1;
        busyMs += 1_000;
      },
    });
    runner.start();
    for (let turn = 0; turn < 3; turn += 1) {
      await driven.advance(1);
      await flush();
    }
    expect(starts).toBe(1);
    for (let index = 0; index < 5; index += 1) port.kick('ingest');
    await driven.advance(1);
    await flush();
    expect(runner.laneWaiting()).toEqual(['usage/ingest']);
    expect(starts).toBe(1);
    await runner.stop();
    expect(runner.laneWaiting()).toEqual([]);
  });
});

describe('the slice log', () => {
  const hand = () => {
    let at = 0;
    return { now: () => at, spend: (ms: number) => (at += ms) };
  };

  test('a 150 ms route slice logs the route; a 40 ms one logs nothing', () => {
    const clock = hand();
    const lines: string[] = [];
    const log = createSliceLog({ nowMs: clock.now, onLong: line => lines.push(line) });
    expect(log.route('GET /v1/board', () => clock.spend(150))).toBe(150);
    log.route('GET /v1/quick', () => clock.spend(40));
    expect(lines).toEqual(['slice=150ms route=GET /v1/board']);
    expect(log.counters()).toEqual({ longSlices: 1, jobSlices: 0, routeSlices: 1, unattributed: 0, longestMs: 150 });
  });

  test('a job step is logged under its job, and a throwing step still counts and still throws', () => {
    const clock = hand();
    const lines: string[] = [];
    const log = createSliceLog({ nowMs: clock.now, onLong: line => lines.push(line) });
    expect(() =>
      log.job('conversation/index', () => {
        clock.spend(120);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(lines).toEqual(['slice=120ms job=conversation/index']);
    expect(log.counters().jobSlices).toBe(1);
  });

  test('a late tick no timed slice accounts for is unattributed; one a timed slice accounts for is not logged twice', () => {
    const clock = hand();
    const lines: string[] = [];
    const log = createSliceLog({ nowMs: clock.now, onLong: line => lines.push(line) });
    log.tick(60);
    log.tick(180);
    log.route('POST /v1/x', () => clock.spend(150));
    log.tick(150);
    log.tick(150);
    expect(lines).toEqual(['slice=180ms unattributed', 'slice=150ms route=POST /v1/x', 'slice=150ms unattributed']);
    expect(log.counters()).toMatchObject({ longSlices: 3, routeSlices: 1, unattributed: 2, longestMs: 180 });
  });

  test('the line names a job, a route or nothing', () => {
    expect(describeSlice(job(101))).toBe('slice=101ms job=index');
    expect(describeSlice({ took: milliseconds(100), attribution: 'unattributed' })).toBe('slice=100ms unattributed');
    expect(describeSlice({ took: milliseconds(100), attribution: 'route' })).toBe('slice=100ms route=unknown');
  });

  test('the loop meter feeds it: a blocked tick reaches the log as unattributed', () => {
    let now = 0;
    const meter = createLoopMeter({ nowMs: () => now });
    const lines: string[] = [];
    const log = createSliceLog({ nowMs: () => now, onLong: line => lines.push(line) });
    meter.observe(lagMs => log.tick(lagMs));
    now += 10;
    meter.tick();
    now += 10 + 150;
    meter.tick();
    expect(lines).toEqual(['slice=150ms unattributed']);
  });
});

describe('the loop meter reports p99', () => {
  test('is the 99th percentile of the last ticks, 0 before any', () => {
    let now = 0;
    const meter = createLoopMeter({ nowMs: () => now });
    expect(meter.view().p99Ms).toBe(0);
    for (let tick = 0; tick < 98; tick += 1) {
      now += 10;
      meter.tick();
    }
    now += 10 + 40;
    meter.tick();
    now += 10 + 200;
    meter.tick();
    expect(meter.view().p99Ms).toBe(40);
    expect(meter.view().maxLagMs).toBe(200);
  });

  test('forgets what is older than its window', () => {
    let now = 0;
    const meter = createLoopMeter({ nowMs: () => now });
    now += 10 + 500;
    meter.tick();
    for (let tick = 0; tick < LAG_WINDOW; tick += 1) {
      now += 10;
      meter.tick();
    }
    expect(meter.view().p99Ms).toBe(0);
    expect(meter.view().maxLagMs).toBe(500);
  });
});

describe('route attribution in the dispatcher', () => {
  const owner: Owner = { plugin: 'board' as PluginId, title: 'Board', serving: () => ({ kind: 'serving' }) };
  const route = (path: string, handle: MountedRoute['handle']): MountedRoute => ({
    method: 'GET',
    path,
    minimum: 'authenticated',
    caller: 'any',
    audit: { skip: 'test' },
    guard: { none: 'test' },
    owner,
    handle,
  });

  test('a handler whose synchronous part takes 150 ms is logged with its route, an async tail is not counted', async () => {
    let now = 0;
    const lines: string[] = [];
    const slices = createSliceLog({ nowMs: () => now, onLong: line => lines.push(line) });
    const dispatcher = new Dispatcher(
      { admission: () => recordingAdmission(), outputGuard: () => undefined, version: '5.0.0', slices },
      {
        routes: [
          route('/v1/heavy', async () => {
            now += 150;
            await Promise.resolve();
            now += 500;
            return jsonResponse({});
          }),
          route('/v1/light', async () => {
            now += 5;
            return jsonResponse({});
          }),
        ],
        sockets: [],
        memberRoutes: [],
      },
    );
    await dispatcher.dispatch(request('GET', '/v1/heavy'));
    await dispatcher.dispatch(request('GET', '/v1/light'));
    expect(lines).toEqual(['slice=150ms route=GET /v1/heavy']);
  });
});
