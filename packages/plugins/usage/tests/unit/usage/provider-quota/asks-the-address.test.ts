/**
 * A login with an address of its own is asked only at that address: the quota of a built-in maker is read at the maker only while the
 * login stands at the maker's own address (every address it holds, in every half). Invented keys and addresses only; nothing is sent.
 */
import { describe, expect, it } from 'bun:test';
import { planProviderQuota } from '../../../../daemon/lib/usage/provider-quota/plan.ts';
import { login, preset } from './logins.ts';

const KEY = '${secret:SOME_KEY}';
const OTHER = 'https://gateway.example.com/anthropic';
const OWN = {
  'zai-glm': 'https://api.z.ai/api/anthropic',
  deepseek: 'https://api.deepseek.com/anthropic',
  kimi: 'https://api.moonshot.ai/anthropic',
  minimax: 'https://api.minimax.io/anthropic',
  openrouter: 'https://openrouter.ai/api',
  'vercel-ai-gateway': 'https://ai-gateway.vercel.sh',
} as const;
const asked = (id: string, env: Record<string, string>, codexBaseUrl?: string) => {
  const made = login(
    `${id}-1`,
    { harness: 'claude', env, ...(codexBaseUrl === undefined ? {} : { codexProvider: { baseUrl: codexBaseUrl } }) },
    preset(id),
  );
  return planProviderQuota(made);
};
const hostOf = (plan: ReturnType<typeof planProviderQuota>) => ('hosts' in plan ? plan.hosts[0] : undefined);

describe('every built-in maker with a quota: its own address is read at the maker, another address is never sent the maker', () => {
  for (const [id, own] of Object.entries(OWN)) {
    const keyName = preset(id).keyVariable ?? 'ANTHROPIC_AUTH_TOKEN';
    it(`${id}: at its own address the quota is read as before; at another address nothing is sent to the maker, and a sentence says so`, () => {
      expect(hostOf(asked(id, { ANTHROPIC_BASE_URL: own, [keyName]: KEY }))).toBeDefined();
      const elsewhere = asked(id, { ANTHROPIC_BASE_URL: OTHER, [keyName]: KEY });
      expect(hostOf(elsewhere)).toBeUndefined();
      expect('reason' in elsewhere && elsewhere.reason).toContain('not where this login sends it');
      // A login with no address at all is the maker's own.
      expect(hostOf(asked(id, { [keyName]: KEY }))).toBeDefined();
    });
  }
});

describe('the traps: a wrong "no" is as bad as a wrong "yes"', () => {
  it('MiniMax is asked at www.minimax.io while the login stands at api.minimax.io: still allowed', () => {
    const plan = asked('minimax', { ANTHROPIC_BASE_URL: 'https://api.minimax.io/anthropic', ANTHROPIC_API_KEY: KEY });
    expect(hostOf(plan)).toBe('www.minimax.io');
  });
  it('Kimi in China (api.moonshot.cn) is asked there, as today; another address is not', () => {
    const cn = asked('kimi', { ANTHROPIC_BASE_URL: 'https://api.moonshot.cn/anthropic', ANTHROPIC_AUTH_TOKEN: KEY });
    expect(hostOf(cn)).toBe('api.moonshot.cn');
    expect(hostOf(asked('kimi', { ANTHROPIC_BASE_URL: OTHER, ANTHROPIC_AUTH_TOKEN: KEY }))).toBeUndefined();
  });
  it('a login for Codex alone has no ANTHROPIC_BASE_URL: its Codex address is the one asked', () => {
    expect(hostOf(asked('deepseek', { ANTHROPIC_AUTH_TOKEN: KEY }, 'https://api.deepseek.com/'))).toBeDefined();
    expect(hostOf(asked('deepseek', { ANTHROPIC_AUTH_TOKEN: KEY }, 'https://gateway.example.com/v1'))).toBeUndefined();
  });
  it('an address of another program is none of the login’s: the quota is read as without it', () => {
    for (const other of [
      { DATABASE_URL: 'postgres://db.example.com/app' },
      { DATABASE_URL: '${secret:DATABASE_URL}' },
      { JIRA_BASE_URL: 'https://jira.example.com' },
    ] as readonly Record<string, string>[])
      for (const [id, own] of Object.entries(OWN).filter(([maker]) => maker !== 'vercel-ai-gateway')) {
        const env = { ANTHROPIC_BASE_URL: own, [preset(id).keyVariable ?? 'ANTHROPIC_AUTH_TOKEN']: KEY };
        expect(hostOf(asked(id, { ...env, ...other })), id).toBe(hostOf(asked(id, env)) as string);
      }
    const env = { ANTHROPIC_AUTH_TOKEN: KEY, DEEPSEEK_BASE_URL: OTHER };
    expect(hostOf(asked('deepseek', env))).toBeUndefined();
  });
  it('an address that is a secret reference cannot be read: it is another address', () => {
    expect(
      hostOf(asked('deepseek', { ANTHROPIC_BASE_URL: '${secret:WHERE}', ANTHROPIC_AUTH_TOKEN: KEY })),
    ).toBeUndefined();
  });
  it('one address of several elsewhere is enough: the Codex half at a gateway, the Claude half at the maker', () => {
    const plan = asked(
      'zai-glm',
      { ANTHROPIC_BASE_URL: OWN['zai-glm'], ANTHROPIC_AUTH_TOKEN: KEY },
      'https://gateway.example.com/v1',
    );
    expect(hostOf(plan)).toBeUndefined();
  });
  it('the other way round, and as Add login makes it: Claude Code at a gateway, the Codex half left at the maker', () => {
    const codexAt = {
      'zai-glm': 'https://api.z.ai/api/v1',
      deepseek: 'https://api.deepseek.com/',
      kimi: 'https://api.moonshot.ai/v1',
      minimax: 'https://api.minimax.io/v1',
      openrouter: 'https://openrouter.ai/api/v1',
    } as const;
    for (const [id, codex] of Object.entries(codexAt)) {
      const keyName = preset(id).keyVariable as string;
      for (const address of [OTHER, '${secret:WHERE}', 'https://${secret:A}.${secret:B}/x']) {
        const plan = asked(id, { ANTHROPIC_BASE_URL: address, [keyName]: KEY }, codex);
        expect('reason' in plan && plan.reason, `${id} at ${address}`).toContain('more than one address');
      }
      expect(
        hostOf(asked(id, { ANTHROPIC_BASE_URL: OWN[id as keyof typeof OWN], [keyName]: KEY }, codex)),
        id,
      ).toBeDefined();
    }
  });
});
