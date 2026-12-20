import { describe, expect, it } from 'bun:test';
import { normalizeAnalyticsResponse, normalizeAnalyticsTokens } from '../../../contract/analytics-token-schema.ts';
import { dayAggregate, rawResponse, rawRow } from '../app/support/analytics-rows.ts';

const counts = {
  harness: 'codex',
  tokens: 1250,
  inputTokens: 1200,
  outputTokens: 50,
  cachedInputTokens: 900,
  cacheWriteInputTokens: 0,
};

describe('stored vendor conventions', () => {
  it('subtracts gross input once for Codex/Copilot and adds cache to exclusive Claude/OpenCode totals', () => {
    for (const harness of ['codex', 'copilot'])
      expect(normalizeAnalyticsTokens({ ...counts, harness }, 4)).toEqual({ inputTokens: 300, tokens: 1250 });
    for (const harness of ['claude-code', 'opencode'])
      expect(normalizeAnalyticsTokens({ ...counts, harness }, 4)).toEqual({ inputTokens: 1200, tokens: 2150 });
    expect(normalizeAnalyticsTokens({ ...counts, cacheWriteInputTokens: 100 }, 4)).toEqual({
      inputTokens: 200,
      tokens: 1250,
    });
    expect(normalizeAnalyticsTokens({ ...counts, inputTokens: 0 }, 4)).toEqual({ inputTokens: 0, tokens: 1250 });
  });

  it('keeps current figures and cache-free old figures exactly, including unknown figures', () => {
    expect(normalizeAnalyticsTokens(counts, 5)).toEqual({ inputTokens: 1200, tokens: 1250 });
    expect(normalizeAnalyticsTokens({ ...counts, cachedInputTokens: 0 }, 4)).toEqual({
      inputTokens: 1200,
      tokens: 1250,
    });
    expect(
      normalizeAnalyticsTokens(
        { ...counts, cachedInputTokens: null, cacheWriteInputTokens: null, inputTokens: null, tokens: null },
        4,
      ),
    ).toEqual({ inputTokens: null, tokens: null });
  });

  it('reserves unknown for unmeasured conventions or missing counts, keeping independently known input', () => {
    for (const row of [
      { ...counts, harness: 'unmeasured' },
      { ...counts, harness: null },
    ])
      expect(normalizeAnalyticsTokens(row, 4)).toEqual({ inputTokens: null, tokens: null });
    expect(normalizeAnalyticsTokens(counts, 3)).toEqual({ inputTokens: null, tokens: null });
    expect(normalizeAnalyticsTokens({ ...counts, outputTokens: null }, 4)).toEqual({ inputTokens: 300, tokens: 1250 });
    expect(normalizeAnalyticsTokens({ ...counts, harness: 'claude-code', cacheWriteInputTokens: null }, 4)).toEqual({
      inputTokens: 1200,
      tokens: null,
    });
    for (const row of [
      { ...counts, inputTokens: null },
      { ...counts, cacheWriteInputTokens: null },
      { ...counts, cachedInputTokens: null, cacheWriteInputTokens: 10 },
    ])
      expect(normalizeAnalyticsTokens(row, 4)).toEqual({ inputTokens: null, tokens: 1250 });
    expect(normalizeAnalyticsTokens({ ...counts, tokens: null }, 4)).toEqual({ inputTokens: 300, tokens: 1250 });
    expect(normalizeAnalyticsTokens({ ...counts, tokens: null, outputTokens: null }, 4)).toEqual({
      inputTokens: 300,
      tokens: null,
    });
    expect(normalizeAnalyticsTokens({ ...counts, harness: 'claude-code', tokens: null }, 4)).toEqual({
      inputTokens: 1200,
      tokens: 2150,
    });
    expect(normalizeAnalyticsTokens({ ...counts, harness: 'claude-code', tokens: null, inputTokens: null }, 4)).toEqual(
      {
        inputTokens: null,
        tokens: null,
      },
    );
  });
});

describe('daemon envelopes', () => {
  it('normalizes raw rows before dropping their version, preserving historical price and marking the convention', () => {
    const response = rawResponse([rawRow({ id: 'old', ...counts, equivalentApiCostUsdMicros: 123 })]);
    const old = { ...response, index: { ...response.index, schemaVersion: 4 } };
    const normalized = normalizeAnalyticsResponse(old);
    expect(normalized).toMatchObject({
      tokenSchemaVersion: 5,
      index: { schemaVersion: 4 },
      results: [{ inputTokens: 300, tokens: 1250, equivalentApiCostUsdMicros: 123 }],
    });
    expect(normalizeAnalyticsResponse(normalized)).toBe(normalized);
    expect(old.results[0]?.inputTokens).toBe(1200);
    expect(normalizeAnalyticsResponse(response)).toBe(response);
  });

  it('gates old aggregate extrema and partial sums even on a single daemon, keeping independent measures', () => {
    const current = dayAggregate('2026-10-13', 3, 2);
    const old = { ...current, index: { ...current.index, schemaVersion: 4 } };
    const normalized = normalizeAnalyticsResponse(old);
    expect(normalized.results[0]).toMatchObject({
      inputTokens: { value: null, known: 0, total: 3 },
      tokens: { value: null, known: 0, total: 3 },
      equivalentApiCostCurrentUsdMicros: { value: null, known: 0, total: 3 },
      cachedInputTokens: { value: 1, known: 3, total: 3 },
      equivalentApiCostUsdMicros: { value: null, known: 2, total: 3 },
    });
    expect(normalizeAnalyticsResponse(normalized)).toBe(normalized);
    expect(normalizeAnalyticsResponse(current)).toBe(current);
    if (old.kind !== 'aggregate') throw new Error('expected aggregate');
    const count = { ...old, aggregation: 'count' as const, parsed: { ...old.parsed, aggregation: 'count' as const } };
    expect(normalizeAnalyticsResponse(count).results).toEqual(count.results);
  });
});
