/**
 * A login with an address of its own is asked only at that address: the Test, the list of models and the first look at a new login
 * all make ONE plan (`planProviderProbe`), so the key of a login at a gateway never goes to the maker the preset names. Every built-in
 * maker, at its own address and at another one; invented keys and addresses; no request is sent.
 */
import { describe, expect, it } from 'bun:test';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { planProviderProbe, presetMakerHosts } from '../../../daemon/lib/provider-probe/plan.ts';
import { spendHostsOf } from '../../../daemon/lib/credentials/spend-secret.ts';
import { CredentialSchema } from '../../support/credential.ts';
import type { ProviderPreset } from '../../../daemon/lib/presets/schema.ts';

const GATEWAY = 'https://gateway.example.com/v1';
const KEY = '${secret:SOME_GATEWAY_KEY}';

/** The makers whose Test is a request to a host the preset writes out in full (the others take the login's own address). */
const testedAtMaker = (): readonly ProviderPreset[] =>
  builtInPresets().filter(
    preset =>
      (preset.test.kind === 'request' || preset.test.kind === 'inference') &&
      !preset.test.url.startsWith('{') &&
      !preset.test.url.includes('{'),
  );

const login = (preset: ProviderPreset, extra: Record<string, string>) => {
  const test = preset.test;
  if (test.kind !== 'request' && test.kind !== 'inference') throw new Error('no key variable');
  return CredentialSchema.parse({
    store: 'environment',
    harness: test.keyVariable.startsWith('OPENAI') || test.keyVariable.endsWith('MISTRAL_API_KEY') ? 'codex' : 'claude',
    env: { [test.keyVariable]: KEY, ...extra },
  });
};
const hostsOf = (plan: ReturnType<typeof planProviderProbe>): readonly string[] | undefined =>
  'hosts' in plan ? plan.hosts : undefined;

describe('every built-in maker is asked at its own address, and only there', () => {
  const makers = testedAtMaker();
  it('reads a good number of makers (a preset that drops out of this list must be noticed)', () => {
    expect(makers.length).toBeGreaterThanOrEqual(15);
  });
  for (const preset of makers) {
    it(`${preset.id}: no address, or its own: asked at the maker as before; another address (a gateway): nothing is sent to the maker, and one sentence says so`, () => {
      const atMaker = hostsOf(planProviderProbe(preset, login(preset, {})));
      expect(atMaker, `${preset.id} with no address of its own`).toBeDefined();
      expect([...presetMakerHosts(preset)]).toContain(atMaker?.[0]);

      for (const name of ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) {
        const elsewhere = planProviderProbe(preset, login(preset, { [name]: GATEWAY }));
        // Either it is not sent at all, or it goes to the login's OWN address and to nobody else.
        const sentTo = hostsOf(elsewhere);
        if (sentTo === undefined) {
          expect('reason' in elsewhere && elsewhere.reason, `${preset.id} at ${name}`).toContain('does not Test it at');
        } else {
          expect(sentTo, `${preset.id} at ${name}`).toEqual(['gateway.example.com']);
        }
      }
    });
  }
});

describe('the traps: a wrong "no" is as bad as a wrong "yes"', () => {
  const preset = (id: string): ProviderPreset => builtInPresets().find(entry => entry.id === id) as ProviderPreset;

  it('a login at the maker’s own address, written out, is still asked there (DeepSeek, MiniMax, Kimi in China)', () => {
    for (const [id, address] of [
      ['deepseek', 'https://api.deepseek.com/anthropic'],
      ['minimax', 'https://api.minimax.io/anthropic'],
      ['kimi', 'https://api.moonshot.cn/anthropic'],
    ] as const)
      expect(
        hostsOf(planProviderProbe(preset(id), login(preset(id), { ANTHROPIC_BASE_URL: address }))),
        id,
      ).toBeDefined();
  });

  it('a login for Codex alone has no ANTHROPIC_BASE_URL: its own address is the one asked, and another is not sent the maker', () => {
    const deepseek = preset('deepseek');
    const codex = (env: Record<string, string>) =>
      CredentialSchema.parse({ store: 'environment', harness: 'codex', env: { ANTHROPIC_AUTH_TOKEN: KEY, ...env } });
    expect(hostsOf(planProviderProbe(deepseek, codex({ OPENAI_BASE_URL: 'https://api.deepseek.com/' })))).toBeDefined();
    expect(hostsOf(planProviderProbe(deepseek, codex({ OPENAI_BASE_URL: GATEWAY })))).toBeUndefined();
  });

  it('an address that is a secret reference cannot be read: it is another address, the key is not sent to the maker', () => {
    const deepseek = preset('deepseek');
    const plan = planProviderProbe(deepseek, login(deepseek, { ANTHROPIC_BASE_URL: '${secret:WHERE_IT_GOES}' }));
    expect(hostsOf(plan)).toBeUndefined();
  });

  it('one address elsewhere in any half is enough: the Claude half at the maker, the Codex half at a gateway', () => {
    const zai = preset('zai-glm');
    const plan = planProviderProbe(
      zai,
      CredentialSchema.parse({
        store: 'environment',
        harness: 'claude',
        claude: { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: KEY } },
        codex: { env: { OPENAI_BASE_URL: GATEWAY } },
      }),
    );
    expect(hostsOf(plan)).toBeUndefined();
  });

  it('Anthropic and OpenAI, whose presets ask for no address: an added address counts too', () => {
    for (const id of ['anthropic-api-key', 'openai-api-key']) {
      const maker = preset(id);
      expect(hostsOf(planProviderProbe(maker, login(maker, {}))), id).toBeDefined();
      const plan = planProviderProbe(maker, login(maker, { OPENAI_BASE_URL: GATEWAY, ANTHROPIC_BASE_URL: GATEWAY }));
      const sentTo = hostsOf(plan);
      expect(sentTo === undefined || sentTo[0] === 'gateway.example.com', id).toBe(true);
    }
  });
});

describe('the quota twin (spend-secret.ts) says the same: the maker’s quota host only while the login stands at the maker', () => {
  const view = (address: string | undefined) =>
    ({
      store: 'environment',
      environment: {
        preset: { id: 'deepseek' },
        quotaSource: 'deepseek-balance',
        variables: [
          { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['K'] },
          ...(address === undefined ? [] : [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: address }]),
        ],
      },
    }) as never;
  const catalog = {
    presets: [
      {
        id: 'deepseek',
        origin: 'built-in',
        detect: { hosts: ['api.deepseek.com'], variables: [], keyPrefixes: [] },
        variables: [],
      },
    ],
  } as never;
  it('own address or none: the quota host is allowed; a gateway: only the gateway', () => {
    expect([...spendHostsOf(view(undefined), catalog)]).toContain('api.deepseek.com');
    expect([...spendHostsOf(view('https://api.deepseek.com/anthropic'), catalog)]).toContain('api.deepseek.com');
    expect([...spendHostsOf(view(GATEWAY), catalog)]).toEqual(['gateway.example.com']);
  });
});
