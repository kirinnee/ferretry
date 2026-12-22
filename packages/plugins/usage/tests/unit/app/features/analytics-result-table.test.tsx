import { describe, expect, it } from 'bun:test';
import { render, run } from '@ferretry/app/testing';
import { AnalyticsMetricSchema } from '../../../../contract/index.ts';
import {
  ANALYTICS_METRIC_LABELS,
  type AnalyticsAggregateResponse,
  AnalyticsResultTable,
  analyticsMetricMeasure,
  formatMetricMeasure,
  formatUsdMicros,
} from '../../../../app/features/analytics/analytics-result-table.tsx';
import { aggregateResponse, group, measure } from '../support/analytics-query-fixtures.ts';

const asAggregate = (response: ReturnType<typeof aggregateResponse>) => response as AnalyticsAggregateResponse;
const cost = (micros: number | null, known = 1, total = 1) => ({
  equivalentApiCostUsdMicros: measure(micros, micros === null ? 0 : known, total),
});
const sum = (groups: Parameters<typeof aggregateResponse>[1], parsed = {}, aggregation: 'sum' | 'count' = 'sum') =>
  asAggregate(aggregateResponse('q', groups, { groupBy: ['model'], ...parsed }, aggregation));

const mixed = sum([
  group({ model: 'claude-sonnet' }, cost(2_000_000)),
  group({ model: 'unpriced' }, cost(null)),
  group({ model: 'claude-opus' }, cost(9_000_000)),
]);

const text = (node: unknown): string => JSON.stringify(node);
const rowTitles = (renderer: ReturnType<typeof render>) =>
  renderer.root.findAllByProps({ scope: 'row' }).map(cell => cell.props.title);
const button = (renderer: ReturnType<typeof render>, label: string) =>
  renderer.root.findAllByType('button').find(node => node.props['aria-label'] === label);

describe('the result table', () => {
  it('sorts by cost with unknown pricing last in both directions, and re-sorts on a click', () => {
    const renderer = render(<AnalyticsResultTable response={mixed} caption="Fleet cost ledger" />);
    expect(rowTitles(renderer)).toEqual(['claude-opus', 'claude-sonnet', 'unpriced', 'Total']);
    expect(text(renderer.toJSON())).toContain('Unpriced');
    expect(text(renderer.toJSON())).not.toContain('model=');
    const table = renderer.root.findByType('table');
    expect(table.props.className).toContain('min-w-[44rem]');
    expect(table.findByType('caption').children.join('')).toBe(
      'Fleet cost ledger. Sorted by Equivalent API cost descending.',
    );
    run(() => button(renderer, 'Equivalent API cost: sort ascending')?.props.onClick());
    expect(rowTitles(renderer)).toEqual(['claude-sonnet', 'claude-opus', 'unpriced', 'Total']);
    run(() => button(renderer, 'Model: sort ascending')?.props.onClick());
    expect(rowTitles(renderer)[0]).toBe('claude-opus');
    expect(button(renderer, 'Model: sort descending')).toBeDefined();
  });

  it('totals a lower bound across groups and names the stated part', () => {
    const renderer = render(
      <AnalyticsResultTable
        response={sum([group({ model: 'known' }, cost(5)), group({ model: 'partial' }, cost(null))])}
      />,
    );
    expect(rowTitles(renderer)).toEqual(['known', 'partial', 'Total']);
    expect(text(renderer.toJSON())).toContain('≥ $0.000005');
    expect(formatUsdMicros(2_500_000n)).toBe('$2.50');
    expect(formatUsdMicros(-1n)).toBe('-$0.000001');
  });

  it('shows only the group and sessions for a count, and an honest empty status', () => {
    const count = sum([group({ model: 'one' })], {}, 'count');
    const renderer = render(<AnalyticsResultTable response={count} />);
    expect(renderer.root.findAllByType('th').filter(th => th.props.scope === 'col')).toHaveLength(2);
    expect(text(renderer.toJSON())).not.toContain('Equivalent API cost');
    expect(text(renderer.toJSON())).not.toContain('tokens');
    expect(renderer.root.findAllByProps({ 'data-analytics-result-list': '' })[0]?.findAllByType('li')).toHaveLength(1);
    const empty = render(<AnalyticsResultTable response={sum([])} />);
    expect(empty.root.findByProps({ role: 'status' }).children.join('')).toContain('No groups matched');
  });

  it('reads a ledger over time in date order and names its columns by the labels', () => {
    const daily = sum([group({ day: '2026-10-13' }), group({ day: '2026-10-02' })], { groupBy: ['day'] });
    const renderer = render(<AnalyticsResultTable response={daily} />);
    expect(rowTitles(renderer)).toEqual(['2026-10-02', '2026-10-13', 'Total']);
    expect(button(renderer, 'Day: sort descending')).toBeDefined();
    const identity = render(<AnalyticsResultTable response={sum([group({ model: 'a', pricing_model: 'b' })])} />);
    expect(button(identity, 'Model · pricing model: sort ascending')).toBeDefined();
    expect(rowTitles(render(<AnalyticsResultTable response={sum([group({ model: null })])} />))).toEqual(['unknown']);
    expect(rowTitles(render(<AnalyticsResultTable response={sum([group({})])} />))).toEqual(['All sessions']);
    expect(button(render(<AnalyticsResultTable response={sum([group({})])} />), 'Group: sort ascending')).toBeDefined();
  });

  it('gives the phone a list with the cost on the right and the total last', () => {
    const renderer = render(<AnalyticsResultTable response={mixed} />);
    const list = renderer.root.findByProps({ 'data-analytics-result-list': '' });
    const items = list.findAllByType('li');
    expect(items).toHaveLength(4);
    expect(list.props.className).toContain('sm:hidden');
    expect(JSON.stringify(items[3]?.props.className)).toContain('font-semibold');
    expect(items[0]?.findAllByType('span')[1]?.children).toEqual(['$9.00']);
  });
});

describe('metric formatting', () => {
  it('formats durations as the two largest units', () => {
    const seconds = (value: number) => formatMetricMeasure('duration_wall_seconds', measure(value));
    expect(seconds(0)).toBe('0s');
    expect(seconds(-4)).toBe('0s');
    expect(seconds(38)).toBe('38s');
    expect(seconds(728)).toBe('12m 08s');
    expect(seconds(3725)).toBe('1h 02m');
    expect(seconds(3600)).toBe('1h 00m');
  });

  it('words a gap per metric and never prints a zero for it', () => {
    expect(formatMetricMeasure('cost_usd', measure(null, 0, 5))).toBe('Unpriced');
    expect(formatMetricMeasure('duration_active_seconds', measure(null, 0, 5))).toBe('Unknown');
    expect(formatMetricMeasure('cost_usd', measure(12.5, 3, 5))).toBe('≥ $12.50');
    expect(formatMetricMeasure('duration_wall_seconds', measure(90, 5, 5))).toBe('1m 30s');
    expect(formatMetricMeasure('tokens', measure(1234.56, 5, 5))).toBe('1,234.6');
    expect(formatMetricMeasure('cost_usd', measure(null, 320, 330))).toBe('Unpriced');
    expect(formatMetricMeasure('cost_usd', { ...measure(null, 320, 330), knownSum: 412.5 })).toBe('≥ $412.50');
  });

  it('labels every metric', () => {
    expect(Object.keys(ANALYTICS_METRIC_LABELS)).toEqual([...AnalyticsMetricSchema.options]);
  });

  it('reads a group in the metric unit', () => {
    const row = group({ model: 'a' }, { sessions: 4 });
    expect(analyticsMetricMeasure(row, 'cost_usd').value).toBeCloseTo(12.34);
    expect(analyticsMetricMeasure(row, 'duration_active_seconds').value).toBeCloseTo(3725);
    expect(analyticsMetricMeasure(row, 'sessions')).toEqual({ value: 4, known: 4, total: 4 });
    expect(analyticsMetricMeasure(group({}, cost(null, 0, 5)), 'cost_usd').value).toBeNull();
    const partial = analyticsMetricMeasure(
      group({}, { equivalentApiCostUsdMicros: { ...measure(null, 320, 330), knownSum: 412_500_000 } }),
      'cost_usd',
    );
    expect(partial.knownSum).toBeCloseTo(412.5);
    const perTurn = group({}, { turns: measure(50, 5, 5), activeDurationMs: measure(3_000_000, 5, 5) });
    expect(analyticsMetricMeasure(perTurn, 'duration_active_seconds_per_turn').value).toBeCloseTo(60);
  });
});

describe('the table of one metric', () => {
  const metricResponse = sum(
    [
      group({ model: 'cheap' }, cost(1_000_000, 5, 5)),
      group({ model: 'gap' }, cost(null, 0, 5)),
      group({ model: 'part' }, cost(9_000_000, 3, 5)),
    ],
    { metric: 'cost_usd' },
  );

  it('puts the metric first, the gap as words and the lower bound as a bound', () => {
    const renderer = render(<AnalyticsResultTable response={metricResponse} metric="cost_usd" />);
    const body = text(renderer.toJSON());
    expect(body).toContain('Unpriced');
    expect(body).toContain('≥ $9.00');
    expect(body).toContain('priced 3 of 5');
    expect(body).not.toContain('$0.00');
    expect(renderer.root.findAllByProps({ 'data-analytics-result-list': '' }).length).toBeGreaterThan(0);
    const headers = renderer.root
      .findAllByProps({ scope: 'col' })
      .map(th => th.findByType('button').props['aria-label']);
    expect(headers).toEqual([
      'Model: sort ascending',
      'Equivalent API cost: sort ascending',
      "At today's prices: sort descending",
      'Tokens: sort descending',
      'Sessions: sort descending',
    ]);
  });

  it('sorts by the metric, a time series by time, and totals the metric across groups', () => {
    const renderer = render(
      <AnalyticsResultTable response={sum([group({ model: 'a' }), group({ model: 'b' })])} metric="turns" />,
    );
    expect(
      renderer.root.findAllByProps({ 'aria-sort': 'descending' })[0]?.findByType('button').props['aria-label'],
    ).toBe('Turns: sort ascending');
    expect(text(renderer.toJSON())).toContain('80');
    const timed = render(
      <AnalyticsResultTable response={sum([group({ day: '2026-10-13' })], { groupBy: ['day'] })} metric="turns" />,
    );
    expect(timed.root.findAllByProps({ 'aria-sort': 'ascending' })).toHaveLength(1);
  });

  it('keeps a count to its sessions, which has no metric column', () => {
    const counted = sum([group({ model: 'a' })], { metric: 'sessions' }, 'count');
    const renderer = render(<AnalyticsResultTable response={counted} metric="sessions" />);
    expect(
      renderer.root
        .findAllByType('th')
        .map(node => (node.props.scope === 'col' ? node.findByType('button').props['aria-label'] : node.props.title)),
    ).toEqual(['Model: sort ascending', 'Sessions: sort ascending', 'a']);
  });
});
