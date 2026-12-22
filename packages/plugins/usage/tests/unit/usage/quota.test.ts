import { describe, expect, test } from 'bun:test';
import type { AuthorizedOutcome } from '@ferretry/core-vault/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { QUOTAS_STATE } from '../../../contract/index.ts';
import { buildQuota } from '../../../daemon/lib/quota/index.ts';
import { planProviderQuota } from '../../../daemon/lib/quota/plan.ts';
import { ProviderQuotaService, StateProviderQuotas } from '../../../daemon/lib/quota/service.ts';
import { NOW_MS, ZAI_QUOTA } from './provider-quota/fixtures.ts';
import { login, preset } from './provider-quota/logins.ts';

// biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
const KEY = '${secret:K}';
const GLM = login(
  'glm',
  { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: KEY } },
  preset('zai-glm'),
);
const completion = (payload: unknown): AuthorizedOutcome => ({ kind: 'completion', payload });

function reader(
  first: AuthorizedOutcome,
  options: {
    spend?: () => { usdMicros: number; sessions: number; unpriced: number } | undefined;
    saved?: StateProviderQuotas;
  } = {},
) {
  const clock = { t: NOW_MS };
  const sent: string[] = [];
  const state = { next: first };
  const service = new ProviderQuotaService({
    logins: async () => [GLM],
    authorizer: {
      send: async loginId => {
        sent.push(loginId);
        return state.next;
      },
    },
    clock: { nowMs: () => clock.t },
    ...options,
  });
  return {
    service,
    clock,
    sent,
    answer: (outcome: AuthorizedOutcome) => {
      state.next = outcome;
    },
  };
}

describe('a provider quota read', () => {
  test('is made once a minute however many watch, and shares a read in flight', async () => {
    const { service, clock, sent } = reader(completion(ZAI_QUOTA));
    await Promise.all([service.watch(), service.watch()]);
    clock.t += 59_000;
    await service.watch();
    expect(sent).toHaveLength(1);
    clock.t += 1_000;
    await service.watch();
    expect(sent).toHaveLength(2);
  });

  test.each([
    [{ kind: 'status', status: 401 }, 'refused this login’s key'],
    [{ kind: 'secret_missing' }, 'not in the secret store'],
    [{ kind: 'status', status: 500 }, 'did not answer'],
    [{ kind: 'timeout' }, 'did not answer'],
    [completion({ nothing: 'useful' }), 'Ferretry cannot read'],
  ] as const)(
    'that fails (%j) says why and falls back to this month’s transcript cost, else unknown',
    async (outcome, words) => {
      const priced = reader(outcome, { spend: () => ({ usdMicros: 5_000_000, sessions: 3, unpriced: 1 }) });
      await priced.service.watch();
      expect(priced.service.peek('glm')).toMatchObject({
        via: 'transcript',
        note: expect.stringContaining(words),
        spend: { amountUsd: 5, sessions: 3, unpriced: 1, since: '2026-10-01T00:00:00.000Z' },
      });
      const nothing = reader(outcome, { spend: () => ({ usdMicros: 0, sessions: 2, unpriced: 2 }) });
      await nothing.service.watch();
      expect(nothing.service.peek('glm')).toMatchObject({ via: 'unknown', note: expect.stringContaining(words) });
    },
  );

  test('backs off by doubling after a failure, and keeps the last endpoint reading through a blip, but not past a refusal', async () => {
    const { service, clock, sent, answer } = reader(completion(ZAI_QUOTA));
    await service.watch();
    const first = service.peek('glm');
    answer({ kind: 'unreachable' });
    clock.t += 60_000;
    await service.watch();
    expect(service.peek('glm')).toEqual(first);
    clock.t += 119_000;
    await service.watch();
    expect(sent).toHaveLength(2);
    clock.t += 1_000;
    answer({ kind: 'status', status: 403 });
    await service.watch();
    expect(sent).toHaveLength(3);
    expect(service.peek('glm')).toMatchObject({ via: 'unknown', note: expect.stringContaining('refused') });
  });

  test('says a local model has no quota, a login with no endpoint is counted from transcripts, and a failing spend counts as none', async () => {
    const local = new ProviderQuotaService({
      logins: async () => [login('l', {}, preset('ollama-codex'))],
      authorizer: { send: async () => ({ kind: 'refused' }) },
      clock: { nowMs: () => NOW_MS },
    });
    await local.watch();
    expect(local.peek('l')).toMatchObject({ via: 'unknown', note: 'A local model has no quota and no bill.' });
    const failing = new ProviderQuotaService({
      logins: async () => [login('a', {}, preset('anthropic-api-key'))],
      authorizer: { send: async () => ({ kind: 'refused' }) },
      clock: { nowMs: () => NOW_MS },
      spend: () => {
        throw new Error('index');
      },
    });
    await failing.watch();
    expect(failing.peek('a')).toMatchObject({ via: 'unknown', note: expect.stringContaining('no quota endpoint') });
  });

  test('never rejects a watch when the logins cannot be listed', async () => {
    const service = new ProviderQuotaService({
      logins: async () => {
        throw new Error('down');
      },
      authorizer: { send: async () => ({ kind: 'refused' }) },
      clock: { nowMs: () => NOW_MS },
    });
    await expect(service.watch()).resolves.toBeUndefined();
  });

  test('restarts from the saved readAt, and still caches when saving fails', async () => {
    const folder = new MemoryStateFolder();
    const saved = new StateProviderQuotas(folder.port([QUOTAS_STATE]));
    const a = reader(completion(ZAI_QUOTA), { saved });
    await a.service.watch();
    const b = reader({ kind: 'unreachable' }, { saved });
    b.clock.t += 30_000;
    await b.service.watch();
    expect(b.sent).toHaveLength(0);
    expect(b.service.peek('glm')).toEqual(a.service.peek('glm'));
    const full = async (): Promise<never> => {
      throw new Error('disk');
    };
    const disk = { read: full, write: full } as unknown as StatePort;
    const broken = reader(completion(ZAI_QUOTA), { saved: new StateProviderQuotas(disk) });
    await broken.service.watch();
    expect(broken.service.peek('glm')?.via).toBe('endpoint');
  });
});

describe('the key goes only to its own provider', () => {
  const planned = (variables: Record<string, string>, from = preset('deepseek'), codexBaseUrl?: string) =>
    planProviderQuota({
      ...login('x', { env: variables, ...(codexBaseUrl ? { codexProvider: { baseUrl: codexBaseUrl } } : {}) }, from),
    });

  test('a sibling host of the login’s own is related; another host is refused unless the preset ships with Ferretry', () => {
    const minimax = login(
      'm',
      { env: { ANTHROPIC_BASE_URL: 'https://api.minimax.io/anthropic', ANTHROPIC_API_KEY: KEY } },
      { ...preset('minimax'), origin: 'file' },
    );
    expect(planProviderQuota(minimax)).toMatchObject({ hosts: ['www.minimax.io'], variable: 'ANTHROPIC_API_KEY' });
    expect(planned({ ANTHROPIC_BASE_URL: 'https://x.test', ANTHROPIC_AUTH_TOKEN: KEY })).toMatchObject({
      hosts: ['api.deepseek.com'],
    });
    expect(
      planned(
        { ANTHROPIC_BASE_URL: 'https://x.test', ANTHROPIC_AUTH_TOKEN: KEY },
        { ...preset('deepseek'), origin: 'file' },
      ),
    ).toHaveProperty('reason');
    expect(
      planned(
        { ANTHROPIC_BASE_URL: 'https://x.test', ANTHROPIC_AUTH_TOKEN: KEY },
        { ...preset('deepseek'), origin: 'file' },
        'https://api.deepseek.com/v1',
      ),
    ).toHaveProperty('hosts');
  });

  test('a key held by a mainland Moonshot login goes to the mainland host', () => {
    const kimi = (host: string) =>
      planned({ ANTHROPIC_BASE_URL: `https://${host}/anthropic`, ANTHROPIC_AUTH_TOKEN: KEY }, preset('kimi'));
    expect(kimi('api.moonshot.cn')).toMatchObject({ hosts: ['api.moonshot.cn'] });
    expect(kimi('api.moonshot.ai')).toMatchObject({ hosts: ['api.moonshot.ai'] });
  });

  test('a login of the preset’s Codex half gives the preset’s secret under its own variable, and no other key', () => {
    const codex = (key: string) => planned({ DEEPSEEK_KEY: key, OTHER: '${secret:OTHER}' });
    expect(codex('${secret:DEEPSEEK_API_KEY}')).toMatchObject({ variable: 'DEEPSEEK_KEY' });
    expect(codex('${secret:ELSEWHERE}')).toHaveProperty('reason');
  });

  test('a key that is not one whole secret reference, or a proxy with no plain base URL, plans nothing', () => {
    expect(
      planned({ ANTHROPIC_BASE_URL: 'https://api.deepseek.com', ANTHROPIC_AUTH_TOKEN: 'plain-text' }),
    ).toHaveProperty('reason');
    expect(planProviderQuota(login('p', { env: { ANTHROPIC_AUTH_TOKEN: KEY } }, preset('litellm')))).toEqual({
      reason: 'This login has no plain ANTHROPIC_BASE_URL to ask its proxy at.',
    });
    expect(
      planProviderQuota(
        login(
          'p',
          { env: { ANTHROPIC_BASE_URL: 'http://localhost:4000', ANTHROPIC_AUTH_TOKEN: KEY } },
          preset('litellm'),
        ),
      ),
    ).toMatchObject({ hosts: ['localhost:4000'] });
  });

  test('a Moonshot login on the mainland platform reads yuan from its own host', () => {
    const plan = planned(
      { ANTHROPIC_BASE_URL: 'https://api.moonshot.cn/anthropic', ANTHROPIC_AUTH_TOKEN: KEY },
      preset('kimi'),
    );
    expect(plan).toMatchObject({ hosts: ['api.moonshot.cn'] });
    expect('parse' in plan && plan.parse({ code: 0, data: { available_balance: 3 } }, NOW_MS)).toMatchObject({
      quota: { balance: { currency: 'CNY' } },
    });
  });
});

describe('the quota the daemon serves', () => {
  test('sums the index rows once for a watch of many logins, holds them five seconds, and answers from disk before any read', async () => {
    const env = (id: string) =>
      sampleLogin(id, {
        store: 'environment',
        environment: {
          preset: { id: 'openrouter', label: 'OpenRouter', docs: 'https://example.test' },
          variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['K'], set: true }],
          quotaSource: 'transcript-pricing',
          missingSecrets: [],
          test: { available: false, reason: 'fixture' },
        },
      });
    const logins = fakeLogins([env('a'), env('b')]);
    const clock = { t: NOW_MS };
    const folder = new MemoryStateFolder();
    let reads = 0;
    const row = (agent: string, cost: number | null) =>
      ({ agent, createdAt: instantFromEpochMs(NOW_MS - 1_000), equivalentApiCostUsdMicros: cost }) as never;
    const quota = buildQuota({
      kernel: {
        clock: { nowMs: () => clock.t },
        state: folder.port([QUOTAS_STATE]),
        jobs: { add: () => undefined },
      } as never,
      logins,
      spentRows: () => {
        reads += 1;
        return [row('a', 2_000_000), row('a', null), row('b', 1_000_000)];
      },
      authorize: async (...args) => logins.authorizeFetch(...(args as Parameters<typeof logins.authorizeFetch>)),
    });
    await quota.watch();
    expect(reads).toBe(1);
    expect(quota.peek('a')).toMatchObject({ via: 'transcript', spend: { amountUsd: 2, sessions: 2, unpriced: 1 } });
    expect(quota.peek('b')).toMatchObject({ spend: { amountUsd: 1, sessions: 1 } });
    clock.t += 61_000;
    await quota.watch();
    expect(reads).toBe(2);
    const fresh = buildQuota({
      kernel: {
        clock: { nowMs: () => clock.t },
        state: folder.port([QUOTAS_STATE]),
        jobs: { add: () => undefined },
      } as never,
      logins,
      spentRows: () => [],
      authorize: async () => ({ kind: 'refused' }),
    });
    expect(fresh.peek('a')).toBeUndefined();
    expect((await fresh.quota('a'))?.spend?.amountUsd).toBe(2);
  });
});
