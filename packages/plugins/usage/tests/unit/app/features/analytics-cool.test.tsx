import { beforeEach, describe, expect, it } from 'bun:test';
import type { ReactElement } from 'react';

import { interact, mount, settleUntil } from '@ferretry/app/testing';
import { DataViewSwitch } from '@ferretry/app/ui';
import { MetricSplit } from '../../../../app/features/analytics/analytics-cost-rows.tsx';
import { CostDonut, SplitDonut, TokensDonut } from '../../../../app/features/analytics/analytics-cool.tsx';
import { AnalyticsQueryChart, queryDonutApplies } from '../../../../app/features/analytics/analytics-query-chart.tsx';
import type { AnalyticsAggregateResponse } from '../../../../app/features/analytics/analytics-result-table.tsx';
import { formatDollars, overviewRow } from '../../../../app/features/analytics/analytics-overview.ts';
import { SideBySide } from '../../../../app/features/analytics/analytics-side-by-side.tsx';
import { GlobalAnalyticsPage } from '../../../../app/features/analytics/global-analytics-page.tsx';
import { fakeClient } from '../support/client.ts';
import { aggregateResponse, group, measure } from '../support/analytics-query-fixtures.ts';
import { rawResponse, rawRow } from '../support/analytics-rows.ts';
import { ownDomAtAppOrigin } from '../support/dom.ts';
import { daemonConnection } from '../support/shell.ts';
import { openAllSections, startClosed } from '../support/folds.ts';

beforeEach(ownDomAtAppOrigin);
startClosed();

const agg = (response: ReturnType<typeof aggregateResponse>) => response as AnalyticsAggregateResponse;
const choose = (container: HTMLElement, segment: string) =>
  interact(() => (container.querySelector(`[data-segment="${segment}"]`) as HTMLElement).click());
const texts = (container: HTMLElement, selector: string): string[] =>
  [...container.querySelectorAll(selector)].map(node => node.textContent ?? '');

/** Mounts `element` in Cool and always leaves this device on Practical again. */
const inCool = async (element: ReactElement, run: (container: HTMLElement) => Promise<void>) => {
  const view = await mount(
    <>
      <DataViewSwitch />
      {element}
    </>,
  );
  try {
    await choose(view.container, 'cool');
    await run(view.container);
  } finally {
    await choose(view.container, 'practical');
    await view.unmount();
  }
};

describe('usage#0 Insights splits, Cool', () => {
  const rows = [
    { key: 'opus', value: 412.6, unknown: 0, sessions: 3 },
    { key: 'sonnet', value: 98.2, unknown: 1, sessions: 2 },
    { key: 'astra', value: 0, unknown: 1, sessions: 1 },
  ];
  const props = { label: 'split', rows, format: formatDollars, unknownWord: 'unpriced' };

  it('says what the bar rows say, and never draws a group with no figure as 0', async () => {
    const bars = await mount(<MetricSplit {...props} />);
    const barAmounts = texts(bars.container, '[data-split-amount]');
    await bars.unmount();
    const donut = await mount(<SplitDonut {...props} total="Equivalent API cost" />);
    try {
      expect(texts(donut.container, '[data-donut-row] > span:nth-child(3)')).toEqual(barAmounts);
      const astra = donut.container.querySelector('[data-donut-row$="astra"]') as HTMLElement;
      expect(astra.textContent).toContain('unpriced');
      expect(astra.textContent).not.toContain('0%');
      // Not in the ring, so its dot is hollow, not a chart colour.
      expect((astra.querySelector('span') as HTMLElement).style.background).toBe('');
      // Two sessions are unknown, so the middle and the note say "at least".
      expect(donut.container.querySelector('[data-donut-centre]')?.textContent).toContain('≥ $510.80');
      expect(donut.container.textContent).toContain('2 of 6 sessions unpriced');
    } finally {
      await donut.unmount();
    }
  });

  it('says "at least" in the middle too when a part is only a floor, with nothing left out', async () => {
    const floor = [
      { key: 'opus', value: 5.2, unknown: 0, sessions: 1, sign: '≥ ' as const },
      { key: 'sonnet', value: 1, unknown: 0, sessions: 1 },
    ];
    const view = await mount(<SplitDonut {...props} rows={floor} total="t" />);
    try {
      expect(view.container.querySelector('[data-donut-centre]')?.textContent).toContain('≥ $6.20');
      expect(texts(view.container, '[data-donut-row] > span:nth-child(3)')).toEqual(['≥ $5.20', '$1.00']);
    } finally {
      await view.unmount();
    }
  });

  it('keeps the bars for a result that is all unknown, and says nothing for no groups', async () => {
    const none = [{ key: 'x', value: 0, unknown: 2, sessions: 2 }];
    const view = await mount(<SplitDonut {...props} rows={none} total="t" />);
    expect(view.container.querySelector('[data-donut]')).toBeNull();
    expect(view.container.textContent).toContain('unpriced');
    await view.unmount();
    const empty = await mount(<SplitDonut {...props} rows={[]} total="t" />);
    expect(empty.container.textContent).toContain('No sessions in this period.');
    await empty.unmount();
  });
});

describe('usage#0 the ferret panel, Cool', () => {
  it('lists an unpriced session and an unrecorded token kind in words, never as 0', async () => {
    const view = await mount(
      <>
        <CostDonut label="cost" shares={[{ model: 'opus', costMicros: 2_000_000, sessions: 1 }]} unpriced={2} />
        <TokensDonut
          parts={[
            { key: 'input', label: 'Input', value: 1_200 },
            { key: 'cacheWrite', label: 'Cache write', value: null },
          ]}
        />
      </>,
    );
    try {
      const rows = texts(view.container, '[data-donut-row]');
      expect(rows.join('|')).toContain('no list price2 sess.—');
      expect(rows.join('|')).toContain('Cache writenot recorded—');
      expect(view.container.textContent).not.toMatch(/(^|\D)0%/);
    } finally {
      await view.unmount();
    }
  });
});

describe('usage#0 the ferret panel with an unsure total', () => {
  it('keeps the unpriced count when nothing is priced, and says "at least" when some children were not listed', async () => {
    const none = await mount(<CostDonut label="cost" shares={[]} unpriced={2} />);
    expect(none.container.textContent).toContain('no list price2 sess.');
    await none.unmount();
    const some = await mount(
      <CostDonut childrenPartial label="cost" shares={[{ model: 'opus', costMicros: 2_000_000, sessions: 1 }]} />,
    );
    expect(some.container.querySelector('[data-donut-total]')?.textContent).toContain('≥ $2.00');
    await some.unmount();
  });
});

describe('usage#0 the ferret panel folds a long list', () => {
  it('keeps at most six colours: the rest are one neutral "other N"', async () => {
    const shares = Array.from({ length: 8 }, (_, index) => ({
      model: `m${String(index)}`,
      costMicros: (9 - index) * 1_000_000,
      sessions: 1,
    }));
    const view = await mount(<CostDonut label="cost" shares={shares} />);
    try {
      expect(texts(view.container, '[data-donut-row] > span:nth-child(2)')).toEqual([
        'm0',
        'm1',
        'm2',
        'm3',
        'm4',
        'other 3',
      ]);
      // 4 + 3 + 2 of the 8 models are folded: $9.00 of a $44.00 total.
      expect(view.container.querySelector('[data-donut-row$="other 3"]')?.textContent).toContain('$9.00');
    } finally {
      await view.unmount();
    }
  });
});

describe('usage#0 Query chart, Cool', () => {
  const byModel = (metric: string | undefined, aggregation: 'sum' | 'avg' | 'count', groups = 3) =>
    agg(
      aggregateResponse(
        'q',
        Array.from({ length: groups }, (_, index) => group({ model: `m${String(index)}` })),
        { groupBy: ['model'], ...(metric === undefined ? {} : { metric: metric as never }) },
        aggregation,
      ),
    );

  it('draws a donut only when the measure adds up, split one way, in two or more groups', () => {
    expect(queryDonutApplies(byModel('cost_usd', 'sum'))).toBe(true);
    expect(queryDonutApplies(byModel(undefined, 'count'))).toBe(true);
    expect(queryDonutApplies(byModel('cost_usd', 'avg'))).toBe(false);
    // A ratio, a duration and a metric nobody has listed keep their bars.
    expect(queryDonutApplies(byModel('duration_active_seconds_per_turn', 'sum'))).toBe(false);
    expect(queryDonutApplies(byModel('duration_wall_seconds', 'sum'))).toBe(false);
    expect(queryDonutApplies(byModel('cost_usd', 'sum', 1))).toBe(false);
    const trend = agg(aggregateResponse('q', [group({ day: 'a' }), group({ day: 'b' })], { groupBy: ['day'] }));
    expect(queryDonutApplies(trend)).toBe(false);
    const two = agg(
      aggregateResponse('q', [group({ model: 'a', day: 'x' }), group({ model: 'b', day: 'x' })], {
        groupBy: ['model', 'harness'],
      }),
    );
    expect(queryDonutApplies(two)).toBe(false);
  });

  it('folds past six groups into "other N", keeps a partial group as a lower bound and the bars for an average', async () => {
    const many = agg(
      aggregateResponse(
        'q',
        [
          ...Array.from({ length: 7 }, (_, index) =>
            group({ model: `m${String(index)}` }, { turns: measure(10 + index, 5, 5) }),
          ),
          group({ model: 'partial' }, { turns: measure(null, 2, 5) }),
        ],
        { groupBy: ['model'], metric: 'turns' },
      ),
    );
    await inCool(<AnalyticsQueryChart response={many} />, async container => {
      const rowsShown = texts(container, '[data-donut-row] > span:nth-child(2)');
      expect(rowsShown).toHaveLength(6);
      expect(rowsShown.at(-1)).toBe('other 3');
      expect(container.querySelector('[data-chart-xlabel]')).toBeNull();
    });
    await inCool(<AnalyticsQueryChart response={byModel('turns', 'avg')} />, async container => {
      expect(container.querySelector('[data-donut]')).toBeNull();
      expect(container.querySelector('[data-chart-xlabel]')).not.toBeNull();
    });
  });
});

describe('usage#0 Side by side', () => {
  const session = (id: string, model: string, cost: number | null, turns: number) =>
    overviewRow(
      rawRow({ id, model, agent: 'codex-sol', equivalentApiCostUsdMicros: cost, turns, activeDurationMs: null }),
      { daemonId: 'd', name: 'box' },
    );

  it('lists each group with its known sessions, never 0, and hides with fewer than two groups', async () => {
    const rows = [
      session('a', 'opus', 4_000_000, 10),
      session('b', 'opus', null, 30),
      session('c', 'sonnet', 1_000_000, 5),
      session('d', 'haiku', null, 2),
    ];
    const view = await mount(<SideBySide rows={rows} />);
    try {
      const table = view.container.querySelector('table')?.textContent ?? '';
      // Opus: one of two sessions priced, so its cost is that one session's, said with the count; haiku has none.
      expect(table).toContain('$4.00 · 1 of 2');
      expect(table).toContain('no list price');
      expect(table).toContain('not timed');
      expect(view.container.textContent).toContain('opus 2, sonnet 1, haiku 1');
    } finally {
      await view.unmount();
    }
    // A cost that is only a floor says so here too; its turns are exact.
    const floor = overviewRow(
      rawRow({ id: 'f', model: 'fable', equivalentApiCostUsdMicros: 5_200_000, turns: 7, costFloor: 'long_prompt' }),
      { daemonId: 'd', name: 'box' },
    );
    const signed = await mount(<SideBySide rows={[floor, session('c', 'sonnet', 1_000_000, 5)]} />);
    expect(signed.container.querySelector('table')?.textContent).toContain('≥ $5.20');
    expect(signed.container.querySelector('table')?.textContent).not.toContain('≥ 7');
    await signed.unmount();
    const few = await mount(
      <SideBySide rows={[session('a', 'x', 1, 1), session('b', 'x', 1, 0), session('c', 'y', 1, 2)]} />,
    );
    expect(few.container.querySelector('tbody')?.textContent).toContain('0.5');
    await few.unmount();
    const one = await mount(<SideBySide rows={rows.slice(0, 2)} />);
    expect(one.container.querySelector('[data-analytics-side-by-side]')).toBeNull();
    await one.unmount();
  });
});

describe('usage#0 the switch', () => {
  it('on the Insights page also changes a chart on another page', async () => {
    const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' });
    const response = byTwo();
    const view = await mount(
      <>
        <GlobalAnalyticsPage
          client={fakeClient({})}
          connection={connection}
          initialQuery={null}
          now={() => new Date('2026-10-16T12:00:00Z')}
          onNavigate={() => {}}
          requestAnalytics={async (_daemon, query) =>
            rawResponse([rawRow({ id: 'x' }), rawRow({ id: 'y', model: 'other' })], query)
          }
        />
        <div data-elsewhere="">
          <AnalyticsQueryChart response={response} />
        </div>
      </>,
    );
    try {
      const elsewhere = () => view.container.querySelector('[data-elsewhere] [data-donut]');
      expect(elsewhere()).toBeNull();
      await choose(view.container, 'cool');
      expect(elsewhere()).not.toBeNull();
      await settleUntil(
        () => view.container.querySelector('[data-fold-open-all]') !== null,
        'the page to list its sections',
        interact,
      );
      await openAllSections(view.container);
      await settleUntil(
        () => view.container.querySelector('[data-analytics-split="model"] [data-donut]') !== null,
        'the model split as a ring',
        interact,
      );
      expect(view.container.querySelector('[data-analytics-side-by-side]')).not.toBeNull();
    } finally {
      await choose(view.container, 'practical');
      await view.unmount();
    }
  });
});

function byTwo(): AnalyticsAggregateResponse {
  return agg(
    aggregateResponse('q', [group({ model: 'a' }), group({ model: 'b' })], { groupBy: ['model'], metric: 'turns' }),
  );
}
