import { describe, expect, test } from 'bun:test';
import type { AnalyticsResponse } from '../../../contract/index.ts';
import { renderAnalytics } from '../../../cli/lib/render.ts';
import { aggregateResponse, group, measure as cell } from '../app/support/analytics-query-fixtures.ts';
import { rawResponse, rawRow } from '../app/support/analytics-rows.ts';

const DASH = '—';

describe('number formats', () => {
  test('a table shortens counts, picks the largest time unit, keeps cheap costs visible and shows what is not whole', () => {
    const response = aggregateResponse('sum by (model)', [
      group(
        { model: 'x' },
        {
          inputTokens: cell(1_500),
          outputTokens: cell(7),
          cachedInputTokens: cell(3_200_000_000),
          cacheWriteInputTokens: cell(5, 3, 40),
          tokens: cell(-2_500_000),
          equivalentApiCostUsdMicros: cell(12_340),
          turns: cell(null, 0, 4),
          durationMs: cell(45_000),
          activeDurationMs: cell(3_725_000),
          timeToFirstOutputMs: cell(125_000),
          contextEndPercent: cell(5),
        },
      ),
    ]);
    const row =
      renderAnalytics(response)
        .split('\n')
        .find(line => line.startsWith('model=x')) ?? '';
    expect(row.split(/\s{2,}/u).slice(2, 13)).toEqual([
      '1.5k',
      '7',
      '3.2b',
      '5[3/40]',
      '-2.5m',
      '$0.0123',
      `${DASH}[0/4]`,
      '45s',
      '1h02m',
      '2m05s',
      '5.00%',
    ]);
  });

  test('rounds a fraction, a short time, a share and a cost to what is worth reading', () => {
    const cells = (values: Parameters<typeof group>[1]): string[] =>
      (
        renderAnalytics(aggregateResponse('sum by (model)', [group({ model: 'x' }, values)]))
          .split('\n')
          .find(line => line.startsWith('model=x')) ?? ''
      ).split(/\s{2,}/u);
    const first = cells({
      tokens: cell(7.25),
      equivalentApiCostUsdMicros: cell(12_340_000),
      turns: cell(null, 2, 2),
      durationMs: cell(250.4),
      contextEndPercent: cell(12.34),
    });
    expect([first[6], first[7], first[8], first[9], first[12]]).toEqual(['7.3', '$12.34', DASH, '250ms', '12.3%']);
    const second = cells({ equivalentApiCostUsdMicros: cell(1_234_000), contextEndPercent: cell(-12.34) });
    expect([second[7], second[12]]).toEqual(['$1.234', '-12.3%']);
  });

  test('a table lines its columns up under a rule and leaves no blanks at a line’s end', () => {
    const lines = renderAnalytics(
      aggregateResponse('count by (model)', [group({ model: 'long-name' }), group({ model: 'x' })], {}, 'count'),
    ).split('\n');
    const at = lines.findIndex(line => line.startsWith('GROUP'));
    const column = lines[at]?.indexOf('SESSIONS') ?? -1;
    expect(lines[at + 1]).toMatch(/^─+ {2}─{8} {2}/u);
    for (const line of lines.slice(at + 2, at + 4)) expect(line.slice(column - 2, column + 1)).toMatch(/^ {2}\d$/u);
    expect(lines.filter(line => line !== line.trimEnd())).toEqual([]);
  });
});

describe('renderAnalytics', () => {
  test('marks legacy token rankings incomplete, including when the returned page was not truncated', () => {
    const base = rawResponse([
      rawRow({
        id: 'legacy',
        harness: 'codex',
        inputTokens: 1200,
        cachedInputTokens: 900,
        cacheWriteInputTokens: 0,
        outputTokens: 50,
        tokens: 1250,
      }),
    ]);
    const old = {
      ...base,
      parsed: { ...base.parsed, metric: 'tokens_input' as const },
      index: { ...base.index, schemaVersion: 4 },
    };
    expect(renderAnalytics(old)).toContain('Ranking incomplete');
    expect(renderAnalytics({ ...old, index: { ...old.index, schemaVersion: 5 } })).not.toContain('Ranking incomplete');
  });

  test('an aggregate prints the costliest group first, unknown cost last, ties by sessions then label', () => {
    const response = aggregateResponse('sum by (model)', [
      group({ model: 'unknown-cost' }, { equivalentApiCostUsdMicros: cell(null, 0, 5) }),
      group({ model: 'b-cheap' }, { equivalentApiCostUsdMicros: cell(1_000_000, 5, 5) }),
      group({ model: 'a-cheap' }, { equivalentApiCostUsdMicros: cell(1_000_000, 5, 5) }),
      group({ model: 'z-few' }, { sessions: 2, equivalentApiCostUsdMicros: cell(1_000_000, 5, 5) }),
      group({ model: 'dear' }, { equivalentApiCostUsdMicros: cell(9_000_000, 5, 5) }),
      group({ model: null }, { equivalentApiCostUsdMicros: cell(null, 0, 5) }),
    ]);
    const lines = renderAnalytics(response).split('\n');
    const order = lines.filter(line => /^model=/u.test(line)).map(line => line.split(/\s{2,}/u)[0]);
    expect(order).toEqual([
      'model=dear',
      'model=a-cheap',
      'model=b-cheap',
      'model=z-few',
      `model=${DASH}`,
      'model=unknown-cost',
    ]);
    expect(lines[0]).toBe('All sessions: 20 indexed, 27 matched');
    expect(lines[1]).toBe('Query: sum by (model)');
    expect(lines.join('\n')).toContain('EQUIV API COST');
    expect(lines.at(-1)).toContain('a comparison, not a bill');
  });

  test('a count prints sessions and rates only, in the order the engine gave', () => {
    const response = aggregateResponse('count', [group({}, { sessions: 3 }), group({ day: 'd' })], {}, 'count');
    const text = renderAnalytics(response);
    expect(text).toContain('GROUP  SESSIONS  STALL  FAIL   DONE');
    expect(text).toContain('all');
    expect(text).not.toContain('EQUIV API COST');
  });

  test('an aggregate with no groups, and a raw answer with no rows, say nothing matched', () => {
    expect(renderAnalytics(aggregateResponse('sum', []))).toContain('No sessions match the query.');
    expect(renderAnalytics(rawResponse([]))).toContain('No sessions match the query.');
  });

  test('a raw answer lists each session, dashes what is unknown, and says when it was cut short', () => {
    const response = rawResponse(
      [
        rawRow({ id: 's1' }),
        rawRow({
          id: 's2',
          status: null,
          agent: null,
          model: null,
          harness: null,
          label: null,
          tokens: null,
          equivalentApiCostUsdMicros: null,
          turns: null,
          durationMs: null,
          activeDurationMs: null,
        }),
      ],
      '',
      true,
    );
    const text = renderAnalytics(response);
    expect(text).toContain('Query: (none)');
    expect(text).toContain('s1');
    expect(text).toContain('Flaky test fix');
    expect(text).toMatch(/s2 +— +— +— +— +— +— +— +— +— +—/u);
    expect(text).toContain('Showing 100 of 2 rows; add a filter.');
  });

  test('the footer says how complete the index is, with pending sources, errors and a running backfill', () => {
    const base = rawResponse([rawRow({ id: 's1' })]);
    const plain = renderAnalytics(base);
    expect(plain).toContain('Token index: 10/10 sessions known; 10/10 transcript sources indexed.');
    expect(plain).not.toContain('Token backfill');
    const troubled: AnalyticsResponse = {
      ...base,
      index: { ...base.index, pendingTranscriptSources: 3, sourceErrors: 2, refreshing: true },
    };
    const text = renderAnalytics(troubled);
    expect(text).toContain('transcript sources indexed (3 pending), 2 errors.');
    expect(text).toContain('Token backfill is running in the daemon.');
  });
});
