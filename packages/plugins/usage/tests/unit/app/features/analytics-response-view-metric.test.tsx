import { describe, expect, it } from 'bun:test';

import { AnalyticsResponseView } from '../../../../app/features/analytics/analytics-response-view.tsx';
import { aggregateResponse, group } from '../support/analytics-query-fixtures.ts';
import { rawResponse, rawRow } from '../support/analytics-rows.ts';
import { render } from '@ferretry/app/testing';
import { mergeAnalyticsResponses } from '../../../../contract/analytics-merge.ts';

const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'children' in node)
    return textOf((node as { children: unknown }).children);
  return '';
};

describe('AnalyticsResponseView with a metric', () => {
  it('marks a mixed-fleet token ranking incomplete when an older daemon discarded the real winner', () => {
    const parsed = { groupBy: [], matchers: [], metric: 'tokens_input' as const };
    const old = rawResponse(
      [
        rawRow({
          id: 'old-gross',
          harness: 'codex',
          inputTokens: 1200,
          cachedInputTokens: 900,
          cacheWriteInputTokens: 0,
          outputTokens: 50,
          tokens: 1250,
        }),
      ],
      'tokens_input',
      true,
    );
    const current = rawResponse([rawRow({ id: 'new-500', inputTokens: 500 })], 'tokens_input');
    if (old.kind !== 'raw' || current.kind !== 'raw') throw new Error('expected raw fixture responses');
    // The older daemon discarded an uncached 700-token row before returning its gross 1,200-token row.
    const response = mergeAnalyticsResponses([
      { ...old, parsed, limit: 1, scope: { ...old.scope, matched: 2 }, index: { ...old.index, schemaVersion: 4 } },
      { ...current, parsed, limit: 1 },
    ]);
    const body = textOf(render(<AnalyticsResponseView response={response} />).toJSON());
    expect(body).toContain('Ranking incomplete');
    expect(body).toContain('new-500');
  });

  it('shows each raw session by the asked metric, a gap as Unknown', () => {
    const response = {
      ...rawResponse(
        [rawRow({ id: 'a', durationMs: 90_000 }), rawRow({ id: 'b', durationMs: null })],
        'duration_wall_seconds',
      ),
      parsed: { groupBy: [], matchers: [], metric: 'duration_wall_seconds' },
    } as never;
    const body = textOf(render(<AnalyticsResponseView response={response} />).toJSON());
    expect(body).toContain('1m 30s');
    expect(body).toContain('Unknown');
    expect(body).toContain('Wall time');
  });

  it('draws the chart above an aggregate only when asked', () => {
    const response = aggregateResponse('sum(turns) by (model)', [group({ model: 'a' })], {
      groupBy: ['model'],
      metric: 'turns',
    });
    expect(JSON.stringify(render(<AnalyticsResponseView response={response} chart />).toJSON())).toContain('Turns');
    expect(render(<AnalyticsResponseView response={response} />).root.findAllByType('figure')).toHaveLength(0);
    expect(
      render(<AnalyticsResponseView response={response} chart />).root.findAllByType('figure').length,
    ).toBeGreaterThan(0);
  });
});
