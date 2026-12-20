import { expect, test } from 'bun:test';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { opencodeModels, opencodeProviderEnvironment } from '../../daemon/lib/models.ts';

const now = Date.parse('2026-11-26T00:00:00Z');
function fixture(options: { preferred?: string; preset?: boolean; provider?: string } = {}) {
  const provider = options.provider ?? 'deepseek';
  const logins = fakeLogins();
  logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      ...(options.preset === false ? {} : { preset: 'deepseek' }),
      env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
    },
  ]);
  const sources = ModelCatalogSourcesSchema.parse({
    catalogs: {
      deepseek: {
        id: 'deepseek',
        origin: 'file',
        label: 'DeepSeek',
        docs: 'https://example.test/models',
        verified: '2026-11-26',
        opencode: {
          models: [
            {
              id: options.preferred ?? 'deepseek-flash',
              label: 'Curated label',
              tier: 'balanced',
              default: true,
              efforts: ['high'],
            },
          ],
        },
      },
    },
    presets: [{ id: 'deepseek', catalog: 'deepseek', variables: {} }],
    discovery: {
      providers: {
        [provider]: {
          name: 'DeepSeek',
          env: ['DEEPSEEK_API_KEY'],
          models: {
            'deepseek-flash': {
              name: 'Captured Flash name',
              tool_call: true,
              reasoning: true,
              limit: { context: 123456 },
            },
            'deepseek-v4-pro': { name: 'Captured Pro name', tool_call: true },
            image: { name: 'Image model', tool_call: false },
            unknown: { name: 'Unknown tool support' },
            retired: { name: 'Retired model', tool_call: true, retires: '2026-11-25' },
            retiring: { name: 'Retiring model', tool_call: true, status: 'retiring' },
            zero: { name: 'Unstated window', tool_call: true, limit: { context: 0 } },
          },
        },
      },
    },
  });
  logins.setModelSources(sources);
  return { logins, sources };
}

test('discovery keeps exact models.dev ids and metadata separate from curated defaults and efforts', async () => {
  const f = fixture();
  const original = structuredClone(f.sources);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({
    choices: [
      { id: 'deepseek/deepseek-flash', label: 'Captured Flash name', context: 123456, reasoning: true },
      { id: 'deepseek/deepseek-v4-pro', label: 'Captured Pro name' },
      { id: 'deepseek/zero', label: 'Unstated window' },
    ],
    default: 'deepseek/deepseek-flash',
  });
  expect(f.sources).toEqual(original);
  expect((await opencodeModels(f.logins, 'key', now)).choices.every(model => model.variants === undefined)).toBe(true);
});

test('a missing exact curated default requires an explicit choice; no first model becomes default', async () => {
  const f = fixture({ preferred: 'removed/model' });
  expect((await opencodeModels(f.logins, 'key', now)).default).toBeUndefined();
  f.sources.catalogs.deepseek!.opencode!.models[0]!.id = 'deepseek/deepseek-v4-pro';
  expect((await opencodeModels(f.logins, 'key', now)).default).toBe('deepseek/deepseek-v4-pro');
});

test('provider matching uses a preset catalog or one unambiguous native variable name, never a secret value', async () => {
  const native = fixture({ preset: false });
  expect((await opencodeModels(native.logins, 'key', now)).choices[0]?.id).toBe('deepseek/deepseek-flash');
  expect((await opencodeModels(native.logins, 'key', now)).default).toBeUndefined();
  native.sources.discovery!.providers.other = { ...native.sources.discovery!.providers.deepseek! };
  expect(await opencodeModels(native.logins, 'key', now)).toEqual({ choices: [] });
  const unknownPreset = fixture({ provider: 'different-provider' });
  expect(await opencodeModels(unknownPreset.logins, 'key', now)).toEqual({ choices: [] });
});

test('missing, withheld or unavailable public discovery offers no models and reads no status or Vault', async () => {
  expect(await opencodeModels(undefined, 'key', now)).toEqual({ choices: [] });
  const f = fixture();
  expect(await opencodeModels(f.logins, 'missing', now)).toEqual({ choices: [] });
  f.logins.setTemplates([
    { id: 'key', kind: 'withheld', harness: HarnessKeySchema.parse('opencode'), variables: ['DEEPSEEK_API_KEY'] },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  const absent = fixture();
  delete absent.sources.discovery;
  expect(await opencodeModels(absent.logins, 'key', now)).toEqual({ choices: [] });
});

test('Qwen Coding Plan uses its login preset provider rather than the shared Qwen catalog', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'qwen-coding-plan',
      env: { ALIBABA_CODING_PLAN_API_KEY: '${secret:FIXTURE_KEY}' },
    },
  ]);
  f.sources.presets = [{ id: 'qwen-coding-plan', catalog: 'qwen', variables: {} }];
  f.sources.discovery!.providers = {
    alibaba: {
      name: 'Alibaba',
      env: ['DASHSCOPE_API_KEY'],
      models: { payg: { name: 'Pay as you go', tool_call: true } },
    },
    'alibaba-coding-plan': {
      name: 'Alibaba Coding Plan',
      env: ['ALIBABA_CODING_PLAN_API_KEY'],
      models: {
        'qwen3.7-plus': { name: 'Qwen Coding', tool_call: true },
      },
    },
  };
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({
    choices: [{ id: 'alibaba-coding-plan/qwen3.7-plus', label: 'Qwen Coding' }],
  });
});

const zaiProviders = {
  zai: { name: 'Z.AI', env: ['ZHIPU_API_KEY'], models: { 'glm-4.5': { name: 'GLM 4.5', tool_call: true } } },
  'zai-coding-plan': {
    name: 'Z.AI Coding Plan',
    env: ['ZHIPU_API_KEY'],
    models: {
      'glm-5.4': { name: 'GLM-5.4', tool_call: true },
      'glm-5.3-flash': { name: 'GLM-5.3-Flash', tool_call: true },
    },
  },
};

test('a z.ai login on its own provider key lists the Coding Plan provider’s models, not the pay-as-you-go ones', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'zai',
      kind: 'templates',
      harness: HarnessKeySchema.parse('claude-code'),
      preset: 'zai-glm',
      opencode: { env: { ZHIPU_API_KEY: '${secret:ZAI_API_KEY}' } },
    },
  ]);
  f.sources.presets = [{ id: 'zai-glm', catalog: 'zai', variables: {} }];
  f.sources.discovery!.providers = zaiProviders;
  expect(await opencodeModels(f.logins, 'zai', now)).toEqual({
    choices: [
      { id: 'zai-coding-plan/glm-5.4', label: 'GLM-5.4' },
      { id: 'zai-coding-plan/glm-5.3-flash', label: 'GLM-5.3-Flash' },
    ],
  });
});

test('a z.ai login made before the opencode half lists the Coding Plan models only while its one key can be mapped', async () => {
  const f = fixture();
  const login = (claude: Record<string, string>) =>
    f.logins.setTemplates([
      {
        id: 'old',
        kind: 'templates',
        harness: HarnessKeySchema.parse('claude-code'),
        preset: 'zai-glm',
        claude: { env: claude },
      },
    ]);
  f.sources.presets = [{ id: 'zai-glm', catalog: 'zai', variables: {} }];
  f.sources.discovery!.providers = zaiProviders;
  // The launch maps ZHIPU_API_KEY from this whole reference, so the list is offered...
  login({ ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' });
  expect((await opencodeModels(f.logins, 'old', now)).choices.map(choice => choice.id)).toEqual([
    'zai-coding-plan/glm-5.4',
    'zai-coding-plan/glm-5.3-flash',
  ]);
  // ...but a login holding no mappable key could not authenticate the child, so it lists nothing it cannot run.
  login({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' });
  expect(await opencodeModels(f.logins, 'old', now)).toEqual({ choices: [] });
  login({ ANTHROPIC_AUTH_TOKEN: 'Bearer ${secret:ZAI_API_KEY}' });
  expect(await opencodeModels(f.logins, 'old', now)).toEqual({ choices: [] });
});

test('a login with an opencode half and no preset is matched by that half’s variable name', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'own',
      kind: 'templates',
      harness: HarnessKeySchema.parse('claude-code'),
      opencode: { env: { DEEPSEEK_API_KEY: '${secret:MY_DEEPSEEK}' } },
    },
  ]);
  expect((await opencodeModels(f.logins, 'own', now)).choices[0]?.id).toBe('deepseek/deepseek-flash');
});

test('the provider key variables the catalog lists are the names a launch strips', async () => {
  const f = fixture();
  f.sources.discovery!.providers = { ...zaiProviders, noenv: { name: 'No env', models: {} } };
  expect(await opencodeProviderEnvironment(f.logins)).toEqual(['ZHIPU_API_KEY']);
  expect(await opencodeProviderEnvironment(undefined)).toEqual([]);
  delete f.sources.discovery;
  expect(await opencodeProviderEnvironment(f.logins)).toEqual([]);
});
