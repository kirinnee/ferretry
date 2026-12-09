import { describe, expect, test } from 'bun:test';
import { LoopRunsPage } from '../../../app/views/loop-runs-page.tsx';
import { paramsOf, queryOf, Refused, runRow } from '../../support/app-fixtures.ts';
import { draw, runtimeFor } from '../../support/app-harness.tsx';

const NOW = () => Date.parse('2026-12-09T20:00:00.000Z');
const LONG = Array.from({ length: 9 }, (_, n) => `line ${String(n + 1)}`).join('\n');

describe('a loop’s runs', () => {
  test('each run: outcome, round and trigger, when, spend; a report is read when opened', async () => {
    const { runtime, calls } = runtimeFor({
      'GET /v1/loops/:loopId/runs': { rows: [runRow(), runRow({ runId: 'L1:r2', round: 2 })], nextCursor: null },
      'GET /v1/loops/:loopId/runs/:runId': (init: Record<string, unknown> | undefined) =>
        runRow({ report: paramsOf(init).runId === 'L1:r1' ? LONG : null }),
    });
    const page = draw(<LoopRunsPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Round 2 · pr:2871');
    expect(page.text()).toContain('Changed something');
    expect(page.text()).toContain('$0.40');
    // nothing about a report has been asked yet
    expect(calls.some(call => call.route.endsWith('/:runId'))).toBe(false);
    const first = page.r.root.findAll(
      node => node.type === 'button' && JSON.stringify(node.props.children) === '"Show report"',
    )[0];
    expect(first).toBeDefined();
    await page.press('Show report');
    await page.until('line 6');
    expect(page.text()).not.toContain('line 7');
    await page.press('Show all');
    await page.until('line 9');
  });

  test('a run with no report, and a report that cannot be read', async () => {
    const none = runtimeFor({
      'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
      'GET /v1/loops/:loopId/runs/:runId': runRow({ report: null }),
    });
    const page = draw(<LoopRunsPage runtime={none.runtime} id="L1" now={NOW} />);
    await page.until('Round 1');
    await page.press('Show report');
    await page.until('This run has no report.');
    const bad = runtimeFor({
      'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
      'GET /v1/loops/:loopId/runs/:runId': new Refused(503, 'report busy'),
    });
    const failed = draw(<LoopRunsPage runtime={bad.runtime} id="L1" now={NOW} />);
    await failed.until('Round 1');
    await failed.press('Show report');
    await failed.until('report busy');
  });

  test('a short report has no "Show all"', async () => {
    const { runtime } = runtimeFor({
      'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
      'GET /v1/loops/:loopId/runs/:runId': runRow({ report: 'all good' }),
    });
    const page = draw(<LoopRunsPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Round 1');
    await page.press('Show report');
    await page.until('all good');
    expect(() => page.button('Show all')).toThrow();
  });

  test('older runs page in; loading, empty and error states', async () => {
    const { runtime } = runtimeFor({
      'GET /v1/loops/:loopId/runs': (init: Record<string, unknown> | undefined) =>
        queryOf(init).cursor === undefined
          ? { rows: [runRow()], nextCursor: '1' }
          : { rows: [runRow({ runId: 'L1:r5', round: 9 })], nextCursor: null },
    });
    const page = draw(<LoopRunsPage runtime={runtime} id="L1" now={NOW} />);
    expect(page.text()).toContain('Loading runs…');
    await page.until('Round 1');
    await page.press('Older runs');
    await page.until('Round 9');
    expect(() => page.button('Older runs')).toThrow();
    // a second page of older runs keeps the first
    const three = runtimeFor({
      'GET /v1/loops/:loopId/runs': (init: Record<string, unknown> | undefined) => {
        const cursor = queryOf(init).cursor;
        return cursor === undefined
          ? { rows: [runRow()], nextCursor: '1' }
          : cursor === '1'
            ? { rows: [runRow({ runId: 'L1:r2', round: 2 })], nextCursor: '2' }
            : { rows: [runRow({ runId: 'L1:r3', round: 3 })], nextCursor: null };
      },
    });
    const more = draw(<LoopRunsPage runtime={three.runtime} id="L1" now={NOW} />);
    await more.until('Round 1');
    await more.press('Older runs');
    await more.until('Round 2');
    await more.press('Older runs');
    await more.until('Round 3');
    expect(more.text()).toContain('Round 2');
    const empty = runtimeFor({ 'GET /v1/loops/:loopId/runs': { rows: [], nextCursor: null } });
    await draw(<LoopRunsPage runtime={empty.runtime} id="L1" now={NOW} />).until('No runs yet.');
    const failing = runtimeFor({ 'GET /v1/loops/:loopId/runs': new Refused(503, 'busy') });
    await draw(<LoopRunsPage runtime={failing.runtime} id="L1" now={NOW} />).until('busy');
  });

  test('a failed older page changes nothing', async () => {
    const { runtime } = runtimeFor({
      'GET /v1/loops/:loopId/runs': (init: Record<string, unknown> | undefined) =>
        queryOf(init).cursor === undefined ? { rows: [runRow()], nextCursor: '1' } : new Refused(503, 'busy'),
    });
    const page = draw(<LoopRunsPage runtime={runtime} id="L1" now={NOW} />);
    await page.until('Round 1');
    await page.press('Older runs');
    await page.settle();
    expect(page.text()).toContain('Round 1');
  });
});
