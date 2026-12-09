import { describe, expect, test } from 'bun:test';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import { loopsRuntimeOf } from '../../../app/lib/loops-runtime.ts';
import { LoopsPage } from '../../../app/views/loops-page.tsx';
import { listAnswer, loopRow, queryOf, Refused, summary } from '../../support/app-fixtures.ts';
import { deferred, draw, runtimeFor } from '../../support/app-harness.tsx';

const NOW = () => Date.parse('2026-12-09T20:00:00.000Z');

describe('the list', () => {
  test('ACCEPTANCE: the first screen is ONE request', async () => {
    const { runtime, calls } = runtimeFor({ 'GET /v1/loops': listAnswer() });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    expect(calls.map(call => call.route)).toEqual(['GET /v1/loops']);
  });

  test('a row: title, state chip, today’s runs and spend, the last outcome', async () => {
    const { runtime } = runtimeFor({ 'GET /v1/loops': listAnswer() });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    expect(page.text()).toContain('On');
    expect(page.text()).toContain('Today 3 of 8 runs · $1.20');
    expect(page.text()).toContain('Changed something');
    expect(page.text()).toContain('Limits · Unfiled');
  });

  test('says "Loading loops…" first, and an empty list explains what a loop is', async () => {
    const wait = deferred<unknown>();
    const { runtime } = runtimeFor({ 'GET /v1/loops': () => wait.promise });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    expect(page.text()).toContain('Loading loops…');
    wait.resolve(listAnswer({ rows: [], summaries: {} }));
    await page.until('No loops yet');
  });

  test('a read that failed says so and can be asked again', async () => {
    let fail = true;
    const { runtime, calls } = runtimeFor({
      'GET /v1/loops': () => (fail ? new Refused(503, 'The machine is busy.') : listAnswer()),
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('The machine is busy.');
    fail = false;
    await page.press('Try again');
    await page.until('Review rounds');
    expect(calls).toHaveLength(2);
    // a refusal that never reached the machine
    const none = runtimeFor({ 'GET /v1/loops': new Error('x') });
    const offline = draw(<LoopsPage runtime={none.runtime} now={NOW} />);
    await offline.until('Could not reach this machine.');
  });

  test('the brake is shown when it is pulled', async () => {
    const { runtime } = runtimeFor({
      'GET /v1/loops': listAnswer({ halted: { at: Date.parse('2026-12-09T14:00:00.000Z'), by: 'owner' } }),
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Every loop is halted since');
    expect(page.text()).toContain('Nothing new starts.');
  });

  test('one limits link per project on the list; the default project when there are no loops', async () => {
    const other = '7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10';
    const { runtime } = runtimeFor({
      'GET /v1/loops': listAnswer({
        rows: [loopRow(), loopRow({ id: 'L2', slug: 'b', project: other }, { project: other })],
        summaries: { L1: summary(), L2: summary() },
      }),
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Limits · 7b1f6a52');
    const empty = runtimeFor({ 'GET /v1/loops': listAnswer({ rows: [], summaries: {} }) });
    const bare = draw(<LoopsPage runtime={empty.runtime} now={NOW} />);
    await bare.until('Limits · Unfiled');
  });

  test('"Show more" appends the next page, and the button goes when there is none', async () => {
    const second = loopRow({ id: 'L2', slug: 'second', title: 'Second loop' }, { title: 'Second loop' });
    const { runtime, calls } = runtimeFor({
      'GET /v1/loops': (init: Record<string, unknown> | undefined) =>
        queryOf(init).cursor === undefined
          ? listAnswer({ nextCursor: '1' })
          : listAnswer({ rows: [second], summaries: { L2: summary() }, nextCursor: null }),
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    await page.press('Show more');
    await page.until('Second loop');
    expect(page.text()).toContain('Review rounds');
    expect(() => page.button('Show more')).toThrow();
    expect(calls).toHaveLength(2);
  });

  test('"Show more" twice keeps both extra pages', async () => {
    const rowOf = (n: number) =>
      loopRow(
        { id: `L${String(n)}`, slug: `s${String(n)}`, title: `Loop ${String(n)}` },
        { title: `Loop ${String(n)}` },
      );
    const { runtime } = runtimeFor({
      'GET /v1/loops': (init: Record<string, unknown> | undefined) => {
        const cursor = queryOf(init).cursor;
        return cursor === undefined
          ? listAnswer({ nextCursor: '1' })
          : cursor === '1'
            ? listAnswer({ rows: [rowOf(2)], summaries: { L2: summary() }, nextCursor: '2' })
            : listAnswer({ rows: [rowOf(3)], summaries: { L3: summary() }, nextCursor: null });
      },
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    await page.press('Show more');
    await page.until('Loop 2');
    await page.press('Show more');
    await page.until('Loop 3');
    expect(page.text()).toContain('Loop 2');
  });

  test('a failed "Show more" changes nothing', async () => {
    const { runtime } = runtimeFor({
      'GET /v1/loops': (init: Record<string, unknown> | undefined) =>
        queryOf(init).cursor === undefined ? listAnswer({ nextCursor: '1' }) : new Refused(503, 'busy'),
    });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    await page.press('Show more');
    await page.settle();
    expect(page.text()).toContain('Review rounds');
  });

  test('"New loop" goes to the template picker', async () => {
    const { runtime } = runtimeFor({ 'GET /v1/loops': listAnswer() });
    const page = draw(<LoopsPage runtime={runtime} now={NOW} />);
    await page.until('Review rounds');
    await page.press('New loop');
  });
});

describe('painted from the device first', () => {
  test('what was held is drawn at once ("Updating…") while the machine is asked, and a failed ask keeps it', async () => {
    const store = memoryHeldStore();
    let phase: 'first' | 'hang' | 'fail' = 'first';
    const never = new Promise<never>(() => undefined);
    const client = {
      call: async () => undefined,
      heldStore: store,
      keeps: () => true,
      conditional: async () => {
        if (phase === 'first') return { status: 200, etag: 'e', body: listAnswer() };
        if (phase === 'hang') return await never;
        throw new Refused(0, 'offline');
      },
    };
    const make = () => loopsRuntimeOf(client as never);
    const warm = draw(<LoopsPage runtime={make()} now={NOW} />);
    await warm.until('Review rounds');
    phase = 'hang';
    const cold = draw(<LoopsPage runtime={make()} now={NOW} />);
    await cold.until('Updating…');
    expect(cold.text()).toContain('Review rounds');
    phase = 'fail';
    const failed = draw(<LoopsPage runtime={make()} now={NOW} />);
    await failed.until('Showing the last copy on this device');
    expect(failed.text()).toContain('Review rounds');
  });
});
