import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { render, runAsync } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import type { AnalyticsResponse } from '../../../contract/index.ts';
import type { AnalyticsRequest } from '../../../app/features/analytics/analytics-custom-query.tsx';
import { readAnalyticsWindow } from '../../../app/features/analytics/analytics-overview-load.ts';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { AnalyticsQueryPage } from '../../../app/features/analytics/analytics-query-page.tsx';
import {
  atLeastLine,
  keepsOldPriceLine,
  notesSummary,
  recountLine,
} from '../../../app/features/analytics/recount-words.ts';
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
/** The same answer, saying how many of the matched sessions keep their old price. */
const keeping = (response: AnalyticsResponse, keepsOldPrice: number): AnalyticsResponse =>
  ({ ...response, scope: { ...response.scope, keepsOldPrice } }) as AnalyticsResponse;
const old = (id: string, day: string) => rawRow({ id, day, countedOldWay: true });

describe('the words', () => {
  it('names the number, says the old figures are in the totals and are too high, and is gone at 0', () => {
    expect(recountLine([120])).toBe(
      '120 sessions are not counted again yet: their old numbers are in here and are too high for Claude.',
    );
    expect(recountLine([1])).toBe(
      '1 session is not counted again yet: its old number is in here and is too high for Claude.',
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

describe('the words about figures that are a floor', () => {
  it('says how many sessions are counted at least, and is gone at 0 or when not reported', () => {
    expect(atLeastLine([3])).toBe('3 sessions are counted at least: part of their figures is not known.');
    expect(atLeastLine([1])).toBe('1 session is counted at least: part of its figures is not known.');
    expect(atLeastLine([0])).toBeNull();
    expect(atLeastLine([undefined])).toBeNull();
    expect(atLeastLine([2, undefined])).toContain('At least 2 sessions are counted at least');
    expect(atLeastLine([2, 4])).toContain('6 sessions are counted at least');
  });
});

describe('the words about a price that is kept', () => {
  it('says how many sessions keep their old price and why, and is gone at 0 or when not reported', () => {
    expect(keepsOldPriceLine([3])).toBe(
      '3 sessions keep their old price: their conversation cannot be read, or the model has no price now.',
    );
    expect(keepsOldPriceLine([1])).toBe(
      '1 session keeps its old price: its conversation cannot be read, or the model has no price now.',
    );
    expect(keepsOldPriceLine([0])).toBeNull();
    expect(keepsOldPriceLine([undefined])).toBeNull();
    expect(keepsOldPriceLine([2, undefined])).toContain('At least 2 sessions keep their old price');
    expect(keepsOldPriceLine([2, 4])).toContain('6 sessions keep their old price');
  });

  it('puts the counts in the heading of the closed fold, short, and has none when there is nothing to say', () => {
    expect(notesSummary({ recount: [2], keeps: [3], floor: [4], justEnded: 1 })).toBe(
      '2 not counted again yet · 3 keep an old price · 4 counted at least · 1 just ended',
    );
    expect(notesSummary({ recount: [0], keeps: [1], floor: [0], justEnded: 0 })).toBe('1 keeps an old price');
    expect(notesSummary({ recount: [2, undefined], keeps: [], floor: [], justEnded: 0 })).toBe(
      'At least 2 not counted again yet',
    );
    expect(notesSummary({ recount: [0], keeps: [undefined], floor: [undefined], justEnded: 0 })).toBeNull();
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

  it('counts the sessions that hold a floor the same way: the flagged rows of the window, a day’s own count', async () => {
    const floor = (id: string, day: string) => rawRow({ id, day, atLeast: true });
    const rows = [floor('f1', '2026-12-22'), floor('f2', '2026-12-03'), rawRow({ id: 'x', day: '2026-12-22' })];
    const month = await readAnalyticsWindow(
      async query => ({ ...rawResponse(rows, query), scope: { ...rawResponse(rows, query).scope, atLeast: 2 } }),
      DAYS,
    );
    expect(month.atLeast).toBe(1);
    const days = await readAnalyticsWindow(async query => {
      if (query.startsWith('sum by (day)'))
        return aggregateResponse(query, [group({ day: '2026-12-22' })], { groupBy: ['day'], metric: 'cost_usd' });
      const base = rawResponse([], query, query.includes('-*'));
      return { ...base, scope: { ...base.scope, atLeast: query.includes('-*') ? 9 : 2 } };
    }, DAYS);
    expect(days.atLeast).toBe(4);
    expect((await readAnalyticsWindow(async query => rawResponse(rows, query), DAYS)).atLeast).toBeUndefined();
  });

  it('counts the sessions that keep their price the same way, apart from the others', async () => {
    const kept = (id: string, day: string) => rawRow({ id, day, keepsOldPrice: true });
    const rows = [kept('k1', '2026-12-22'), kept('k2', '2026-12-04'), old('o', '2026-12-21')];
    const read = await readAnalyticsWindow(
      async query => ({
        ...rawResponse(rows, query),
        scope: { ...rawResponse(rows, query).scope, countedOldWay: 1, keepsOldPrice: 2 },
      }),
      DAYS,
    );
    expect(read.keepsOldPrice).toBe(1);
    expect(read.countedOldWay).toBe(1);
    const silent = await readAnalyticsWindow(async query => rawResponse(rows, query), DAYS);
    expect(silent.keepsOldPrice).toBeUndefined();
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
  const overview = (oldWay: number | undefined, keeps?: number) => {
    const request: AnalyticsRequest = async (_daemon, query) => {
      const response = withOldWay(
        rawResponse(
          [
            ...(oldWay ? [old('a', '2026-12-22')] : []),
            ...(keeps ? [rawRow({ id: 'k', day: '2026-12-22', keepsOldPrice: true })] : []),
            rawRow({ id: 'b', day: '2026-12-22' }),
          ],
          query,
        ),
        oldWay,
      );
      return keeps === undefined
        ? response
        : ({ ...response, scope: { ...response.scope, keepsOldPrice: keeps } } as AnalyticsResponse);
    };
    return mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio' }]}
        requestAnalytics={request}
        now={NOW}
      />,
    );
  };
  const openAll = async (renderer: ReactTestRenderer): Promise<void> => {
    const button = renderer.root.findAll(
      node => node.type === 'button' && node.props['data-fold-open-all'] !== undefined,
    )[0];
    await runAsync(async () => {
      button!.props.onClick();
      await Promise.resolve();
    });
    await pass();
  };
  const noted = (renderer: ReactTestRenderer, key: string) =>
    renderer.root.findAll(node => node.props[`data-analytics-${key}`] !== undefined);

  it('keeps the notes in ONE fold, closed at the start with the counts in its heading, and nothing mounted inside', async () => {
    const renderer = overview(7, 3);
    await pass();
    const fold = renderer.root.findAll(node => node.props['data-fold'] === 'about-numbers');
    expect(fold.length).toBeGreaterThan(0);
    const said = textOf(renderer.toJSON());
    expect(said).toContain('About these numbers');
    expect(said).toContain('1 not counted again yet · 1 keeps an old price');
    expect(noted(renderer, 'recount').length).toBe(0);
    expect(noted(renderer, 'keeps-old-price').length).toBe(0);
  });

  it('shows each note once its fold is open, from the answer of the asked period', async () => {
    const renderer = overview(7, 3);
    await pass();
    await openAll(renderer);
    expect(noted(renderer, 'recount').length).toBe(1);
    expect(textOf(noted(renderer, 'recount')[0])).toContain('1 session is not counted again yet');
    expect(noted(renderer, 'keeps-old-price').length).toBe(1);
    expect(textOf(noted(renderer, 'keeps-old-price')[0])).toContain('1 session keeps its old price');
  });

  it('says "at least" before the cost, and in the row of a top session whose figures are a floor, and has a note', async () => {
    const request: AnalyticsRequest = async (_daemon, query) => {
      const response = rawResponse(
        [
          rawRow({ id: 'f', day: '2026-12-22', atLeast: true, label: 'Floor ferret' }),
          rawRow({ id: 'x', day: '2026-12-22', label: 'Exact one' }),
        ],
        query,
      );
      return { ...response, scope: { ...response.scope, atLeast: 1 } } as AnalyticsResponse;
    };
    const renderer = mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio' }]}
        requestAnalytics={request}
        now={NOW}
      />,
    );
    await pass();
    await openAll(renderer);
    const cost = renderer.root.findAll(node => node.props['data-analytics-figure'] === 'Equivalent API cost')[0]!;
    expect(textOf(cost)).toContain('at least $2.00');
    expect(textOf(noted(renderer, 'at-least')[0])).toContain('1 session is counted at least');
    const rows = renderer.root.findAll(node => node.props['data-top-session'] !== undefined);
    const text = (id: string) => textOf(rows.find(row => row.props['data-top-session'] === id));
    expect(text('f')).toContain('at least ');
    expect(text('x')).not.toContain('at least ');
  });

  it('has no "at least" on the cost when no session is a floor', async () => {
    const renderer = overview(0);
    await pass();
    const cost = renderer.root.findAll(node => node.props['data-analytics-figure'] === 'Equivalent API cost')[0]!;
    expect(textOf(cost)).not.toContain('at least');
  });

  it('has no fold at 0, and none for a daemon that does not say', async () => {
    for (const said of [0, undefined]) {
      const renderer = overview(said);
      await pass();
      expect(renderer.root.findAll(node => node.props['data-fold'] === 'about-numbers').length).toBe(0);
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
          response: keeping(
            withOldWay(
              aggregateResponse(query ?? '', [group({ model: 'm' })], { groupBy: ['model'], metric: 'cost_usd' }),
              12,
            ),
            4,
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
    expect(textOf(renderer.toJSON())).toContain('4 sessions keep their old price');
  });
});
