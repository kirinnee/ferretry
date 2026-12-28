import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AnalyticsResponse } from '../../../../contract/index.ts';
import type { ReactElement } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';

import type { AnalyticsRequest } from '../../../../app/features/analytics/analytics-custom-query.tsx';
import {
  askEveryMachine,
  machinesSummary,
  readEveryMachine,
} from '../../../../app/features/analytics/analytics-fanout.ts';
import {
  AnalyticsOverviewPage,
  overviewChartPoints,
  TOP_SESSIONS_SHOWN,
} from '../../../../app/features/analytics/analytics-overview-page.tsx';
import { analyticsLinkQuery, GlobalAnalyticsPage } from '../../../../app/features/analytics/global-analytics-page.tsx';
import { fakeClient } from '../support/client.ts';
import { ownDomAtAppOrigin } from '../support/dom.ts';
import { type DaemonConnection, daemonConnection } from '../support/shell.ts';
import {
  DEVICE_TIME_ZONE,
  INSIGHTS_TIME_ZONE_KEY,
  insightsTimeZonePreference,
} from '../../../../app/lib/insights-time-zone.ts';
import { SelectBox } from '@ferretry/app/ui';
import { render, RouterProvider, run, runAsync } from '@ferretry/app/testing';
import { DaemonResponseError } from '../support/shell.ts';
import { dayAggregate, rawResponse, rawRow } from '../support/analytics-rows.ts';
import { startClosed } from '../support/folds.ts';

/** The reads these suites inject are their own; a call that reached this client is a failure. */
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
/** Every section starts closed: a person opens them with the page's one "Open all", and these suites read what is inside. */
const openEverything = async (): Promise<void> => {
  for (const renderer of renderers) {
    const button = renderer.root.findAll(
      node => node.type === 'button' && node.props['data-fold-open-all'] !== undefined,
    )[0];
    if (button === undefined || textOf(button) !== 'Open all') continue;
    await runAsync(async () => {
      button.props.onClick();
      await Promise.resolve();
    });
  }
};
const settle = async (): Promise<void> => {
  await pass();
  await openEverything();
  await pass();
};
/** Every text node in the rendered tree, concatenated: JSX interpolation splits a phrase across children. */
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'children' in node)
    return textOf((node as { children: unknown }).children);
  return '';
};
const text = (renderer: ReactTestRenderer): string => textOf(renderer.toJSON());
const choose = async (renderer: ReactTestRenderer, group: string, segment: string): Promise<void> => {
  const button = renderer.root
    .findByProps({ 'data-segmented': group })
    .find(node => node.type === 'button' && node.props['data-segment'] === segment);
  await runAsync(async () => {
    button.props.onClick();
    await Promise.resolve();
  });
  await settle();
};

const daemonA = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'token-a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', baseUrl: 'https://b.example.test', deviceId: 'token-b' });
const MACHINES = [
  { connection: daemonA, name: 'studio-mac' },
  { connection: daemonB, name: 'kirin-box' },
];
const NOW = () => new Date('2026-10-16T12:00:00Z');

const FLEET_A = [
  rawRow({
    id: 'root',
    tree: 'root',
    agent: 'claude-auto-loge',
    label: 'Flaky test fix',
    equivalentApiCostUsdMicros: 43_510_000,
  }),
  rawRow({ id: 'kid', tree: 'root', parent: 'root', equivalentApiCostUsdMicros: 40_690_000 }),
  rawRow({
    id: 'free',
    agent: null,
    cwd: null,
    label: null,
    model: null,
    day: '2026-10-15',
    equivalentApiCostUsdMicros: null,
    activeDurationMs: null,
  }),
  ...Array.from({ length: 5 }, (_, index) =>
    rawRow({ id: `small-${index}`, label: `Small ${index}`, day: '2026-10-10', equivalentApiCostUsdMicros: 100_000 }),
  ),
];
const FLEET_B = [
  rawRow({ id: 'hadi', agent: 'codex-sol', label: null, day: '2026-10-14', equivalentApiCostUsdMicros: 61_700_000 }),
];

/** Two daemons over their fleets; window reads get rows. */
const fleet =
  (calls: string[] = []): AnalyticsRequest =>
  async (daemon, query) => {
    calls.push(`${daemon.daemonId} ${query ?? ''}`);
    return rawResponse(daemon.daemonId === 'daemon-a' ? FLEET_A : FLEET_B, query);
  };

const overview = (requestAnalytics: AnalyticsRequest, machines = MACHINES) =>
  mount(<AnalyticsOverviewPage machines={machines} requestAnalytics={requestAnalytics} now={NOW} />);

describe('AnalyticsOverviewPage', () => {
  it('leads with four figures across every machine, then the chart, the splits and top sessions', async () => {
    const calls: string[] = [];
    const renderer = overview(fleet(calls));
    expect(text(renderer)).toContain("Reading this period's sessions");
    await settle();
    expect(calls.sort()).toEqual(['daemon-a {day="2026-10-*"}', 'daemon-b {day="2026-10-*"}']);
    const output = text(renderer);
    expect(output).toContain('Last 14 days · all 2 machines');
    expect(output).toContain('$146.40');
    expect(output).toContain('1 of 9 sessions without a list price, not included');
    expect(output).toContain('% of input from cache');
    expect(output).toContain('per session');
    expect(output).toContain('Busiest day');
    expect(output).toContain('Equivalent API cost per day');
    for (const split of ['By model', 'By runtime', 'By machine', 'By project']) expect(output).toContain(split);
    expect(output).toContain('kirin-box');
    const rows = renderer.root.findAll(node => node.type === 'a' && node.props['data-top-session'] !== undefined);
    expect(rows.map(row => row.props['data-top-session'])).toEqual(['root', 'free', 'hadi', 'small-0', 'small-1']);
    expect(rows[0]?.props.href).toBe('/d/daemon-a/ferrets/root/chat');
    expect(rows[2]?.props.href).toBe('/d/daemon-b/ferrets/hadi/chat');
    expect(output).toContain('+1 child');
  });

  it('shows the per-session active time alone when no session recorded its turns', async () => {
    const renderer = overview(async (_daemon, query) =>
      rawResponse([rawRow({ id: 'quiet', turns: null, activeDurationMs: 90_000 })], query),
    );
    await settle();
    expect(text(renderer)).toContain('/ session');
    expect(text(renderer)).not.toContain('/ turn');
  });

  it('switches the measure, the bucketing and the ranking of top sessions', async () => {
    const renderer = overview(fleet());
    await settle();
    await choose(renderer, 'analytics-metric', 'tokens');
    expect(renderer.root.findAll(node => node.props['data-chart-legend'] !== undefined).length).toBe(4);
    expect(text(renderer)).toContain('Tokens per day');
    await choose(renderer, 'analytics-metric', 'turns');
    expect(text(renderer)).toContain('Turns per day');
    await choose(renderer, 'analytics-metric', 'active');
    expect(text(renderer)).toContain('Active time per day');
    expect(text(renderer)).toContain('not timed');
    await choose(renderer, 'analytics-bucketing', 'week');
    expect(text(renderer)).toContain('Active time per week');
    expect(text(renderer)).toContain('wk 12 Oct');

    await choose(renderer, 'analytics-top-order', 'cost');
    const byCost = renderer.root.findAll(node => node.type === 'a' && node.props['data-top-session'] !== undefined);
    expect(byCost.map(row => row.props['data-top-session'])).toEqual(['root', 'hadi', 'small-0', 'small-1', 'small-2']);
    await choose(renderer, 'analytics-top-order', 'duration');
    expect(renderer.root.findByProps({ 'aria-label': 'Sessions by duration' })).toBeDefined();

    const seeAll = renderer.root.find(
      node => node.type === 'button' && node.props['aria-expanded'] === false && textOf(node).startsWith('See all'),
    );
    expect(seeAll.children.join('')).toBe('See all 8');
    run(() => seeAll.props.onClick());
    expect(
      renderer.root.findAll(node => node.type === 'a' && node.props['data-top-session'] !== undefined),
    ).toHaveLength(8);
    expect(text(renderer)).toContain('not timed');
    run(() =>
      renderer.root
        .find(node => node.type === 'button' && node.props['aria-expanded'] === true && textOf(node) === 'Show fewer')
        .props.onClick(),
    );
    expect(TOP_SESSIONS_SHOWN).toBe(5);
  });

  it('shows a lower bound and a word for a session tree with a gap, and a fully unknown ranking last', async () => {
    const renderer = overview(
      async (_daemon, query) =>
        rawResponse(
          [
            rawRow({ id: 'p', tree: 'p', equivalentApiCostUsdMicros: 1_000_000 }),
            rawRow({ id: 'q', tree: 'p', parent: 'p', equivalentApiCostUsdMicros: null }),
            rawRow({ id: 'r', equivalentApiCostUsdMicros: null }),
          ],
          query,
        ),
      [MACHINES[0]!],
    );
    await settle();
    await choose(renderer, 'analytics-top-order', 'cost');
    const output = text(renderer);
    expect(output).toContain('≥ $1.00');
    expect(output).toContain('without a list price');
    expect(output).toContain('Last 14 days · this machine');
  });

  it('re-reads the window when the range changes, across two months', async () => {
    const calls: string[] = [];
    const renderer = overview(fleet(calls), [MACHINES[0]!]);
    await settle();
    await choose(renderer, 'analytics-range', '30');
    expect(calls.slice(1).sort()).toEqual(['daemon-a {day="2026-09-*"}', 'daemon-a {day="2026-10-*"}']);
    expect(text(renderer)).toContain('Last 30 days');
  });

  it('says a period with nothing in it is empty, every figure without a fake zero', async () => {
    const renderer = overview(async () => rawResponse([]), [MACHINES[0]!]);
    await settle();
    const output = text(renderer);
    expect(output).toContain('No sessions in this period.');
    expect(output).toContain('No sessions');
    expect(output).toContain('At API rates; not what a plan bills');
    expect(output).toContain('Input and output');
    expect(output).not.toContain('Busiest day');
  });

  it('reads Unpriced and Not recorded rather than zeroes when nothing could be priced or timed', async () => {
    const renderer = overview(
      async () =>
        rawResponse([
          rawRow({
            id: 'a',
            equivalentApiCostUsdMicros: null,
            activeDurationMs: null,
            durationMs: null,
            inputTokens: 0,
            cachedInputTokens: 0,
          }),
        ]),
      [MACHINES[0]!],
    );
    await settle();
    const output = text(renderer);
    expect(output).toContain('No list price');
    expect(output).toContain('Not recorded for these sessions');
    expect(output).toContain('—');
  });

  it('says when busy days were only partly listed', async () => {
    const renderer = overview(
      async (_daemon, query) => {
        if (query === '{day="2026-10-*"}') return rawResponse([], query, true);
        if (query?.startsWith('sum')) return dayAggregate('2026-10-13', 120, 120);
        return rawResponse(
          [rawRow({ id: query ?? 'x', day: query?.slice(6, 16) ?? null })],
          query,
          query === '{day="2026-10-13"}' || query === '{day="2026-10-14"}',
        );
      },
      [MACHINES[0]!],
    );
    await settle();
    expect(text(renderer)).toContain('2 busy days were only partly listed');
    const one = overview(
      async (_daemon, query) => {
        if (query === '{day="2026-10-*"}') return rawResponse([], query, true);
        if (query?.startsWith('sum')) return dayAggregate('2026-10-13', 120, 120);
        return rawResponse([], query, query === '{day="2026-10-13"}');
      },
      [MACHINES[0]!],
    );
    await settle();
    expect(text(one)).toContain('1 busy day was only partly listed, so the figures for it are a lower bound.');
  });

  it('says in one quiet line how many sessions are not counted again yet, marks the sums, and both are gone once all are', async () => {
    const marked = async (rows: Parameters<typeof rawResponse>[0]) => {
      const renderer = overview(async (_daemon, query) => rawResponse(rows, query), [MACHINES[0]!]);
      await settle();
      return renderer;
    };
    const mixed = await marked([
      rawRow({ id: 'old', day: '2026-10-14', countedOldWay: true }),
      rawRow({ id: 'new', day: '2026-10-14' }),
    ]);
    const lines = mixed.root.findAllByProps({ 'data-analytics-recount': '' });
    expect(lines).toHaveLength(1);
    expect(text(mixed)).toContain('1 session is not counted again yet, so these numbers will still change.');
    expect(text(mixed)).toContain('~$2.00');
    const whole = await marked([
      rawRow({ id: 'old', day: '2026-10-14' }),
      rawRow({ id: 'new', day: '2026-10-14', atLeast: true }),
    ]);
    expect(whole.root.findAllByProps({ 'data-analytics-recount': '' })).toHaveLength(0);
    expect(text(whole)).not.toContain('~');
    expect(text(whole)).toContain('≥ $2.00');
    expect(text(whole)).toContain('1 session may have cost more');
  });

  it('says "at least" the same way for a price that is only a floor, on every dollar figure of the page', async () => {
    const renderer = overview(
      async (_daemon, query) =>
        rawResponse(
          [rawRow({ id: 'long', day: '2026-10-14', equivalentApiCostUsdMicros: 5_200_000, costFloor: 'long_prompt' })],
          query,
        ),
      [MACHINES[0]!],
    );
    await settle();
    const page = text(renderer);
    expect(page).toContain('14 Oct · ≥ $5.20 · 1 session');
    expect(page).toContain('14 Oct≥ $5.20');
    expect(page).toContain('1 session may have cost more');
    // The figure, Over time and its table, the splits and the top sessions: not one of them says a plain $5.20.
    expect(page.split('$5.20').length - 1).toBeGreaterThan(3);
    expect(page.split('$5.20').length).toBe(page.split('≥ $5.20').length);
    const amounts = renderer.root
      .findAll(node => node.props['data-split-amount'] !== undefined && node.type === 'span')
      .map(node => node.children.join(''));
    expect(amounts.length).toBeGreaterThan(0);
    expect(new Set(amounts)).toEqual(new Set(['≥ $5.20']));
  });

  it('names a machine that did not answer, and shows the ones that did while a slow one is out', async () => {
    let releaseB: ((response: AnalyticsResponse) => void) | undefined;
    const renderer = overview(async (daemon, query) => {
      if (daemon.daemonId === 'daemon-a') return rawResponse(FLEET_A, query);
      return await new Promise<AnalyticsResponse>(resolve => {
        releaseB = resolve;
      });
    });
    await settle();
    expect(text(renderer)).toContain('1 of 2 machines · waiting for 1 machine');
    await runAsync(async () => {
      releaseB?.(rawResponse(FLEET_B));
      await Promise.resolve();
    });
    await settle();
    expect(text(renderer)).toContain('all 2 machines');

    const failing = overview(async (daemon, query) => {
      if (daemon.daemonId === 'daemon-b') throw new DaemonResponseError(503, 'busy');
      return rawResponse(FLEET_A, query);
    });
    await settle();
    expect(text(failing)).toContain(
      'kirin-box did not answer: Insights index is unavailable while the daemon catches up (503). Its sessions are not included.',
    );
    expect(text(failing)).toContain('1 of 2 machines');
  });

  it('says nothing was assumed when no machine answered', async () => {
    const renderer = overview(async () => {
      throw new Error('offline');
    });
    await settle();
    expect(text(renderer)).toContain(
      'No machine answered, so there is nothing to show. Nothing was assumed to be zero.',
    );
  });

  it('drops a late answer from the previous range', async () => {
    const releases: ((response: AnalyticsResponse) => void)[] = [];
    const renderer = overview(
      async () =>
        await new Promise<AnalyticsResponse>(resolve => {
          releases.push(resolve);
        }),
      [MACHINES[0]!],
    );
    await choose(renderer, 'analytics-range', '7');
    await runAsync(async () => {
      releases[0]?.(rawResponse([rawRow({ id: 'stale', label: 'Stale answer', day: '2026-10-14' })]));
      releases[1]?.(rawResponse([rawRow({ id: 'fresh', label: 'Fresh answer', day: '2026-10-14' })]));
      await Promise.resolve();
    });
    await settle();
    expect(text(renderer)).toContain('Fresh answer');
    expect(text(renderer)).not.toContain('Stale answer');
    expect(text(renderer)).toContain('Last 7 days');
  });

  it('navigates in-app to a session on its own machine when a router is mounted', async () => {
    window.history.replaceState({}, '', '/d/daemon-a/insights');
    const renderer = mount(
      <RouterProvider>
        <AnalyticsOverviewPage machines={MACHINES} requestAnalytics={fleet()} now={NOW} />
      </RouterProvider>,
    );
    await settle();
    const link = renderer.root.find(node => node.type === 'a' && node.props['data-top-session'] === 'hadi');
    run(() => link.props.onClick({ button: 0, preventDefault() {} }));
    expect(window.location.pathname).toBe('/d/daemon-b/ferrets/hadi/chat');
    window.history.replaceState({}, '', '/');
  });
});

describe('overviewChartPoints', () => {
  it('flags a bucket with an unknown value or a partial read, and marks an empty one', () => {
    const totals = {
      sessions: 0,
      costMicros: 0,
      unpriced: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      tokensUnknown: 0,
      turns: 0,
      turnsUnknown: 0,
      activeMs: 0,
      activeUnknown: 0,
      activeTurns: 0,
      wallMs: 0,
      wallUnknown: 0,
      oldCounts: { waiting: 0, kept: 0 },
      costFloors: 0,
    };
    const points = overviewChartPoints(
      [
        { key: '2026-10-12', totals, partial: true, countedSessions: 3 },
        { key: '2026-10-13', totals: { ...totals, sessions: 1, unpriced: 1 }, partial: false, countedSessions: 1 },
        { key: '2026-10-14', totals, partial: false, countedSessions: 0 },
      ],
      'cost',
      'day',
    );
    expect(points.map(point => [point.flagged, point.empty])).toEqual([
      [true, false],
      [true, false],
      [false, true],
    ]);
    expect(points[0]!.readout).toBe('12 Oct · $0.00 · 3 sessions · only partly listed');
    expect(points[1]!.readout).toBe('13 Oct · $0.00 · 1 session · 1 without a list price');
  });
});

describe('fan-out', () => {
  it('settles every machine on its own and summarises who answered', async () => {
    const heard: string[] = [];
    const outcomes = await readEveryMachine(
      MACHINES,
      async connection => {
        if (connection.daemonId === 'daemon-b') throw new Error('gone');
        return String(connection.daemonId);
      },
      outcome => heard.push(outcome.status),
    );
    expect(outcomes).toEqual([
      { machine: MACHINES[0]!, status: 'answered', value: 'daemon-a' },
      { machine: MACHINES[1]!, status: 'failed', error: 'gone' },
    ]);
    expect(heard.sort()).toEqual(['answered', 'failed']);
    expect(await readEveryMachine([], async () => 1)).toEqual([]);
    expect(machinesSummary(outcomes, 2)).toBe('1 of 2 machines');
    expect(machinesSummary(outcomes.slice(0, 1), 1)).toBeNull();
    expect(machinesSummary(outcomes.slice(0, 1), 3)).toBe('1 of 3 machines');
    expect(machinesSummary([outcomes[0]!, outcomes[0]!], 2)).toBe('all 2 machines');
  });
});

describe('one query across every machine', () => {
  const rowsOf = (response: AnalyticsResponse) => (response.kind === 'raw' ? response.results : []);

  it('merges every answer, keeps each machine’s own value, and knows where each session lives', async () => {
    const answer = await askEveryMachine(
      MACHINES,
      async (daemon, query) =>
        rawResponse([rawRow({ id: `${daemon.daemonId}-row`, machine: `host-${daemon.daemonId}` })], query),
      '{}',
    );
    expect(
      rowsOf(answer.response)
        .map(row => [row.id, row.machine])
        .sort(),
    ).toEqual([
      ['daemon-a-row', 'host-daemon-a'],
      ['daemon-b-row', 'host-daemon-b'],
    ]);
    expect(answer.failed).toEqual([]);
    expect(answer.daemonOf('daemon-b-row')).toBe(daemonB.daemonId);
    expect(answer.daemonOf('unknown')).toBeUndefined();
  });

  it('merges from the most common answer, so the odd machine out is the one named', async () => {
    const daemonC = daemonConnection({ daemonId: 'daemon-c', baseUrl: 'https://c.example.test', deviceId: 'token-c' });
    // The FIRST machine is the older build: seeding from it would fail the other two.
    const answer = await askEveryMachine(
      [
        { connection: daemonA, name: 'old-build' },
        { connection: daemonB, name: 'kirin-box' },
        { connection: daemonC, name: 'studio-mac' },
      ],
      async (daemon, query) =>
        daemon.daemonId === 'daemon-a'
          ? dayAggregate('2026-10-13', 1, 1)
          : rawResponse([rawRow({ id: `${daemon.daemonId}-row` })], query),
      '{}',
    );
    expect(
      rowsOf(answer.response)
        .map(row => row.id)
        .sort(),
    ).toEqual(['daemon-b-row', 'daemon-c-row']);
    expect(answer.failed.map(outcome => outcome.machine.name)).toEqual(['old-build']);
  });

  it('names a machine that did not answer or cannot be merged, and fails only when nobody answered', async () => {
    const partial = await askEveryMachine(
      MACHINES,
      async (daemon, query) => {
        if (daemon.daemonId === 'daemon-b') throw new Error('gone');
        return rawResponse([rawRow({ id: 'a' })], query);
      },
      '{}',
    );
    expect(rowsOf(partial.response)).toHaveLength(1);
    expect(partial.failed.map(outcome => `${outcome.machine.name}: ${outcome.error}`)).toEqual(['kirin-box: gone']);

    // An older build answering another shape is that machine's failure, not the end of the result.
    const mixed = await askEveryMachine(
      MACHINES,
      async (daemon, query) =>
        daemon.daemonId === 'daemon-a' ? rawResponse([rawRow({ id: 'a' })], query) : dayAggregate('2026-10-13', 1, 1),
      '{}',
    );
    expect(rowsOf(mixed.response).map(row => row.id)).toEqual(['a']);
    expect(mixed.failed[0]?.machine.name).toBe('kirin-box');
    expect(mixed.failed[0]?.error).toStartWith('its answer cannot be merged with the others (');
    expect(mixed.daemonOf('a')).toBe(daemonA.daemonId);

    const aggregate = await askEveryMachine(MACHINES, async () => dayAggregate('2026-10-13', 1, 1), 'sum by (day)');
    expect(aggregate.response.kind).toBe('aggregate');

    await expect(
      askEveryMachine(
        MACHINES,
        async daemon => {
          throw new Error(`${daemon.daemonId} down`);
        },
        'dead',
      ),
    ).rejects.toThrow('studio-mac: daemon-a down. kirin-box: daemon-b down.');
    // One machine: its reason alone, as it said it — there is no other machine to tell it apart from.
    await expect(
      askEveryMachine(
        [MACHINES[0]!],
        async () => {
          throw new Error('asleep');
        },
        'dead',
      ),
    ).rejects.toMatchObject({ name: 'AnalyticsFleetError', message: 'asleep' });
    await expect(askEveryMachine([], async () => rawResponse([]), '{}')).rejects.toThrow('there is no machine to ask');
  });
});

describe('GlobalAnalyticsPage', () => {
  const QueryStub = (props: {
    readonly connection: DaemonConnection;
    readonly connections?: readonly DaemonConnection[];
    readonly initialQuery?: string | null;
    readonly now?: () => Date;
    readonly onQueryChange?: (query: string) => void;
  }) => (
    <p data-query-stub="">
      {props.connection.daemonId} {props.connections?.length} {props.initialQuery ?? 'none'}{' '}
      {props.now === undefined ? 'no-clock' : 'clock'}
      <button type="button" data-run="" onClick={() => props.onQueryChange?.('sum(turns) by (runtime)')}>
        run
      </button>
    </p>
  );

  it('switches between Overview and Query by address', async () => {
    const went: string[] = [];
    const renderer = mount(
      <GlobalAnalyticsPage
        connection={daemonA}
        client={noClient}
        machines={MACHINES}
        onNavigate={to => went.push(to)}
        requestAnalytics={fleet()}
        now={NOW}
        initialQuery={null}
        QueryPage={QueryStub}
      />,
    );
    await settle();
    expect(renderer.root.findByProps({ 'aria-label': 'Global insights' }).props['data-daemon']).toBe('daemon-a');
    await choose(renderer, 'analytics-view', 'query');
    await choose(renderer, 'analytics-view', 'overview');
    expect(went).toEqual(['/d/daemon-a/insights/query', '/d/daemon-a/insights']);
  });

  it('mounts the Query page with every machine and the query a link brought', () => {
    window.history.replaceState({}, '', '/d/daemon-a/insights/query?q=sum(cost_usd)%20by%20(model)');
    const renderer = mount(
      <GlobalAnalyticsPage
        connection={daemonA}
        client={noClient}
        view="query"
        onNavigate={() => {}}
        QueryPage={QueryStub}
      />,
    );
    expect(textOf(renderer.root.findByProps({ 'data-query-stub': '' }).children)).toStartWith(
      'daemon-a 1 sum(cost_usd) by (model) no-clock',
    );
    // A run is mirrored into the address, replacing rather than adding history.
    const depth = window.history.length;
    run(() => renderer.root.findByProps({ 'data-run': '' }).props.onClick());
    expect(window.location.pathname + window.location.search).toBe(
      '/d/daemon-a/insights/query?q=sum(turns)%20by%20(runtime)',
    );
    expect(window.history.length).toBe(depth);
    const heard: string[] = [];
    const injected = mount(
      <GlobalAnalyticsPage
        connection={daemonA}
        client={noClient}
        machines={MACHINES}
        view="query"
        onNavigate={() => {}}
        now={NOW}
        initialQuery={null}
        onQueryChange={query => heard.push(query)}
        QueryPage={QueryStub}
      />,
    );
    expect(textOf(injected.root.findByProps({ 'data-query-stub': '' }).children)).toStartWith('daemon-a 2 none clock');
    run(() => injected.root.findByProps({ 'data-run': '' }).props.onClick());
    expect(heard).toEqual(['sum(turns) by (runtime)']);
    window.history.replaceState({}, '', '/');
  });

  it('reads this machine alone by default, through the daemon client', async () => {
    const client = fakeClient({ 'GET /v1/usage/insights': () => rawResponse([]) });
    const renderer = mount(
      <GlobalAnalyticsPage connection={daemonA} client={client} onNavigate={() => {}} now={NOW} initialQuery={null} />,
    );
    await settle();
    expect(client.calls.length).toBeGreaterThan(0);
    // The overview's Commands section asks the same daemon, for the same days and zone; "Running now" asks what is running.
    const routes = new Set(client.calls.map(call => call.route));
    expect([...routes].sort()).toEqual([
      'GET /v1/usage/cost',
      'GET /v1/usage/insights',
      'GET /v1/usage/insights/commands',
    ]);
    expect(text(renderer)).toContain('this machine');
  });

  it('asks every machine in the reader\u2019s zone and asks again when the zone is changed', async () => {
    window.history.replaceState({}, '', '/d/daemon-a/insights');
    const client = fakeClient({ 'GET /v1/usage/insights': () => rawResponse([]) });
    insightsTimeZonePreference.write('Asia/Singapore');
    try {
      const renderer = mount(
        <GlobalAnalyticsPage
          connection={daemonA}
          client={client}
          onNavigate={() => {}}
          now={NOW}
          initialQuery={null}
        />,
      );
      await settle();
      expect(client.calls.length).toBeGreaterThan(0);
      // What is running now has no days, so no zone: every read of days has one.
      const ofDays = client.calls.filter(call => call.route !== 'GET /v1/usage/cost');
      expect(ofDays.length).toBeGreaterThan(0);
      expect(ofDays.every(call => call.query?.tz === 'Asia/Singapore')).toBe(true);
      expect(text(renderer)).toContain('Days in');

      client.calls.length = 0;
      const select = renderer.root.findByType(SelectBox);
      await runAsync(async () => {
        select.props.onChange('America/Los_Angeles');
        await Promise.resolve();
      });
      await settle();
      expect(client.calls.length).toBeGreaterThan(0);
      expect(
        client.calls
          .filter(call => call.route !== 'GET /v1/usage/cost')
          .every(call => call.query?.tz === 'America/Los_Angeles'),
      ).toBe(true);
      expect(globalThis.localStorage.getItem(INSIGHTS_TIME_ZONE_KEY)).toBe('America/Los_Angeles');
    } finally {
      insightsTimeZonePreference.write(DEVICE_TIME_ZONE);
    }
  });

  it('replaces a query link to the Overview address with the Query address', () => {
    window.history.replaceState({}, '', '/d/daemon-a/insights?q=count%20by%20(status)');
    let popped = 0;
    const onPop = () => {
      popped += 1;
    };
    window.addEventListener('popstate', onPop);
    try {
      const renderer = mount(
        <GlobalAnalyticsPage connection={daemonA} client={noClient} onNavigate={() => {}} QueryPage={QueryStub} />,
      );
      expect(renderer.toJSON()).toBeNull();
      expect(window.location.pathname + window.location.search).toBe(
        '/d/daemon-a/insights/query?q=count%20by%20(status)',
      );
      expect(popped).toBe(1);
    } finally {
      window.removeEventListener('popstate', onPop);
      window.history.replaceState({}, '', '/');
    }
  });

  it('runs a link’s query once on every machine, names who did not answer and links rows by machine id', async () => {
    window.history.replaceState({}, '', '/d/daemon-a/insights/query?q=%7B%7D');
    const calls: string[] = [];
    const renderer = mount(
      <GlobalAnalyticsPage
        connection={daemonA}
        client={noClient}
        machines={[MACHINES[0]!, { connection: daemonB, name: MACHINES[0]!.name }]}
        view="query"
        onNavigate={() => {}}
        now={NOW}
        requestAnalytics={async (daemon, query) => {
          calls.push(`${daemon.daemonId} ${query}`);
          if (query?.startsWith('count')) throw new Error('values unavailable');
          if (daemon.daemonId === 'daemon-b' && query === 'sum by (day)') throw new Error('asleep');
          return daemon.daemonId === 'daemon-a'
            ? rawResponse(FLEET_A, query)
            : query === '{}'
              ? rawResponse(FLEET_B, query)
              : dayAggregate('2026-10-13', 1, 1);
        }}
      />,
    );
    await settle();
    // ONE run per machine, although the run rewrote the address it was read from.
    expect(calls).toEqual(['daemon-a {}', 'daemon-b {}']);
    // Two machines with one display name still link each row to its own machine.
    const links = renderer.root.findAll(node => node.type === 'a' && node.props['data-raw-session'] !== undefined);
    expect(links.find(link => link.props['data-raw-session'] === 'hadi')?.props.href).toBe(
      '/d/daemon-b/ferrets/hadi/chat',
    );
    expect(links.find(link => link.props['data-raw-session'] === 'root')?.props.href).toBe(
      '/d/daemon-a/ferrets/root/chat',
    );
    expect(text(renderer)).not.toContain('did not answer');

    // A run that one machine misses says so, with that run's result.
    const editor = renderer.root.findByProps({ role: 'combobox', 'aria-autocomplete': 'list' });
    run(() => editor.props.onChange({ currentTarget: { value: 'sum by (day)', selectionStart: 12 } }));
    await runAsync(async () => {
      renderer.root.findAllByType('form')[0]!.props.onSubmit({ preventDefault() {} });
      await Promise.resolve();
    });
    await settle();
    expect(text(renderer)).toContain('studio-mac did not answer: asleep. Its sessions are not in this result.');
    window.history.replaceState({}, '', '/');
  });

  it('reads the query a link brought', () => {
    expect(analyticsLinkQuery('?q=sum+by+%28model%29')).toBe('sum by (model)');
    expect(analyticsLinkQuery('')).toBeNull();
  });
});
