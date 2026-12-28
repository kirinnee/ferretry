/**
 * A login with an address of its own is asked only at that address: the Test, the list of models and the first look at a new login
 * all make ONE plan (`planProviderProbe`), so the key of a login at a gateway never goes to the maker the preset names. Every built-in
 * maker, at its own address and at another one; invented keys and addresses; no request is sent.
 */
import { describe, expect, it } from 'bun:test';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { planProviderProbe, presetMakerHosts } from '../../../daemon/lib/provider-probe/plan.ts';
import { spendHostsOf } from '../../../daemon/lib/credentials/spend-secret.ts';
import { credentialFromPreset } from '../../../daemon/lib/presets/login.ts';
import { credentialEnvironmentView } from '../../../daemon/lib/provider-probe/environment-view.ts';
import { presetView } from '../../../daemon/lib/provider-probe/presets.ts';
import { CredentialSchema } from '../../support/credential.ts';
import { filledEnv } from '../../support/preset-env.ts';
import { hasMaker } from '../../../contract/index.ts';
import type { ProviderPreset } from '../../../daemon/lib/presets/schema.ts';

const GATEWAY = 'https://gateway.example.com/v1';
const KEY = '${secret:SOME_GATEWAY_KEY}';

/** The makers whose Test is a request to a host the preset writes (the others take the login's own address). */
const testedAtMaker = (): readonly ProviderPreset[] =>
  builtInPresets().filter(
    preset => (preset.test.kind === 'request' || preset.test.kind === 'inference') && !preset.test.url.startsWith('{'),
  );

/** A value for every `{NAME}` a Test's address and body leave open. */
const resourceOf = (text: string): Record<string, string> =>
  Object.fromEntries([...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => [name as string, 'acme']));

const login = (preset: ProviderPreset, extra: Record<string, string>) => {
  const test = preset.test;
  if (test.kind !== 'request' && test.kind !== 'inference') throw new Error('no key variable');
  return CredentialSchema.parse({
    store: 'environment',
    harness: test.keyVariable.startsWith('OPENAI') || test.keyVariable.endsWith('MISTRAL_API_KEY') ? 'codex' : 'claude',
    env: {
      ...resourceOf(test.kind === 'inference' ? test.url + test.body : test.url),
      [test.keyVariable]: KEY,
      ...extra,
    },
  });
};
const hostsOf = (plan: ReturnType<typeof planProviderProbe>): readonly string[] | undefined =>
  'hosts' in plan ? plan.hosts : undefined;

describe('every built-in maker is asked at its own address, and only there', () => {
  const makers = testedAtMaker();
  it('reads a good number of makers (a preset that drops out of this list must be noticed)', () => {
    expect(makers.map(maker => maker.id)).toEqual(
      expect.arrayContaining(['azure-openai', 'microsoft-foundry-api-key']),
    );
    expect(makers.length).toBeGreaterThanOrEqual(11);
  });
  for (const preset of makers) {
    it(`${preset.id}: no address, or its own: asked at the maker as before; another address (a gateway): nothing is sent to the maker, and one sentence says so`, () => {
      const atMaker = hostsOf(planProviderProbe(preset, login(preset, {})));
      expect(atMaker, `${preset.id} with no address of its own`).toBeDefined();
      expect(presetMakerHosts(preset, login(preset, {}).env)).toContain(atMaker?.[0] as string);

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

/** A login as Add login makes it from the preset, with every half it offers, and then one address changed. */
type Made = ReturnType<typeof credentialFromPreset>;
const setClaude =
  (value: string, name = 'ANTHROPIC_BASE_URL') =>
  (made: Made) => {
    const copy = structuredClone(made) as { env?: Record<string, string>; claude?: { env?: Record<string, string> } };
    if (copy.claude === undefined) copy.env = { ...copy.env, [name]: value };
    else copy.claude.env = { ...copy.claude.env, [name]: value };
    return copy as Made;
  };
const setCodex = (baseUrl: string) => (made: Made) => {
  const copy = structuredClone(made) as { codexProvider?: { baseUrl?: string }; codex?: typeof copy };
  const provider = copy.codex?.codexProvider ?? copy.codexProvider;
  if (provider === undefined) return undefined;
  provider.baseUrl = baseUrl;
  return copy as Made;
};

const ELSEWHERE: Readonly<Record<string, (made: Made) => Made | undefined>> = {
  'Claude Code at a gateway, every other half left at the maker': setClaude(GATEWAY),
  'an address that is a secret': setClaude('${secret:WHERE_IT_GOES}'),
  'an address made of two secrets': setClaude('https://${secret:ONE}.${secret:TWO}/x'),
  'an address with a name and a password in it': setClaude('https://name:pass-word-1234@gateway.example.com/v1'),
  'a host that only begins like a maker': setClaude('https://api.deepseek.com.example.net/anthropic'),
  'a server on this computer': setClaude('http://127.0.0.1:8080'),
  'an address for a tool of OpenAI beside it': setClaude(GATEWAY, 'OPENAI_BASE_URL'),
  'Codex at a gateway, Claude Code left at the maker': setCodex(GATEWAY),
};

describe('a login as it is made, with all its halves: one address elsewhere is enough', () => {
  const catalog = { presets: builtInPresets().map(entry => presetView(entry)) };
  const own = ['gateway.example.com', '127.0.0.1:8080', 'api.deepseek.com.example.net'];
  const allowanceOf = (made: Made): readonly string[] => {
    const environment = credentialEnvironmentView(made, builtInPresets(), new Set());
    return [...spendHostsOf({ id: 'x', store: 'environment', environment } as never, catalog)];
  };
  // A maker that is asked at the login's own address has no other place to protect.
  const makers = builtInPresets().filter(
    entry => (entry.test.kind === 'request' || entry.test.kind === 'inference') && !entry.test.url.startsWith('{'),
  );
  for (const maker of makers) {
    const made = credentialFromPreset(maker, { env: filledEnv(maker) });
    it(`${maker.id}: asked at its own address, with every half it offers`, () => {
      expect(hostsOf(planProviderProbe(maker, made))).toBeDefined();
    });
    for (const [what, change] of Object.entries(ELSEWHERE)) {
      const moved = change(made);
      if (moved === undefined) continue;
      it(`${maker.id}, ${what}: neither the Test nor the allowance reaches the maker`, () => {
        for (const host of hostsOf(planProviderProbe(maker, moved)) ?? []) expect(own).toContain(host);
        for (const host of allowanceOf(moved)) expect(own).toContain(host);
      });
    }
  }

  const others = {
    DATABASE_URL: 'https://db.example.com/app',
    JIRA_BASE_URL: 'https://jira.example.com',
    GITHUB_API_BASE: 'https://github.example.com/api',
    SENTRY_URL: 'https://sentry.example.com',
  };
  // One row for each maker: together they grow with the list of makers.
  for (const maker of makers.filter(entry => hasMaker(entry.id)))
    it(`${maker.id}: an address of another program is none of the login’s: asked as without it, and the allowance is the maker’s hosts alone`, () => {
      const made = credentialFromPreset(maker, { env: filledEnv(maker) });
      for (const [name, value] of Object.entries({ ...others, HIDDEN_BASE_URL: '${secret:DATABASE_URL}' })) {
        const beside = setClaude(value, name)(made);
        const onTop = { ...made, env: { ...made.env, [name]: value } } as Made;
        for (const login of [beside, onTop]) {
          expect(hostsOf(planProviderProbe(maker, login)), `${maker.id} ${name}`).toEqual(
            hostsOf(planProviderProbe(maker, made)),
          );
          expect(allowanceOf(login), `${maker.id} ${name}`).toEqual(allowanceOf(made));
        }
      }
      // An address of the maker's own name counts as ever.
      const word = { deepseek: 'DEEPSEEK', kimi: 'MOONSHOT', openrouter: 'OPENROUTER' }[maker.id];
      if (word !== undefined)
        expect(hostsOf(planProviderProbe(maker, setClaude(GATEWAY, `${word}_BASE_URL`)(made)))).toBeUndefined();
    });

  it('a login of no maker says where it stands by any name, as before', () => {
    const gateway = builtInPresets().find(entry => entry.id === 'custom-gateway') as ProviderPreset;
    const made = credentialFromPreset(gateway, { env: filledEnv(gateway) });
    expect(allowanceOf(setClaude('https://gateway.example.com/v1', 'XY_BASE_URL')(made))).toEqual([
      'gateway.example.com',
    ]);
    expect(allowanceOf(setClaude('https://other.example.com/v1', 'XY_BASE_URL')(made))).toEqual([]);
  });

  it('the allowance of a maker with a quota holds its host while every half stands at the maker', () => {
    const paired = {
      deepseek: 'api.deepseek.com',
      'zai-glm': 'api.z.ai',
      minimax: 'www.minimax.io',
      openrouter: 'openrouter.ai',
    };
    for (const [id, host] of Object.entries(paired)) {
      const maker = builtInPresets().find(entry => entry.id === id) as ProviderPreset;
      expect(allowanceOf(credentialFromPreset(maker, { env: filledEnv(maker) })), id).toContain(host);
    }
  });

  it('a gateway of the person’s own with two different addresses is asked at neither, and the sentence says why', () => {
    const gateway = builtInPresets().find(entry => entry.id === 'custom-gateway') as ProviderPreset;
    const made = credentialFromPreset(gateway, { env: filledEnv(gateway) });
    expect(hostsOf(planProviderProbe(gateway, made))).toEqual(['gateway.example.com']);
    const plan = planProviderProbe(gateway, setClaude('https://other.example.com/v1', 'OPENAI_BASE_URL')(made));
    expect(plan).toMatchObject({ code: 'not_testable', reason: expect.stringContaining('more than one address') });
  });

  it('a long name or path is no secret: Azure, a gateway and LiteLLM are asked at their own long address', () => {
    const makerOf = (id: string) => builtInPresets().find(entry => entry.id === id) as ProviderPreset;
    const asked = (id: string, env: Record<string, string>) => {
      const maker = makerOf(id);
      return hostsOf(planProviderProbe(maker, credentialFromPreset(maker, { env: { ...filledEnv(maker), ...env } })));
    };
    for (const name of ['contoso-ai-platform-prod-westeurope-002', 'acme-production-openai-eastus2-01'])
      expect(asked('azure-openai', { AZURE_OPENAI_RESOURCE: name })).toEqual([`${name}.openai.azure.com`]);
    const longHost = 'my-long-company-gateway-prod-us-east-2.internal.example.com';
    const longPath = 'https://gateway.example.net/v1/0123456789abcdef0123456789abcdef/my-gw/anthropic';
    for (const id of ['custom-gateway', 'litellm']) {
      expect(asked(id, { ANTHROPIC_BASE_URL: `https://${longHost}/llm/anthropic` }), id).toEqual([longHost]);
      expect(asked(id, { ANTHROPIC_BASE_URL: longPath }), id).toEqual(['gateway.example.net']);
      expect(asked(id, { ANTHROPIC_BASE_URL: longPath.replace('//', '//name:word@') }), id).toBeUndefined();
    }
    expect(asked('deepseek', { ANTHROPIC_BASE_URL: longPath })).toBeUndefined();
  });

  it('a maker’s sister host is the maker for its quota, as the quota read says too', () => {
    const maker = builtInPresets().find(entry => entry.id === 'openrouter') as ProviderPreset;
    const made = credentialFromPreset(maker, { env: filledEnv(maker) });
    expect(allowanceOf(setClaude('https://eu.openrouter.ai/api')(made) as Made)).toContain('openrouter.ai');
  });
});
