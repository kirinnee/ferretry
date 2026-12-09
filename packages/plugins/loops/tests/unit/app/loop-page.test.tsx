import { describe, expect, test } from 'bun:test';
import { LoopPage, entryWords } from '../../../app/views/loop-page.tsx';
import { loopRow, paramsOf, Refused, runRow } from '../../support/app-fixtures.ts';
import { deferred, draw, runtimeFor } from '../../support/app-harness.tsx';

const NOW = () => Date.parse('2026-12-09T20:00:00.000Z');
const SETTINGS = { scope: 'unfiled', file: 'absent', settings: {}, defaults: {}, sentences: [] };

/** A project file with nothing in it reads as the defaults (the daemon fills them); so does the machine's. */
const answers = (over: Record<string, unknown> = {}) => ({
  'GET /v1/loops/:loopId': loopRow(),
  'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
  'GET /v1/loop-settings/:scope': SETTINGS,
  ...over,
});

describe('one loop', () => {
  test('goal, trigger, stop rule, budget bars and the latest runs', async () => {
    const { runtime } = runtimeFor(answers());
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Latest runs');
    await page.until('Round 1 · pr:2871');
    const text = page.text();
    expect(text).toContain('Each PR reaches READY');
    expect(text).toContain('Every weekday at 9:00 AM');
    expect(text).toContain('At most 5 rounds for one trigger');
    expect(text).toContain('Runs today');
    expect(text).toContain('Dollars today');
    expect(text).toContain('All runs and reports');
    for (const label of ['Run now', 'Pause', 'Stop', 'Edit']) expect(page.button(label)).toBeDefined();
    expect(() => page.button('Resume')).toThrow();
  });

  test('loading, then an error with a retry when the loop cannot be read', async () => {
    const wait = deferred<unknown>();
    const first = runtimeFor(answers({ 'GET /v1/loops/:loopId': () => wait.promise }));
    const page = draw(<LoopPage runtime={first.runtime} id="L1" now={NOW} />);
    expect(page.text()).toContain('Loading the loop…');
    wait.resolve(loopRow());
    await page.until('Latest runs');
    const gone = runtimeFor(answers({ 'GET /v1/loops/:loopId': new Refused(404, 'no loop L9', 'not-found') }));
    const missing = draw(<LoopPage runtime={gone.runtime} id="L9" now={NOW} />);
    await missing.until('no loop L9');
    expect(missing.button('Try again')).toBeDefined();
  });

  test('no runs yet, and runs that could not be read', async () => {
    const none = runtimeFor(answers({ 'GET /v1/loops/:loopId/runs': { rows: [], nextCursor: null } }));
    const page = draw(<LoopPage runtime={none.runtime} id="L1" now={NOW} />);
    await page.until('No runs yet.');
    expect(page.text()).not.toContain('All runs and reports');
    const bad = runtimeFor(answers({ 'GET /v1/loops/:loopId/runs': new Refused(503, 'runs are busy') }));
    const failed = draw(<LoopPage runtime={bad.runtime} id="L1" now={NOW} />);
    await failed.until('runs are busy');
  });

  test('limits that could not be read fall back to the defaults, and a halted loop says why', async () => {
    const { runtime } = runtimeFor(
      answers({
        'GET /v1/loops/:loopId': loopRow({ state: 'halted', failClass: 'timeout', failStreak: 2 }),
        'GET /v1/loop-settings/:scope': new Refused(503, 'x'),
      }),
    );
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Halted after 2 runs in a row ended with “timeout”.');
    expect(page.button('Resume')).toBeDefined();
    // and limits the machine answers with something unreadable
    const odd = runtimeFor(answers({ 'GET /v1/loop-settings/:scope': { ...SETTINGS, settings: { run: 'x' } } }));
    const unreadable = draw(<LoopPage runtime={odd.runtime} id="L1" now={NOW} />);
    await unreadable.until('Runs today');
  });

  test('a project answer that works and a machine answer that does not still draws', async () => {
    const { runtime } = runtimeFor(
      answers({
        'GET /v1/loop-settings/:scope': (init: Record<string, unknown> | undefined) =>
          paramsOf(init).scope === 'machine' ? new Refused(503, 'x') : SETTINGS,
      }),
    );
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Runs today');
  });
});

describe('Run now shows at once, then "Sent"', () => {
  test('ACCEPTANCE: the press is answered with "Sending…" BEFORE the daemon answers', async () => {
    const wait = deferred<unknown>();
    const { runtime, calls } = runtimeFor(answers({ 'POST /v1/loops/:loopId/run': () => wait.promise }));
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Latest runs');
    await page.press('Run now');
    expect(page.text()).toContain('Sending…');
    expect(calls.filter(call => call.route.endsWith('/run'))).toHaveLength(1);
    // a second tap while it is in flight is not a second run
    expect(page.button('Run now').props.disabled).toBe(true);
    wait.resolve({ id: 'L1', runId: 'L1:r2' });
    await page.until('Sent');
    expect(calls.filter(call => call.route.endsWith('/run'))).toHaveLength(1);
  });

  test('before the runner exists the screen says so, in the daemon’s words', async () => {
    const { runtime } = runtimeFor(
      answers({ 'POST /v1/loops/:loopId/run': new Refused(501, 'the runner is not built yet', 'not-built') }),
    );
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Latest runs');
    await page.press('Run now');
    await page.until('the runner is not built yet');
    expect(page.button('Run now').props.disabled).toBeFalsy();
  });
});

describe('Pause, Resume and Stop', () => {
  test('a confirmed Pause reads the loop again; a held one waits and shows the banner', async () => {
    let state = 'on';
    const { runtime, calls } = runtimeFor(
      answers({
        'GET /v1/loops/:loopId': () => loopRow({ state }),
        'POST /v1/loops/:loopId/pause': () => {
          state = 'paused';
          return { id: 'L1', slug: 'rounds', outcome: 'applied', sentences: [] };
        },
        'POST /v1/loops/:loopId/stop': { id: 'L1', slug: 'rounds', outcome: 'held', sentences: ['x'] },
      }),
    );
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Latest runs');
    await page.press('Pause');
    await page.until('Resume');
    expect(page.text()).toContain('Paused');
    expect(calls.filter(call => call.route === 'GET /v1/loops/:loopId').length).toBeGreaterThanOrEqual(2);
    await page.press('Stop');
    await page.until('Waits for your OK');
  });

  test('Edit goes to the edit screen without sending anything', async () => {
    const { runtime, calls } = runtimeFor(answers());
    const page = draw(<LoopPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Latest runs');
    await page.press('Edit');
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
  });
});

test('what the outbox says in words', () => {
  const base = { id: 'a', loopId: 'L1', act: 'run' as const, held: false, message: undefined };
  expect(entryWords({ ...base, state: 'sending' })).toBe('Sending…');
  expect(entryWords({ ...base, state: 'sent' })).toBe('Sent');
  expect(entryWords({ ...base, state: 'sent', held: true })).toBe('Waits for your OK');
  expect(entryWords({ ...base, state: 'refused', message: 'no' })).toBe('no');
  expect(entryWords({ ...base, state: 'refused' })).toBe('The machine said no.');
});
