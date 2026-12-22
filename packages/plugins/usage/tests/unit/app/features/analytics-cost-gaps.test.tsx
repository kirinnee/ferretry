import { describe, expect, it } from 'bun:test';
import type { AnalyticsMeasure } from '../../../../contract/index.ts';
import { costGapReason, unpricedLabel } from '../../../../app/features/analytics/analytics-cost-gaps.ts';
import {
  type AnalyticsAggregateResponse,
  AnalyticsResultTable,
} from '../../../../app/features/analytics/analytics-result-table.tsx';
import { render } from '@ferretry/app/testing';

const measure = (value: number | null, known = 1, total = 1, knownSum?: number): AnalyticsMeasure => ({
  value,
  known,
  total,
  ...(knownSum === undefined ? {} : { knownSum }),
});

/** The shape of the owner's screenshot: 330 sessions, 320 priced, so the daemon says only a lower bound. */
const opus = {
  labels: { model: 'claude-opus-5-5' },
  sessions: 330,
  rates: { stall: 0, failure: 0, completion: 100 },
  tokens: measure(null, 320, 330, 900_000_000),
  inputTokens: measure(null, 320, 330, 800_000_000),
  outputTokens: measure(null, 320, 330, 100_000_000),
  cachedInputTokens: measure(null, 320, 330, 500_000_000),
  cacheWriteInputTokens: measure(null, 320, 330, 10_000_000),
  equivalentApiCostUsdMicros: measure(null, 320, 330, 412_500_000),
  equivalentApiCostCurrentUsdMicros: measure(null, 320, 330, 430_000_000),
  costGaps: { transcript_unresolved: 6, missing_pricing_model: 4 },
};
const sonnet = {
  ...opus,
  labels: { model: 'claude-sonnet-5-5' },
  sessions: 4,
  tokens: measure(1_000, 4, 4),
  inputTokens: measure(600, 4, 4),
  outputTokens: measure(400, 4, 4),
  cachedInputTokens: measure(0, 4, 4),
  cacheWriteInputTokens: measure(0, 4, 4),
  equivalentApiCostUsdMicros: measure(2_000_000, 4, 4),
  equivalentApiCostCurrentUsdMicros: measure(2_500_000, 4, 4),
  costGaps: undefined,
};
const unpriced = {
  ...opus,
  labels: { model: 'mystery' },
  sessions: 2,
  tokens: measure(null, 0, 2),
  equivalentApiCostUsdMicros: measure(null, 0, 2),
  equivalentApiCostCurrentUsdMicros: measure(null, 0, 2),
  costGaps: { unknown_pricing_model: 2 },
};

const response = (results: readonly unknown[]): AnalyticsAggregateResponse =>
  ({
    kind: 'aggregate',
    aggregation: 'sum',
    query: 'sum by (model)',
    results,
  }) as unknown as AnalyticsAggregateResponse;

const textOf = (node: unknown): string => JSON.stringify(node);

describe('a cost that some sessions could not state', () => {
  it('sorts by what a group is known to have cost, with groups that know nothing last', () => {
    const renderer = render(<AnalyticsResultTable response={response([unpriced, sonnet, opus])} />);
    expect(renderer.root.findAllByProps({ scope: 'row' }).map(cell => cell.props.title)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'mystery',
      'Total',
    ]);
  });

  it('adds the stated part of an incomplete group into the total, which stays a lower bound', () => {
    const renderer = render(<AnalyticsResultTable response={response([opus, sonnet, unpriced])} />);
    const total = textOf(renderer.toJSON());
    expect(total).toContain('≥ $414.50');
    expect(total).toContain('≥ $432.50');
    expect(total).toContain('12 unpriced');
    expect(total).toContain('[324/336]');
  });

  it('says why in plain words, and falls back to the reason itself', () => {
    expect(costGapReason('transcript_unresolved')).toBe('transcript not found');
    expect(costGapReason('missing_pricing_model')).toBe('no model name recorded');
    expect(costGapReason('pricing_outside_validity_window')).toBe('no price in force that day');
    expect(costGapReason('unknown')).toBe('reason not recorded');
    expect(costGapReason('some_new_reason')).toBe('some new reason');
  });

  it('counts the unpriced sessions in the label', () => {
    expect(unpricedLabel({ transcript_unresolved: 6, missing_pricing_model: 4 })).toBe('10 unpriced');
    expect(unpricedLabel({ unknown: 1 })).toBe('1 unpriced');
    expect(unpricedLabel(undefined)).toBeUndefined();
  });
});

describe('the ledger over an incomplete group', () => {
  it('shows the lower bound, the tokens and an openable list of reasons on desktop and phone', () => {
    const renderer = render(<AnalyticsResultTable response={response([opus, sonnet])} today="2026-10-31" />);
    const text = textOf(renderer.toJSON());
    expect(text).toContain('≥ $412.50');
    expect(text).toContain('≥ 900,000,000');
    expect(text).not.toContain('Unpriced');
    expect(text).toContain('10 unpriced');
    expect(text).toContain('transcript not found');
    expect(text).toContain('no model name recorded');
    expect(renderer.root.findAllByType('details').length).toBeGreaterThanOrEqual(2);
  });

  it('shows what each session cost at the time and what the same tokens cost today, and which dates', () => {
    const renderer = render(<AnalyticsResultTable response={response([sonnet])} today="2026-10-31" />);
    const text = textOf(renderer.toJSON());
    expect(text).toContain('$2.00');
    expect(text).toContain('$2.50');
    expect(text).toContain('At the time');
    expect(text).toContain('At today');
    expect(text).toContain('2026-10-31');
  });

  it('still renders an answer from a daemon that has no today-price figure', () => {
    const { equivalentApiCostCurrentUsdMicros: _omitted, ...older } = sonnet;
    const renderer = render(<AnalyticsResultTable response={response([older])} today="2026-10-31" />);
    expect(textOf(renderer.toJSON())).toContain('$2.00');
  });

  it('says how many sessions a figure at today’s prices leaves out, though every session had a price on its day', () => {
    const row = {
      ...sonnet,
      sessions: 3,
      equivalentApiCostUsdMicros: measure(50_000_000, 3, 3),
      equivalentApiCostCurrentUsdMicros: measure(null, 1, 3, 36_860_000),
    };
    const shown = render(<AnalyticsResultTable response={response([row])} metric="cost_usd" today="2026-10-31" />);
    expect(textOf(shown.toJSON())).toContain('priced 1 of 3');
  });
});
