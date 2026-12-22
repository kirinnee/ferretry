import { describe, expect, test } from 'bun:test';
import { CACHE_TTL_MS, classifyMiss, durationWords, type MissCall } from '../../../daemon/lib/context/cache-miss.ts';

const call = (extra: Partial<MissCall> = {}): MissCall => ({
  at: 1_000_000,
  model: 'sonnet-x',
  billed: 10_000,
  cacheRead: 9_000,
  cacheWrite: 500,
  cacheWrite1h: 0,
  writeKnown: true,
  ...extra,
});
const miss = (extra: Partial<MissCall> = {}): MissCall => call({ cacheRead: 1_000, cacheWrite: 8_000, ...extra });
const none = { compaction: false, settingsChanged: false };

describe('why a call missed the cache', () => {
  test('a call that read most of its input from the cache is no miss, and an empty one is none either', () => {
    expect(classifyMiss(call(), call(), none)).toBeNull();
    expect(classifyMiss(call({ billed: 0, cacheRead: 0, cacheWrite: 0 }), undefined, none)).toBeNull();
  });

  test('names the first call of a ferret', () => {
    expect(classifyMiss(miss(), undefined, none)?.reason).toBe('first-call');
  });

  test('names a model switch before anything else, with both models', () => {
    const found = classifyMiss(miss({ model: 'opus-x' }), call(), { compaction: true, settingsChanged: true });
    expect(found).toMatchObject({ reason: 'model-switch' });
    expect(found?.detail).toContain('sonnet-x to opus-x');
  });

  test('a call whose model is not stated cannot be called a switch', () => {
    expect(classifyMiss(miss({ model: undefined }), call(), none)?.reason).toBe('unknown');
    expect(classifyMiss(miss(), call({ model: undefined }), none)?.reason).toBe('unknown');
  });

  test('names a compaction just before, ahead of a long gap', () => {
    expect(
      classifyMiss(miss({ at: 1_000_000 + 600_000 }), call(), { compaction: true, settingsChanged: false })?.reason,
    ).toBe('compaction');
  });

  test('names a gap longer than the cache lives: 5 minutes, or an hour after an hour-long write', () => {
    const short = classifyMiss(miss({ at: 1_000_000 + CACHE_TTL_MS.short + 40_000 }), call(), none);
    expect(short).toMatchObject({ reason: 'ttl-gap' });
    expect(short?.detail).toBe('5m 40s passed since the previous call, longer than the 5 minutes the cache lives.');
    expect(classifyMiss(miss({ at: 1_000_000 + 10 * 60_000 }), call({ cacheWrite1h: 5 }), none)).toMatchObject({
      reason: 'unknown',
    });
    const long = classifyMiss(miss({ at: 1_000_000 + CACHE_TTL_MS.long + 60_000 }), call({ cacheWrite1h: 5 }), none);
    expect(long?.detail).toBe('1h 1m passed since the previous call, longer than the 1 hour the cache lives.');
  });

  test('names a settings change, and otherwise says it does not know', () => {
    expect(classifyMiss(miss(), call(), { compaction: false, settingsChanged: true })?.reason).toBe('settings-change');
    expect(classifyMiss(miss(), call(), none)).toMatchObject({ reason: 'unknown' });
  });

  test('where the harness states no cache writes a miss is a call that read under half of its input', () => {
    const codex = (cacheRead: number): MissCall =>
      call({ writeKnown: false, cacheWrite: 0, cacheRead, billed: 10_000 });
    expect(classifyMiss(codex(9_000), codex(9_000), none)).toBeNull();
    expect(classifyMiss(codex(1_000), codex(9_000), none)?.reason).toBe('unknown');
    expect(classifyMiss(codex(0), undefined, none)?.reason).toBe('first-call');
  });

  test('puts a gap in words', () => {
    expect(durationWords(45_000)).toBe('45s');
    expect(durationWords(400_000)).toBe('6m 40s');
    expect(durationWords(3_900_000)).toBe('1h 5m');
  });

  test('Codex zero writes use read share, with no inferred Claude retention or settings cause', () => {
    const codex = call({ harness: 'codex', cachePolicy: 'read-only', cacheWrite: 0, cacheRead: 100, writeKnown: true });
    expect(classifyMiss(codex, undefined, none)?.reason).toBe('unknown');
    expect(classifyMiss({ ...codex, cacheRead: 9_000 }, codex, none)).toBeNull();
    expect(
      classifyMiss({ ...codex, at: codex.at + CACHE_TTL_MS.long * 2 }, codex, {
        compaction: true,
        settingsChanged: true,
      }),
    ).toEqual({ reason: 'unknown', detail: 'The harness reports cache reads, but no cause for this cache miss.' });
    expect(classifyMiss({ ...codex, model: 'next' }, codex, none)?.reason).toBe('model-switch');
  });
});
