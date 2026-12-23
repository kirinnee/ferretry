import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { render, runAsync } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import type { AnalyticsResponse, AnalyticsRunning } from '../../../contract/index.ts';
import { type AnalyticsAsk, type AnalyticsRequest } from '../../../app/features/analytics/analytics-custom-query.tsx';
import { AnalyticsQueryPage } from '../../../app/features/analytics/analytics-query-page.tsx';
import {
  AnalyticsOverviewPage,
  hasRunning,
  liveFerrets,
  overviewChartPoints,
  overviewChartSeries,
} from '../../../app/features/analytics/analytics-overview-page.tsx';
import { analyticsOverview, overviewRow, overviewWeeks } from '../../../app/features/analytics/analytics-overview.ts';
import { withRunningFallback } from '../../../app/features/analytics/analytics-running-ask.ts';
import {
  runningCounts,
  runningEndingLine,
  runningGapsLine,
  runningNowLine,
  runningNow,
  runningQueryNote,
  runningScopeLine,
} from '../../../app/features/analytics/running-now.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { rawResponse, rawRow } from './support/analytics-rows.ts';
import { aggregateResponse, group } from './support/analytics-query-fixtures.ts';
import { ownDomAtAppOrigin } from './support/dom.ts';
import { fakeClient } from './support/client.ts';
import { startClosed } from './support/folds.ts';
import { daemonConnection } from './support/shell.ts';

const daemonA = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'token-a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', baseUrl: 'https://b.example.test', deviceId: 'token-b' });
const NOW = () => new Date('2026-12-22T12:00:00Z');
const noClient = fakeClient({});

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
const text = (renderer: ReactTestRenderer): string => textOf(renderer.toJSON());
const openAll = async (renderer: ReactTestRenderer): Promise<void> => {
  const button = renderer.root.findAll(
    node => node.type === 'button' && node.props['data-fold-open-all'] !== undefined,
  )[0];
  if (button === undefined) return;
  await runAsync(async () => {
    button.props.onClick();
    await Promise.resolve();
  });
  await pass();
};

const ENDED = rawRow({ id: 'ended', day: '2026-12-22', equivalentApiCostUsdMicros: 4_000_000, tokens: 1_000 });
const LIVE = rawRow({
  id: 'live',
  day: '2026-12-22',
  state: 'running',
  status: 'running',
  completed: false,
  equivalentApiCostUsdMicros: 1_000_000,
  tokens: 500,
  inputTokens: 300,
  outputTokens: 100,
  cachedInputTokens: 100,
  cacheWriteInputTokens: 0,
});
const READ: AnalyticsRunning = { running: 4, counted: 1, partlyRead: 1, notCounted: 1, ending: 1 };

const costOf = (sessions: readonly { state: string }[]) =>
  ({
    sessions: sessions.map(session => ({
      state: session.state,
      status: 'read',
      total: { usdMicros: 1_000_000, calls: 4, unpricedCalls: 0 },
    })),
    coverage: { omitted: 0 },
  }) as never;

describe('the overview model with running rows', () => {
  const machine = { daemonId: 'daemon-a', name: 'studio' };
  const days = ['2026-12-21', '2026-12-22'];

  it('marks a row running only when the daemon said so, and keeps the running part of each bucket apart', () => {
    expect(overviewRow(ENDED, machine).running).toBe(false);
    expect(overviewRow(LIVE, machine).running).toBe(true);
    const overview = analyticsOverview(
      days,
      [ENDED, LIVE].map(row => overviewRow(row, machine)),
    );
    expect(overview.days[1]?.totals.costMicros).toBe(5_000_000);
    expect(overview.days[1]?.live.costMicros).toBe(1_000_000);
    expect(overview.days[1]?.live.sessions).toBe(1);
    expect(overview.days[0]?.live.sessions).toBe(0);
    expect(overview.live.sessions).toBe(1);
    expect(overviewWeeks(overview.days, overview.rows)[0]?.live.costMicros).toBe(1_000_000);
  });

  it('draws the running part last, striped, and takes it off the solid part (cost and token kinds)', () => {
    const rows = [ENDED, LIVE].map(row => overviewRow(row, machine));
    const { days: buckets } = analyticsOverview(days, rows);
    expect(hasRunning(buckets)).toBe(true);
    const cost = overviewChartPoints(buckets, 'cost', 'day')[1]!;
    expect(cost.values).toEqual([4, 1]);
    expect(cost.readout).toContain('$1.00 still running (1 ferret)');
    expect(overviewChartSeries('cost', true).map(series => [series.key, series.striped === true])).toEqual([
      ['cost', false],
      ['running', true],
    ]);
    const tokens = overviewChartPoints(buckets, 'tokens', 'day')[1]!;
    // the four kinds of the ended session, then one running total of 500
    expect(tokens.values.length).toBe(5);
    expect(tokens.values.at(-1)).toBe(500);
    expect(overviewChartSeries('tokens', true).at(-1)?.label).toBe('Still running');
  });

  it('says in the sentence exactly the ferrets that stand in the stripes: a partly read one is drawn as nothing and said as not counted yet', () => {
    const counted = (id: string, day: string, cost: number) =>
      rawRow({
        id,
        day,
        state: 'running',
        status: 'running',
        completed: false,
        equivalentApiCostUsdMicros: cost,
        tokens: cost / 2,
      });
    const partly = rawRow({
      id: 'partly',
      day: '2026-12-22',
      state: 'running',
      status: 'running',
      completed: false,
      equivalentApiCostUsdMicros: null,
      tokens: null,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      cacheWriteInputTokens: null,
      turns: null,
    });
    const rows = [
      ENDED,
      counted('a', '2026-12-22', 3_000_000),
      counted('b', '2026-12-22', 2_000_000),
      counted('c', '2026-12-21', 1_000_000),
      partly,
    ].map(row => overviewRow(row, machine));
    const { days: buckets } = analyticsOverview(days, rows);
    const counts = runningCounts([
      { name: 'studio', running: { running: 6, counted: 3, partlyRead: 1, notCounted: 2, ending: 0 } },
    ]);
    for (const metric of ['cost', 'tokens', 'turns'] as const) {
      const inStripes = buckets.reduce((sum, bucket) => sum + liveFerrets(bucket, metric).known, 0);
      // the sentence's "in the numbers" is the sum of the striped ferrets over all days
      if (metric !== 'turns') expect(inStripes).toBe(counts.counted);
      expect(runningNowLine(undefined, 0, counts)).toContain(`${String(inStripes)} are in the numbers below`);
    }
    // 22 Dec: two ferrets with a part, one not counted yet; 21 Dec: one
    expect(liveFerrets(buckets[1]!, 'cost')).toEqual({ known: 2, unknown: 1 });
    expect(liveFerrets(buckets[0]!, 'cost')).toEqual({ known: 1, unknown: 0 });
    expect(overviewChartPoints(buckets, 'cost', 'day')[1]?.readout).toContain(
      '$5.00 still running (2 ferrets, 1 not counted yet)',
    );
    expect(overviewChartPoints(buckets, 'cost', 'day')[0]?.readout).toContain('$1.00 still running (1 ferret)');
  });

  it('is exactly the old chart when nothing runs', () => {
    const { days: buckets } = analyticsOverview(days, [overviewRow(ENDED, machine)]);
    expect(hasRunning(buckets)).toBe(false);
    expect(overviewChartPoints(buckets, 'cost', 'day')[1]?.values).toEqual([4]);
    expect(overviewChartPoints(buckets, 'tokens', 'day')[1]?.values.length).toBe(4);
    expect(overviewChartSeries('cost', false).length).toBe(1);
    expect(overviewChartPoints(buckets, 'cost', 'day')[1]?.readout).not.toContain('running');
  });
});

describe('the words about running ferrets', () => {
  const cost = (n: number) => costOf(Array.from({ length: n }, () => ({ state: 'working' })));
  const now = (n: number) => runningNow([{ name: 'studio', status: 'answered', cost: cost(n) }]);

  it('adds the machines up and counts "partly read" with "not read" as not counted yet, never 0', () => {
    const counts = runningCounts([
      { name: 'a', running: READ },
      { name: 'b', running: { running: 2, counted: 2, partlyRead: 0, notCounted: 0, ending: 0 } },
    ]);
    expect(counts).toMatchObject({ counting: 2, running: 6, counted: 3, notCounted: 2, ending: 1, plain: [] });
    expect(runningGapsLine(counts)).toBe(
      '2 running ferrets not counted yet · 1 ferret just ended, its figures come with the next read.',
    );
    expect(runningEndingLine(counts)).toBe('1 ferret just ended, its figures come with the next read.');
    expect(
      runningGapsLine(runningCounts([{ name: 'a', running: { ...READ, partlyRead: 0, notCounted: 1, ending: 0 } }])),
    ).toBe('1 running ferret not counted yet.');
    // nothing to say is no line, not "0 not counted"
    const quiet = { ...READ, partlyRead: 0, notCounted: 0, ending: 0 };
    expect(runningGapsLine(runningCounts([{ name: 'a', running: quiet }]))).toBeNull();
    expect(runningEndingLine(runningCounts([{ name: 'a', running: quiet }]))).toBeNull();
    expect(runningGapsLine(runningCounts([{ name: 'a', running: undefined }]))).toBeNull();
  });

  it('says ONE total: how many run, how many are in the numbers, how many are not counted yet, then the cost', () => {
    const all = runningCounts([{ name: 'a', running: READ }]);
    expect(runningNowLine(now(2), 1, all)).toBe(
      '4 ferrets running: 1 is in the numbers below (striped), 2 not counted yet. ~$2.00 so far.',
    );
    const three = runningCounts([
      { name: 'a', running: { ...READ, running: 5, counted: 3, notCounted: 2, partlyRead: 0 } },
    ]);
    expect(runningNowLine(now(2), 1, three)).toContain(
      '5 ferrets running: 3 are in the numbers below (striped), 2 not counted yet.',
    );
    const full = (n: number) =>
      runningCounts([{ name: 'a', running: { running: n, counted: n, partlyRead: 0, notCounted: 0, ending: 0 } }]);
    expect(runningNowLine(now(2), 1, full(2))).toBe(
      '2 ferrets running, all in the numbers below (striped). ~$2.00 so far.',
    );
    expect(runningNowLine(now(1), 1, full(1))).toBe('1 ferret running, in the numbers below (striped). ~$1.00 so far.');
    const none = runningCounts([
      { name: 'a', running: { running: 2, counted: 0, partlyRead: 0, notCounted: 2, ending: 0 } },
    ]);
    expect(runningNowLine(now(2), 1, none)).toBe(
      '2 ferrets running, none in the numbers below yet, 2 not counted yet. ~$2.00 so far.',
    );
    // no cost route: the counts alone
    expect(runningNowLine(undefined, 0, all)).toBe(
      '4 ferrets running: 1 is in the numbers below (striped), 2 not counted yet.',
    );
  });

  it('keeps the old words when no machine counted them, and names a machine that did not', () => {
    const plain = runningCounts([{ name: 'a', running: undefined }]);
    expect(runningNowLine(now(2), 1, plain)).toBe(
      'Running now: 2 ferrets, ~$2.00 so far. They join the numbers below when they end.',
    );
    expect(runningNowLine(now(1), 1)).toBe(
      'Running now: 1 ferret, ~$1.00 so far. It joins the numbers below when it ends.',
    );
    const mixed = runningCounts([
      { name: 'a', running: READ },
      { name: 'old-box', running: undefined },
    ]);
    expect(runningNowLine(now(2), 2, mixed)).toContain('Not on old-box: those join the numbers when they end.');
  });

  it('under a filter, says the counts are for all running ferrets', () => {
    expect(runningQueryNote(READ, false)).toBe(
      '2 running ferrets not counted yet · 1 ferret just ended, its figures come with the next read.',
    );
    expect(runningQueryNote(READ, true)).toContain(
      'Counted over all running ferrets, not only those your filter names.',
    );
    expect(runningQueryNote(undefined, true)).toBeNull();
    expect(runningQueryNote({ ...READ, partlyRead: 0, notCounted: 0, ending: 0 }, true)).toBeNull();
  });
});

describe('asking an older daemon', () => {
  it('asks the old way once the daemon has refused the parameter, and does not ask it again', async () => {
    const calls: string[] = [];
    const request = withRunningFallback(async (daemon, query, ask) => {
      calls.push(`${daemon.daemonId}|${query ?? ''}|${String(ask?.running)}`);
      if (ask?.running === true)
        throw new DaemonCallError(400, 'unknown_parameter', 'unknown insights parameter running');
      return rawResponse([], query);
    });
    await request(daemonA, 'q1', { running: true });
    await request(daemonA, 'q2', { running: true });
    await request(daemonB, 'q3');
    expect(calls).toEqual([
      'daemon-a|q1|true',
      'daemon-a|q1|undefined',
      'daemon-a|q2|undefined',
      'daemon-b|q3|undefined',
    ]);
  });

  it('lets every other failure through, and asks nobody the old way when nothing was asked of it', async () => {
    const failing = withRunningFallback(async () => {
      throw new DaemonCallError(500, 'internal_error', 'broke');
    });
    await expect(failing(daemonA, 'q', { running: true })).rejects.toThrow('broke');
    await expect(failing(daemonA, 'q')).rejects.toThrow('broke');
  });
});

describe('the overview page with ferrets running', () => {
  const answerWith =
    (running: AnalyticsRunning | undefined, asks: (AnalyticsAsk | undefined)[] = []): AnalyticsRequest =>
    async (_daemon, query, ask): Promise<AnalyticsResponse> => {
      asks.push(ask);
      const rows = ask?.running === true && running !== undefined ? [ENDED, LIVE] : [ENDED];
      return rawResponse(rows, query, false, ask?.running === true ? running : undefined);
    };
  const page = (request: AnalyticsRequest, withCost = true) =>
    mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio' }]}
        requestAnalytics={request}
        now={NOW}
        {...(withCost ? { requestCost: async () => costOf([{ state: 'working' }]) } : {})}
      />,
    );

  it('asks for the running ferrets on every read, stripes their part and says how many are not counted yet', async () => {
    const asks: (AnalyticsAsk | undefined)[] = [];
    const renderer = page(answerWith(READ, asks));
    await pass();
    await openAll(renderer);
    expect(asks.length).toBeGreaterThan(0);
    for (const ask of asks) expect(ask).toEqual({ running: true });
    const said = text(renderer);
    expect(said).toContain('4 ferrets running: 1 is in the numbers below (striped), 2 not counted yet. ~$1.00 so far.');
    expect(said).not.toContain('joins the numbers below');
    // the one total is said once: the second line is only what just ended
    expect(said).toContain('1 ferret just ended, its figures come with the next read.');
    expect(said).not.toContain('2 running ferrets not counted yet');
    expect(said).toContain('Still running');
    expect(renderer.root.findAll(node => node.props['data-chart-legend'] === 'running').length).toBeGreaterThan(0);
    expect(renderer.root.findAll(node => node.props['data-chart-striped'] !== undefined).length).toBeGreaterThan(0);
  });

  it('is the page it always was when the daemon sent no running counts', async () => {
    const renderer = page(answerWith(undefined));
    await pass();
    await openAll(renderer);
    const said = text(renderer);
    expect(said).toContain('Running now: 1 ferret, ~$1.00 so far. It joins the numbers below when it ends.');
    expect(said).not.toContain('not counted yet');
    expect(said).not.toContain('Still running');
    expect(renderer.root.findAll(node => node.props['data-chart-striped'] !== undefined).length).toBe(0);
  });

  it('says no count at all when everything running is counted and nothing just ended', async () => {
    const renderer = page(answerWith({ running: 1, counted: 1, partlyRead: 0, notCounted: 0, ending: 0 }));
    await pass();
    expect(renderer.root.findAll(node => node.props['data-analytics-running-gaps'] !== undefined).length).toBe(0);
  });
});

describe('the query page and running ferrets', () => {
  const calls: (AnalyticsAsk | undefined)[] = [];
  const page = (running: AnalyticsRunning | undefined) =>
    mount(
      <AnalyticsQueryPage
        connection={daemonA}
        client={noClient}
        now={NOW}
        requestAnalytics={async () =>
          aggregateResponse('', [group({ model: 'm' })], { groupBy: ['model'], metric: 'cost_usd' })
        }
        requestRun={async (query, ask) => {
          calls.push(ask);
          const response = aggregateResponse(query ?? '', [group({ model: 'm' })], {
            groupBy: ['model'],
            metric: 'cost_usd',
          });
          return {
            response: ask?.running === true && running !== undefined ? { ...response, running } : response,
            failed: [],
            daemonOf: () => 'daemon-a',
          };
        }}
      />,
    );
  const box = (renderer: ReactTestRenderer) =>
    renderer.root.findAll(node => node.type === 'input' && node.props['data-analytics-with-running'] !== undefined)[0]!;
  const submit = async (renderer: ReactTestRenderer) => {
    await runAsync(async () => {
      renderer.root.findAllByType('form')[0]!.props.onSubmit({ preventDefault() {} });
      await Promise.resolve();
    });
    await pass();
  };

  it('is about ended ferrets only until the person asks, and says which in one line', async () => {
    calls.length = 0;
    const renderer = page(READ);
    expect(box(renderer).props.checked).toBe(false);
    expect(text(renderer)).toContain('Ended ferrets only.');
    await submit(renderer);
    expect(calls).toEqual([undefined]);
    expect(text(renderer)).not.toContain('not counted yet');
  });

  it('asks for the running ferrets when asked to, says it, and shows how many are not counted', async () => {
    calls.length = 0;
    const renderer = page(READ);
    await runAsync(async () => {
      box(renderer).props.onChange({ target: { checked: true } });
      await Promise.resolve();
    });
    expect(text(renderer)).toContain('Ended ferrets and the ferrets running now.');
    expect(text(renderer)).not.toContain('Ended ferrets only.');
    await submit(renderer);
    expect(calls).toEqual([{ running: true }]);
    expect(text(renderer)).toContain('2 running ferrets not counted yet');
  });
});

describe('"in the numbers" is what stands in a bar of the page, not what the daemon counted', () => {
  const counted = (n: number, running = n) => ({ running, counted: n, partlyRead: 0, notCounted: 0, ending: 0 });
  const cost = (n: number) => costOf(Array.from({ length: n }, () => ({ state: 'working' })));
  const now = (n: number) => runningNow([{ name: 'studio', status: 'answered', cost: cost(n) }]);

  it('says a ferret that started before the period is not in these numbers (one running row on the page, the daemon counted 2)', () => {
    const counts = runningCounts([{ name: 'studio', running: counted(2) }], 1, 1);
    expect(counts).toMatchObject({ counted: 2, outside: 1, before: 1 });
    expect(runningNowLine(now(2), 1, counts)).toBe(
      '2 ferrets running: 1 is in the numbers below (striped), 1 started before this period, so it is not in these numbers. ~$2.00 so far.',
    );
  });

  it('says none are in the numbers when every running ferret started before the period', () => {
    const counts = runningCounts([{ name: 'studio', running: counted(2) }], 0, 2);
    expect(runningNowLine(now(2), 1, counts)).toBe(
      '2 ferrets running: none in the numbers below, 2 started before this period, so they are not in these numbers. ~$2.00 so far.',
    );
  });

  it('keeps the old sentence when every counted ferret has a row on the page', () => {
    const counts = runningCounts([{ name: 'studio', running: counted(2) }], 2);
    expect(counts.outside).toBe(0);
    expect(runningNowLine(now(2), 1, counts)).toBe(
      '2 ferrets running, all in the numbers below (striped). ~$2.00 so far.',
    );
  });

  it('gives no reason it does not know: a ferret missing from the bars with no row of an earlier day behind it says only "not in these numbers"', () => {
    const counts = runningCounts([{ name: 'studio', running: counted(2) }], 1, 0);
    expect(counts).toMatchObject({ outside: 1, before: 0 });
    const line = runningNowLine(now(2), 1, counts);
    expect(line).toContain('1 is in the numbers below (striped), 1 is not in these numbers.');
    expect(line).not.toContain('started before this period');
  });

  it('counts the reason from the running rows whose day really lies outside the period; what is left over gets none', () => {
    // 3 counted by the daemon, 1 in a bar, 1 listed with a day before the period: that one started before it; the third has no reason.
    const counts = runningCounts([{ name: 'studio', running: counted(3) }], 1, 1);
    expect(counts).toMatchObject({ outside: 2, before: 1 });
    expect(runningNowLine(undefined, 0, counts)).toBe(
      '3 ferrets running: 1 is in the numbers below (striped), 1 started before this period, so it is not in these numbers, 1 more is not in these numbers.',
    );
    // a ferret that has just ended is in no list of running rows: more cannot be said than the rows show
    expect(runningCounts([{ name: 'studio', running: counted(3) }], 1, 5).before).toBe(2);
  });

  it('says the three gaps together, in order: in the bars, before the period, not counted yet', () => {
    const counts = runningCounts(
      [{ name: 'studio', running: { running: 5, counted: 3, partlyRead: 1, notCounted: 1, ending: 0 } }],
      2,
      1,
    );
    expect(runningNowLine(undefined, 0, counts)).toBe(
      '5 ferrets running: 2 are in the numbers below (striped), 1 started before this period, so it is not in these numbers, 2 not counted yet.',
    );
  });

  it('says a machine whose Insights answered but whose cost did not has no cost so far, and does not call its ferrets uncounted', () => {
    const counts = runningCounts([{ name: 'studio', running: counted(2) }], 2);
    const line = runningNowLine(runningNow([{ name: 'studio', status: 'failed' }]), 1, counts);
    expect(line).toContain('studio: its cost so far is not known.');
    expect(line).not.toContain('did not answer');
    const mixed = runningCounts([{ name: 'studio', running: counted(2) }], 2);
    expect(
      runningNowLine(
        runningNow([
          { name: 'studio', status: 'answered', cost: cost(2) },
          { name: 'mini', status: 'failed' },
        ]),
        2,
        mixed,
      ),
    ).toContain('mini did not answer, so its ferrets are not counted.');
  });

  it('counts, on the page, from the rows of the period: one running row, the daemon counted 2, the joined list names the early one', async () => {
    const EARLY = rawRow({ id: 'early', day: '2026-11-01', state: 'running', status: 'running', completed: false });
    const renderer = mount(
      <AnalyticsOverviewPage
        machines={[{ connection: daemonA, name: 'studio' }]}
        requestAnalytics={async (_daemon, query, ask): Promise<AnalyticsResponse> =>
          rawResponse(
            ask?.running === true ? (query === '{state="running"}' ? [LIVE, EARLY] : [ENDED, LIVE]) : [ENDED],
            query,
            false,
            ask?.running === true ? counted(2) : undefined,
          )
        }
        now={NOW}
        requestCost={async () => costOf([{ state: 'working' }, { state: 'working' }])}
      />,
    );
    await pass();
    expect(text(renderer)).toContain(
      '2 ferrets running: 1 is in the numbers below (striped), 1 started before this period, so it is not in these numbers.',
    );
  });
});

describe('a running amount is never an unknown printed as 0', () => {
  const machine = { daemonId: 'daemon-a', name: 'studio' };
  const days = ['2026-12-21', '2026-12-22'];
  const unknownRunning = rawRow({
    id: 'unknown',
    day: '2026-12-22',
    state: 'running',
    status: 'running',
    completed: false,
    equivalentApiCostUsdMicros: null,
    tokens: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    turns: null,
  });

  it('leaves the amount out when no running ferret has a figure, and says why', () => {
    const { days: buckets } = analyticsOverview(
      days,
      [ENDED, unknownRunning].map(row => overviewRow(row, machine)),
    );
    for (const metric of ['cost', 'tokens', 'turns'] as const) {
      const readout = overviewChartPoints(buckets, metric, 'day')[1]?.readout ?? '';
      expect(readout).toContain('still running: 1 ferret, not counted yet');
      expect(readout).not.toMatch(/\$0\.00 still running|0 still running|0 tokens still running/);
    }
  });

  it('says "not timed while running" on Active time, never "0s still running" and never "yet"', () => {
    const { days: buckets } = analyticsOverview(
      days,
      [ENDED, LIVE].map(row => overviewRow(row, machine)),
    );
    const readout = overviewChartPoints(buckets, 'active', 'day')[1]?.readout ?? '';
    expect(readout).toContain('still running: 1 ferret, not timed while running');
    expect(readout).not.toContain('0s still running');
    expect(readout).not.toContain('not counted yet');
  });
});

describe('the Query page says what the answer really holds', () => {
  const answerOf = (running: AnalyticsRunning | undefined) =>
    ({
      ...aggregateResponse('', [group({ model: 'm' })], { groupBy: ['model'], metric: 'cost_usd' }),
      ...(running === undefined ? {} : { running }),
    }) as AnalyticsResponse;

  it('says the running ferrets are in the answer only when the answer has them', () => {
    expect(runningScopeLine(false, undefined)).toBe('Ended ferrets only.');
    expect(runningScopeLine(true, undefined)).toContain('Ended ferrets and the ferrets running now.');
    expect(runningScopeLine(true, { asked: true, running: READ, without: [], machines: 1 })).toContain(
      'Ended ferrets and the ferrets running now.',
    );
  });

  it('says an older machine cannot count them: this machine alone, or each machine by name', () => {
    const one = runningScopeLine(true, { asked: true, running: undefined, without: ['studio'], machines: 1 });
    expect(one).toBe('This machine cannot count running ferrets yet: ended ferrets only.');
    expect(one).not.toContain('Ended ferrets and the ferrets running now');
    expect(runningScopeLine(true, { asked: true, running: undefined, without: ['studio', 'mini'], machines: 2 })).toBe(
      'studio, mini cannot count running ferrets yet: ended ferrets only.',
    );
    expect(runningScopeLine(true, { asked: true, running: READ, without: ['mini'], machines: 2 })).toContain(
      'mini cannot count running ferrets yet: ended ferrets only there.',
    );
    // a box ticked after the answer: the answer was not asked for them, so no claim is made about it
    expect(runningScopeLine(true, { asked: false, running: undefined, without: [], machines: 1 })).toContain(
      'Ended ferrets and the ferrets running now.',
    );
  });

  it('shows it on the page after an answer from a daemon that gave no running ferrets', async () => {
    const renderer = mount(
      <AnalyticsQueryPage
        connection={daemonA}
        client={noClient}
        now={NOW}
        requestAnalytics={async () => answerOf(undefined)}
        requestRun={async () => ({
          response: answerOf(undefined),
          failed: [],
          daemonOf: () => 'daemon-a',
          running: { without: ['studio'], machines: 1 },
        })}
      />,
    );
    await runAsync(async () => {
      renderer.root
        .findAll(node => node.type === 'input' && node.props['data-analytics-with-running'] !== undefined)[0]!
        .props.onChange({ target: { checked: true } });
      await Promise.resolve();
    });
    await runAsync(async () => {
      renderer.root.findAllByType('form')[0]!.props.onSubmit({ preventDefault() {} });
      await Promise.resolve();
    });
    await pass();
    expect(text(renderer)).toContain('This machine cannot count running ferrets yet: ended ferrets only.');
    expect(text(renderer)).not.toContain('Ended ferrets and the ferrets running now.');
  });
});

describe('a running ferret whose model has no price is said so, not promised a dollar', () => {
  const machine = { daemonId: 'daemon-a', name: 'studio' };
  const days = ['2026-12-21', '2026-12-22'];
  const noPrice = (id: string) =>
    rawRow({
      id,
      day: '2026-12-22',
      state: 'running',
      status: 'running',
      completed: false,
      equivalentApiCostUsdMicros: null,
      costGap: 'unknown_pricing_model',
      tokens: 500,
      inputTokens: 300,
      outputTokens: 100,
      cachedInputTokens: 100,
      cacheWriteInputTokens: 0,
    });
  const unread = (id: string) =>
    rawRow({
      id,
      day: '2026-12-22',
      state: 'running',
      status: 'running',
      completed: false,
      equivalentApiCostUsdMicros: null,
      tokens: null,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      cacheWriteInputTokens: null,
      turns: null,
    });
  const readout = (rows: ReturnType<typeof rawRow>[], metric: 'cost' | 'tokens' = 'cost'): string => {
    const { days: buckets } = analyticsOverview(
      days,
      [ENDED, ...rows].map(row => overviewRow(row, machine)),
    );
    return overviewChartPoints(buckets, metric, 'day')[1]?.readout ?? '';
  };

  it('says "no price" under Cost where the tokens are counted and the model has no price now', () => {
    expect(readout([noPrice('p')])).toContain('still running: 1 ferret, no price');
    expect(readout([noPrice('p')])).not.toContain('not counted yet');
    // the tokens of the same ferret ARE counted: no "no price" under Tokens
    expect(readout([noPrice('p')], 'tokens')).toContain('still running (1 ferret)');
  });

  it('keeps "not counted yet" for a ferret that has not been read, and says both when both are there', () => {
    expect(readout([unread('u')])).toContain('still running: 1 ferret, not counted yet');
    expect(readout([noPrice('p'), unread('u')])).toContain('still running: 2 ferrets, 1 no price, 1 not counted yet');
  });

  it('counts the no-price ferret beside one that has a cost', () => {
    const { days: buckets } = analyticsOverview(
      days,
      [ENDED, LIVE, noPrice('p'), unread('u')].map(row => overviewRow(row, machine)),
    );
    expect(liveFerrets(buckets[1]!, 'cost')).toEqual({ known: 1, unknown: 2, noPrice: 1 });
    expect(overviewChartPoints(buckets, 'cost', 'day')[1]?.readout).toContain(
      '$1.00 still running (1 ferret, 1 no price, 1 not counted yet)',
    );
  });
});
