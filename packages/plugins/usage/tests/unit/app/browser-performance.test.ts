import { afterEach, expect, test } from 'bun:test';
import {
  observeLongTasks,
  PerformanceRecorder,
  recordingClient,
  renderPwaPerformanceReport,
  routePattern,
} from '../../../app/lib/performance.ts';
import { DaemonCallError, type UsageClient } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';

const Real = globalThis.PerformanceObserver;
afterEach(() => {
  globalThis.PerformanceObserver = Real;
});

function recording() {
  let time = 0;
  const recorder = new PerformanceRecorder({ now: () => time });
  return {
    recorder,
    wait: (ms: number): void => {
      time += ms;
    },
  };
}

test('a call is recorded by its route, its time and its sizes; the caller gets its answer untouched', async () => {
  const { recorder, wait } = recording();
  const client = recordingClient(
    fakeClient({
      'POST /v1/sessions/:id/agenda': () => {
        wait(40);
        return { sessions: [] };
      },
    }),
    recorder,
  );
  const body = { note: 'héllo' };
  expect(await client.call<unknown>('POST /v1/sessions/:id/agenda', { params: { id: 'fy_s_1' }, body })).toEqual({
    sessions: [],
  });
  wait(59_960);
  const [route] = recorder.report(60_000).routes;
  expect(route).toMatchObject({
    route: 'POST /v1/sessions/:id/agenda',
    p95Ms: 40,
    bytesIn: 15,
    bytesOut: 17,
    failed: 0,
  });
});

test('a refusal is an answer, a dead carrier and a 503 are failures, and each reaches the caller', async () => {
  const { recorder, wait } = recording();
  for (const [error, failed] of [
    [new DaemonCallError(403, 'forbidden', 'no'), 0],
    [new Error('the carrier is down'), 1],
    [new DaemonCallError(503, 'busy', 'later'), 2],
  ] as const) {
    const client = recordingClient({ call: () => Promise.reject(error) } as unknown as UsageClient, recorder);
    expect(await client.call('GET /v1/usage').catch((caught: unknown) => caught)).toBe(error);
    wait(1_000);
    expect(recorder.report(60_000).requests.failed).toBe(failed);
  }
});

test('a report names routes, never what people named', () => {
  expect(routePattern('get', '/v1/sessions/fy_s_1/agenda?q=secret')).toBe('GET /v1/sessions/:id/agenda');
  expect(routePattern('GET', '/v1/secrets/deploy')).toBe('GET /v1/secrets/:id');
  expect(routePattern('GET', '/a/b/c/d/e/f/g/h/i')).toBe('GET /a/b/c/d/e/f/g/h/…');
  expect(routePattern('GET', 'http://[')).toBe('GET :unparsed');
});

test('long tasks are counted where the browser reports them, and said to be unreported where it does not', () => {
  const { recorder, wait } = recording();
  globalThis.PerformanceObserver = undefined as never;
  observeLongTasks(recorder)();
  expect(renderPwaPerformanceReport(recorder.report(60_000))).toContain('Long tasks: not reported by this browser');

  let stopped = false;
  let report: (list: { getEntries: () => { startTime: number; duration: number }[] }) => void = () => {};
  globalThis.PerformanceObserver = class {
    static supportedEntryTypes = ['longtask'];
    constructor(heard: typeof report) {
      report = heard;
    }
    observe(): void {}
    disconnect(): void {
      stopped = true;
    }
  } as never;
  const stop = observeLongTasks(recorder);
  report({
    getEntries: () => [
      { startTime: 10, duration: 70 },
      { startTime: 20, duration: 130 },
    ],
  });
  recorder.recordRender('Chat', 12);
  wait(90_000);
  const text = renderPwaPerformanceReport(recorder.report(3_600_000));
  expect(text).toContain('This browser — last 1 h (recorded 1 min 30 s of it)');
  expect(text).toContain('Long tasks (main thread busy ≥ 50 ms): 2, 200 ms in all, longest 130 ms');
  expect(text).toMatch(/Render +Count +p50 +p95 +Max\nChat +1 +12 ms +12 ms +12 ms/u);
  stop();
  expect(stopped).toBe(true);
});

test('the report as text lists the busiest routes and says how many it leaves out', () => {
  const { recorder, wait } = recording();
  for (const [route, bytesIn] of [
    ['GET /a', 900],
    ['GET /a', 900],
    ['GET /b', 5_000_000],
  ] as const)
    recorder.recordRequest({ route, at: 0, durationMs: 5, outcome: 200, bytesIn, bytesOut: 0 });
  wait(60_000);
  const text = renderPwaPerformanceReport(recorder.report(60_000), 1);
  expect(text).toContain('Requests: 3 (3.0/min), 4.8 MB in, 0 B out, 0 failed');
  expect(text).toMatch(/GET \/a +2 +2\.0 +5 ms +5 ms +5 ms +1\.8 KB +0\n… and 1 more route\n/u);
});
