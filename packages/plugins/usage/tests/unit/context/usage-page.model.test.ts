import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { modelResolver, usagePageOf } from '../../../daemon/lib/context/usage-page.ts';

const PRICED = new Set(['claude-sonnet-5-5']);
const priced = (model: string): boolean => PRICED.has(model);
const turn = (model: string | undefined, cacheWriteTokens = 0) => ({
  turn: 1,
  at: instantFromEpochMs(Date.UTC(2026, 11, 20, 9)),
  ...(model === undefined ? {} : { model }),
  inputTokens: 1_000,
  outputTokens: 10,
  cacheWriteTokens,
});

describe('how a tool’s model name is read against the price list', () => {
  test('keeps a name the list has', () => {
    expect(modelResolver(priced, 'other')('claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
  });
  test('takes the provider off only when the whole name is not priced and the rest is', () => {
    const read = modelResolver(priced, undefined);
    expect(read('anthropic/claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
    expect(read('anthropic/claude-sonnet-9')).toBe('anthropic/claude-sonnet-9');
    expect(read('deepseek/deepseek-flash')).toBe('deepseek/deepseek-flash');
  });
  test('names the selected model where the tool names none, and none when there is none', () => {
    expect(modelResolver(priced, 'claude-sonnet-5-5')(undefined)).toBe('claude-sonnet-5-5');
    expect(modelResolver(priced, undefined)(undefined)).toBeUndefined();
  });
});

describe('the cache write of a report with no split', () => {
  test('is priced as the 5-minute one and the page says its figures are a floor', () => {
    const page = usagePageOf([turn('claude-sonnet-5-5', 400)], {});
    expect(page.ok && page.value.incompleteUsage).toBe(true);
    expect(page.ok && page.value.events[0]).toMatchObject({ cacheWrite: 400, cacheWrite5m: 400, cacheWrite1h: 0 });
  });
  test('is no floor when nothing was written to the cache', () => {
    const page = usagePageOf([turn('claude-sonnet-5-5')], {});
    expect(page.ok && page.value.incompleteUsage).toBeUndefined();
    expect(page.ok && page.value.events[0]).not.toHaveProperty('cacheWrite5m');
  });
});
