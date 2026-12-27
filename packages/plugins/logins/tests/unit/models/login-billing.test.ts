import { describe, expect, test } from 'bun:test';
import { loginBilling, PLAN_QUOTA_SOURCES } from '../../../contract/index.ts';

describe('loginBilling: what a login IS to the money', () => {
  const cases: [string, Parameters<typeof loginBilling>[0], 'plan' | 'key'][] = [
    ['a sign-in on the host', { store: 'host' as const }, 'plan'],
    ['a sign-in Ferretry holds', { store: 'ferretry' as const }, 'plan'],
    [
      'a key whose quota source is a plan (Z.ai coding plan)',
      { store: 'environment' as const, environment: { quotaSource: 'zai-coding-plan' as const } },
      'plan',
    ],
    [
      'a key whose quota source is a plan (MiniMax token plan)',
      { store: 'environment' as const, environment: { quotaSource: 'minimax-token-plan' as const } },
      'plan',
    ],
    [
      'a key paid by use (DeepSeek balance)',
      { store: 'environment' as const, environment: { quotaSource: 'deepseek-balance' as const } },
      'key',
    ],
    [
      'a key with nothing to read',
      { store: 'environment' as const, environment: { quotaSource: 'none' as const } },
      'key',
    ],
    [
      'a key priced from its transcripts',
      { store: 'environment' as const, environment: { quotaSource: 'transcript-pricing' as const } },
      'key',
    ],
  ];
  for (const [name, login, expected] of cases)
    test(name, () => {
      expect(loginBilling(login)).toBe(expected);
    });

  test('the plan sources are exactly the two plans', () => {
    expect([...PLAN_QUOTA_SOURCES]).toEqual(['zai-coding-plan', 'minimax-token-plan']);
  });
});
