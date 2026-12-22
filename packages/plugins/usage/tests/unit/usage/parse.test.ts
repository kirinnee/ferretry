import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import * as F from './provider-quota/fixtures.ts';
import * as P from '../../../daemon/lib/quota/parse.ts';

const NOW = F.NOW_MS;
const iso = instantFromEpochMs;
const quota = (parsed: P.QuotaParse) => (parsed.kind === 'quota' ? parsed.quota : undefined);
const windowOf = (parsed: P.QuotaParse, label: string) => quota(parsed)?.windows.find(window => window.label === label);

test('Z.ai: the sooner reset is the 5-hour window, the later the weekly one, tool calls are a separate allowance', () => {
  const zai = quota(P.parseZai(F.ZAI_QUOTA));
  expect(zai?.windows.map(window => [window.label, window.usedPercent])).toEqual([
    ['5h', 64],
    ['week', 31],
    ['tools', 12],
  ]);
  expect(zai?.windows[0]?.resetsAt).toBe(iso(NOW + 2 * 3_600_000));
  expect(windowOf(P.parseZai(F.ZAI_QUOTA), 'tools')).toMatchObject({ unit: 'requests', used: 120, limit: 1000 });
  expect(P.parseZai({ data: { limits: [{ type: 'TIME_LIMIT', percentage: 100 }] } })).toMatchObject({
    quota: { exhausted: false },
  });
  expect(P.parseZai({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 100 }] } })).toMatchObject({
    quota: { exhausted: true },
  });
});

test('MiniMax: the usage counts are what REMAINS, a percent reply is read as remaining, a bad key is a refusal', () => {
  const counted = P.parseMinimax(F.MINIMAX_REMAINS, NOW);
  expect([
    windowOf(counted, '5h')?.used,
    windowOf(counted, '5h')?.usedPercent,
    windowOf(counted, 'week')?.usedPercent,
  ]).toEqual([300, 20, 80]);
  const percent = P.parseMinimax(F.MINIMAX_REMAINS_PERCENT, NOW);
  expect([windowOf(percent, '5h')?.usedPercent, windowOf(percent, 'week')?.usedPercent]).toEqual([20, 60]);
  expect(windowOf(percent, '5h')?.resetsAt).toBe(iso(NOW + 3_600_000));
  expect(P.parseMinimax(F.MINIMAX_LOGIN_FAIL, NOW)).toEqual({ kind: 'rejected' });
});

test('balances: DeepSeek prefers dollars, Moonshot names its currency, Vercel reads a string, a spent account is exhausted', () => {
  expect(quota(P.parseDeepseek(F.DEEPSEEK_BALANCE))?.balance).toEqual({ amount: 12.5, currency: 'USD' });
  expect(quota(P.parseDeepseek({ is_available: false, balance_infos: [] }))?.exhausted).toBe(true);
  expect(quota(P.parseMoonshot(F.MOONSHOT_BALANCE, 'CNY'))?.balance).toEqual({ amount: 49.58894, currency: 'CNY' });
  expect(quota(P.parseVercel(F.VERCEL_CREDITS))?.balance).toEqual({ amount: 95.5, currency: 'USD' });
  expect(quota(P.parseVercel({ balance: '0' }))?.exhausted).toBe(true);
});

test('keys: OpenRouter and LiteLLM show spend against a limit, a key with no limit shows only the spend', () => {
  const keyed = P.parseOpenRouter(F.OPENROUTER_KEY);
  expect([windowOf(keyed, 'key')?.usedPercent, windowOf(keyed, 'month')?.used, quota(keyed)?.balance?.amount]).toEqual([
    42, 4.2, 5.8,
  ]);
  expect(quota(P.parseOpenRouter(F.OPENROUTER_KEY_UNLIMITED))?.windows.map(window => window.label)).toEqual(['month']);
  const lite = P.parseLitellm(F.LITELLM_KEY_INFO);
  expect([windowOf(lite, 'key')?.usedPercent, quota(lite)?.balance?.amount, windowOf(lite, 'key')?.resetsAt]).toEqual([
    25,
    37.5,
    iso(Date.parse('2026-11-01T00:00:00.000Z')),
  ]);
});

test('a missing, negative, over-100 or non-numeric field stays unknown, never 0; a reply of the wrong shape is malformed', () => {
  const zai = (percentage: unknown) =>
    windowOf(P.parseZai({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage }] } }), '5h');
  expect([zai(150)?.usedPercent, zai(-1)?.usedPercent, zai('abc')?.usedPercent, zai(undefined)?.usedPercent]).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(zai('12')?.usedPercent).toBe(12);
  expect(
    P.parseDeepseek({ balance_infos: [{ currency: 'xyz1', total_balance: 5 }], is_available: true }),
  ).toMatchObject({ quota: { windows: [] } });
  expect(
    quota(P.parseDeepseek({ balance_infos: [{ currency: 'xyz1', total_balance: 5 }], is_available: true }))?.balance,
  ).toBeUndefined();
  for (const reply of [undefined, null, 5, 'x', [], {}]) {
    for (const parse of [P.parseZai, P.parseDeepseek, P.parseOpenRouter, P.parseLitellm, P.parseVercel])
      expect(parse(reply)).toEqual({ kind: 'malformed' });
  }
});
