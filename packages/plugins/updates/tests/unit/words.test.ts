import { describe, expect, test } from 'bun:test';
import {
  DaemonUpdateViewSchema,
  isNoReleaseYet,
  isNoReleaseYetReason,
  noReleaseYetSentence,
  planUpdate,
} from '../../contract/index.ts';

const standalone = { kind: 'standalone', directory: '/opt/ferretry' } as const;
const failed = (reason: string, extra: Record<string, unknown> = {}) =>
  DaemonUpdateViewSchema.parse({
    current: '5.0.0',
    method: standalone,
    plan: planUpdate(standalone, { product: 'ferretry', clientName: 'fy' }),
    check: { state: 'failed', checkedAt: '2026-10-18T09:00:00.000Z', reason, ...extra },
    available: false,
    midTurn: 0,
    autoInstall: false,
    job: null,
  });

describe('"no release yet"', () => {
  test('the sentence takes its number from the running version', () => {
    expect(noReleaseYetSentence('5.0.0')).toBe('No 5.x release found yet. This looks like a test build.');
    expect(noReleaseYetSentence('5.0.0-rc.1')).toBe('No 5.x release found yet. This looks like a test build.');
    expect(noReleaseYetSentence('6.2.1')).toBe('No 6.x release found yet. This looks like a test build.');
  });
  test('a check is "no release yet" only for that reason, for this version, with no earlier good answer', () => {
    expect(isNoReleaseYet(failed(noReleaseYetSentence('5.0.0')))).toBe(true);
    expect(isNoReleaseYet(failed('GitHub answered 403'))).toBe(false);
    expect(isNoReleaseYet(failed(noReleaseYetSentence('6.0.0')))).toBe(false);
    const known = {
      lastKnown: { checkedAt: '2026-10-17T09:00:00.000Z', latest: { version: '5.0.0', url: 'https://example.com/v5' } },
    };
    expect(isNoReleaseYet(failed(noReleaseYetSentence('5.0.0'), known))).toBe(false);
    expect(isNoReleaseYetReason(noReleaseYetSentence('5.0.0'), '5.0.0')).toBe(true);
  });
});
