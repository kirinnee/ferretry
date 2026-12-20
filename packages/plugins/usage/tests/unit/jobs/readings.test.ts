import { describe, expect, test } from 'bun:test';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import {
  LoginIdSchema,
  ProviderQuotaReadingSchema,
  UsageLoginReadingSchema,
  UsageReadingsRequestSchema,
} from '../../../contract/index.ts';
import { usageLoginReading, usageReadCadences } from '../../../daemon/lib/jobs/steady-reads.ts';

const LOGIN = LoginIdSchema.parse('work');
const AT = '2026-12-19T19:00:00.000Z';
const provider = ProviderQuotaReadingSchema.parse({
  source: 'zai-coding-plan',
  via: 'endpoint',
  windows: [{ label: 'week', usedPercent: 96 }],
  exhausted: false,
  unverified: false,
  at: AT,
});

describe('the Usage job policy and provenance', () => {
  test('busy logins get 15 seconds and idle logins an hour, once per requested login', () => {
    expect(usageReadCadences({ logins: ['busy', 'idle', 'busy'], busy: ['busy', 'not-requested'] })).toEqual([
      { login: 'busy', everyMs: 15_000 },
      { login: 'idle', everyMs: 3_600_000 },
    ]);
  });

  test('a native reading retains its timestamp inside the reading without claiming freshness', () => {
    const native = sampleLogin('work', {
      usage: { fiveHour: { usedPercent: 20 }, weekly: { usedPercent: 30 }, source: 'codex-rollout', at: provider.at },
    });
    expect(UsageLoginReadingSchema.parse(usageLoginReading(LOGIN, native, provider))).toEqual({
      login: 'work',
      reading: native.usage,
      source: 'cached-native',
    });
  });

  test('a native reading without a timestamp never gets one', () => {
    const native = sampleLogin('work', { usage: { fiveHour: {}, weekly: {} } });
    expect(usageLoginReading(LOGIN, native)).toEqual({
      login: 'work',
      reading: native.usage,
      source: 'cached-native',
    });
  });

  test('only an endpoint measurement supplies provider freshness', () => {
    const native = sampleLogin('work', { store: 'environment' });
    const result = UsageLoginReadingSchema.parse(usageLoginReading(LOGIN, native, provider));
    expect(result.source).toBe('provider');
    expect(result.freshAt).toBe(AT);
    expect(result.reading?.weekly.usedPercent).toBe(96);
    expect(result.reading?.provider).toEqual(provider);
    for (const via of ['transcript', 'unknown'] as const)
      expect(usageLoginReading(LOGIN, native, { ...provider, via }).freshAt).toBeUndefined();
  });

  test('an unmeasured provider or missing login stays unknown', () => {
    expect(usageLoginReading(LOGIN, sampleLogin('work', { store: 'environment' }))).toEqual({
      login: 'work',
      source: 'provider',
    });
    expect(usageLoginReading(LOGIN, undefined)).toEqual({ login: 'work', source: 'cached-native' });
  });

  test('the request boundary refuses invalid ids, extra fields and unbounded login lists', () => {
    expect(UsageReadingsRequestSchema.safeParse({ logins: [''], busy: [] }).success).toBe(false);
    expect(UsageReadingsRequestSchema.safeParse({ logins: ['work'], busy: [], force: true }).success).toBe(false);
    expect(UsageReadingsRequestSchema.safeParse({ logins: Array(257).fill('work'), busy: [] }).success).toBe(false);
  });
});
