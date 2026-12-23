import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { render, runAsync } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import type { AnalyticsResponse } from '../../../contract/index.ts';
import type { AnalyticsRequest } from '../../../app/features/analytics/analytics-custom-query.tsx';
import { readAnalyticsWindow } from '../../../app/features/analytics/analytics-overview-load.ts';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { AnalyticsQueryPage } from '../../../app/features/analytics/analytics-query-page.tsx';
import { recountLine } from '../../../app/features/analytics/recount-words.ts';
import { aggregateResponse, group } from './support/analytics-query-fixtures.ts';
import { rawResponse, rawRow } from './support/analytics-rows.ts';
import { fakeClient } from './support/client.ts';
import { ownDomAtAppOrigin } from './support/dom.ts';
import { startClosed } from './support/folds.ts';
import { daemonConnection } from './support/shell.ts';

const daemonA = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'token-a' });
const NOW = () => new Date('2026-12-22T12:00:00Z');
const DAYS = ['2026-12-21', '2026-12-22'];

/** An answer that says how many of the matched sessions are still counted the old way. */
const withOldWay = (response: AnalyticsResponse, countedOldWay: number | undefined): AnalyticsResponse =>
  countedOldWay === undefined
    ? response
    : ({ ...response, scope: { ...response.scope, countedOldWay } } as AnalyticsResponse);
const old = (id: string, day: string) => rawRow({ id, day, countedOldWay: true });

describe('the words', () => {
  it('names the number, says the old figures are in the totals and are too high, and is gone at 0', () => {
    expect(recountLine([120])).toBe(
      '120 sessions are not counted again yet. Their old figures, about 1.8 times too high for Claude, are in these numbers.',
    );
    expect(recountLine([1])).toBe(
      '1 session is not counted again yet. Its old figure, about 1.8 times too high for Claude, is in these numbers.',
    );
    expect(recountLine([0])).toBeNull();
    expect(recountLine([0, 0])).toBeNull();
  });

  it('adds the machines up, and an older daemon is "not reported", never 0', () => {
    expect(recountLine([2, 3])).toContain('5 sessions are not counted again yet');
    expect(recountLine([2, undefined])).toContain('At least 2 sessions are not counted again yet');
    expect(recountLine([undefined])).toBeNull();
    expect(recountLine([0, undefined])).toBeNull();
    expect(recountLine([])).toBeNull();
  });
});

describe('reading the count of a window', () => {
  it('counts the flagged rows of the WINDOW, not of the whole month the read covers', async () => {
    const rows = [
      old('a', '2026-12-22'),
      old('b', '2026-12-21'),
      old('before', '2026-12-05'),
      rawRow({ id: 'c', day: '2026-12-22' }),
    ];
    const read = await readAnalyticsWindow(async query => withOldWay(rawResponse(rows, query), 3), DAYS);
    expect(read.countedOldWay).toBe(2);
  });

  it('is absent, not 0, when the daemon does not say', async () => {
    const read = await readAnalyticsWindow(
      async query => rawResponse([rawRow({ id: 'a', day: '2026-12-22' })], query),
      DAYS,
    );
    expect(read.countedOldWay).toBeUndefined();
  });

  it('uses each day’s own count when the month was too long to list', async () => {
    const read = await readAnalyticsWindow(async query => {
      if (query.startsWith('sum by (day)'))
        return aggregateResponse(query, [group({ day: '2026-12-22' })], { groupBy: ['day'], metric: 'cost_usd' });
      if (query.includes('-*')) return withOldWay(rawResponse([], query, true), 9);
      return withOldWay(
        rawResponse([old('x', query.includes('22') ? '2026-12-22' : '2026-12-21')], query),
        query.includes('22') ? 4 : 1,
      );
    }, DAYS);
    expect(read.countedOldWay).toBe(5);
  });
});

describe('the pages', () => {
  const renderers: ReactTestRenderer[] = [];
  beforeEach(ownDomAtAppOrigin);
  startClosed();
  afterEach(() => {
    act(() => {
      for (const renderer of renderers) renderer.unmount();
    });
    renderers.length = 0;
  });
  const mount = (element: ReactElement): ReactTestRenderer => {
    const renderer = render(element);
    renderers.push(renderer);
    return renderer;
  };
  const pass = async (): Promise<void> => {
    for (let index = 0; index < 4; index += 1) await runAsync(async () => await Promise.resolve());
  };
  const textOf = (node: unknown): string => {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (node !== null && typeof node === 'object' && 'children' in node)
      return textOf((node as { children: unknown }).children);
    return '';
  };
  const overview = (oldWay: number | undefined) => {
    const request: AnalyticsRequest = async (_daemon, query) =>
      withOldWay(
        rawResponse([...(oldWay ? [old('a', '2026-12-22')] : []), rawRow({ id: 'b', day: '2026-12-22' })], query),
        oldWay,
      );
    return mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio' }]}
        requestAnalytics={request}
        now={NOW}
      />,
    );
  };

  it('shows one line on the overview, from the answer of the asked period', async () => {
    const renderer = overview(7);
    await pass();
    const lines = renderer.root.findAll(node => node.props['data-analytics-recount'] !== undefined);
    expect(lines.length).toBe(1);
    expect(textOf(lines[0])).toContain('1 session is not counted again yet');
  });

  it('shows nothing at 0, and nothing from a daemon that does not say', async () => {
    for (const said of [0, undefined]) {
      const renderer = overview(said);
      await pass();
      expect(renderer.root.findAll(node => node.props['data-analytics-recount'] !== undefined).length).toBe(0);
    }
  });

  it('shows the same line under a query answer', async () => {
    const renderer = mount(
      <AnalyticsQueryPage
        connection={daemonA}
        client={fakeClient({})}
        now={NOW}
        requestAnalytics={async () =>
          aggregateResponse('', [group({ model: 'm' })], { groupBy: ['model'], metric: 'cost_usd' })
        }
        requestRun={async query => ({
          response: withOldWay(
            aggregateResponse(query ?? '', [group({ model: 'm' })], { groupBy: ['model'], metric: 'cost_usd' }),
            12,
          ),
          failed: [],
          daemonOf: () => 'daemon-a',
        })}
      />,
    );
    await runAsync(async () => {
      renderer.root.findAllByType('form')[0]!.props.onSubmit({ preventDefault() {} });
      await Promise.resolve();
    });
    await pass();
    expect(textOf(renderer.toJSON())).toContain('12 sessions are not counted again yet');
  });
});
