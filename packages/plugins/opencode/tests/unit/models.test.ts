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

/** The default install holds no models.dev discovery until the signed document arrives: the hosted catalog answers. */
function hostedFixture(
  options: { halves?: Record<string, unknown>; preset?: string; catalog?: string; noHalf?: boolean } = {},
) {
  const logins = fakeLogins();
  logins.setTemplates([
    {
      id: 'zai-key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: options.preset ?? 'zai-glm',
      ...(options.noHalf === true ? {} : { opencode: { env: { ZHIPU_API_KEY: '${secret:ZAI_API_KEY}' } } }),
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' } },
    },
  ]);
  const model = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    label: id.toUpperCase(),
    tier: 'balanced',
    efforts: [],
    ...extra,
  });
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: {
        zai: {
          id: 'zai',
          origin: 'built-in',
          label: 'GLM / Z.ai',
          docs: 'https://example.test/zai',
          verified: '2026-12-01',
          ...(options.halves ?? {
            claude: {
              models: [model('glm-5.4', { default: true, context: 1000000, reasoning: true }), model('glm-5.3-flash')],
            },
          }),
        },
      },
      presets: [{ id: options.preset ?? 'zai-glm', catalog: options.catalog ?? 'zai', variables: {} }],
    }),
  );
  return logins;
}

test('with no discovery a z.ai login lists the hosted catalog as OpenCode provider ids', async () => {
  expect(await opencodeModels(hostedFixture(), 'zai-key', now)).toEqual({
    choices: [
      { id: 'zai-coding-plan/glm-5.4', label: 'GLM-5.4', context: 1000000, reasoning: true },
      { id: 'zai-coding-plan/glm-5.3-flash', label: 'GLM-5.3-FLASH' },
    ],
    default: 'zai-coding-plan/glm-5.4',
  });
});

test('the hosted fallback prefers the OpenCode half and keeps an id that already names its provider', async () => {
  const half = (id: string) => ({ models: [{ id, label: id, tier: 'best', efforts: [], default: true }] });
  const both = hostedFixture({ halves: { claude: half('c'), opencode: half('zai-coding-plan/o') } });
  expect(await opencodeModels(both, 'zai-key', now)).toEqual({
    choices: [{ id: 'zai-coding-plan/o', label: 'zai-coding-plan/o' }],
    default: 'zai-coding-plan/o',
  });
});

test('a Claude or Codex half is never prefixed into OpenCode ids unless the preset has a verified mapping (the Vercel preset would offer vercel/claude-code/anthropic/claude-opus-5.5)', async () => {
  const half = (id: string) => ({ models: [{ id, label: id, tier: 'best', efforts: [], default: true }] });
  const vercel = hostedFixture({
    halves: { claude: half('claude-code/anthropic/claude-opus-5.5'), codex: half('openai/gpt-6') },
    preset: 'vercel-ai-gateway',
  });
  expect(await opencodeModels(vercel, 'zai-key', now)).toEqual({ choices: [] });
  const codexOnly = hostedFixture({ halves: { codex: half('x') } });
  expect(await opencodeModels(codexOnly, 'zai-key', now)).toEqual({ choices: [] });
});

test('the hosted fallback offers nothing without a catalog or a half to read', async () => {
  const f = hostedFixture({ catalog: 'missing' });
  expect(await opencodeModels(f, 'zai-key', now)).toEqual({ choices: [] });
  const noHalf = hostedFixture({
    halves: { gemini: { models: [{ id: 'g', label: 'g', tier: 'best', default: true }] } },
  });
  expect(await opencodeModels(noHalf, 'zai-key', now)).toEqual({ choices: [] });
});

test('a presetless login with no discovery has no provider to name, so it offers nothing', async () => {
  const f = fixture({ preset: false });
  delete f.sources.discovery;
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
});

test('the Z.ai coding-plan preset maps to its own models.dev provider when discovery is present', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'zai-glm',
      opencode: { env: { ZHIPU_API_KEY: '${secret:FIXTURE_KEY}' } },
    },
  ]);
  f.sources.presets = [{ id: 'zai-glm', catalog: 'zai', variables: {} }];
  f.sources.discovery!.providers = {
    zai: { name: 'Z.AI', env: ['ZHIPU_API_KEY'], models: { payg: { name: 'Pay', tool_call: true } } },
    'zai-coding-plan': {
      name: 'Z.AI Coding Plan',
      env: ['ZHIPU_API_KEY'],
      models: { 'glm-5.4': { name: 'GLM-5.4', tool_call: true } },
    },
  };
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({
    choices: [{ id: 'zai-coding-plan/glm-5.4', label: 'GLM-5.4' }],
  });
});

test('a borrowed Claude id the Coding Plan provider does not list (pay-as-you-go glm-5.3-flashx) is never prefixed into a choice or the default', async () => {
  const claude = {
    models: [
      { id: 'glm-5.3-flashx', label: 'GLM-5.3-FLASHX', tier: 'balanced', efforts: [], default: true },
      { id: 'glm-5.4', label: 'GLM-5.4', tier: 'best', efforts: [] },
    ],
  };
  expect(await opencodeModels(hostedFixture({ halves: { claude } }), 'zai-key', now)).toEqual({
    choices: [{ id: 'zai-coding-plan/glm-5.4', label: 'GLM-5.4' }],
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

test('a DeepSeek login lists its models at DeepSeek, and none at another address, where OpenCode is not started', async () => {
  const f = fixture();
  const at = (address: string) =>
    f.logins.setTemplates([
      {
        id: 'ds',
        kind: 'templates',
        harness: HarnessKeySchema.parse('claude-code'),
        preset: 'deepseek',
        env: { DEEPSEEK_API_KEY: '${secret:MY_DEEPSEEK}', ANTHROPIC_BASE_URL: address },
      },
    ]);
  at('https://api.deepseek.com/anthropic');
  expect((await opencodeModels(f.logins, 'ds', now)).choices[0]?.id).toBe('deepseek/deepseek-flash');
  at('https://gateway.example.com/anthropic');
  expect(await opencodeModels(f.logins, 'ds', now)).toEqual({ choices: [] });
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

test('with no discovery a z.ai login that gives OpenCode no key lists nothing, and one that maps its Claude key lists the catalog', async () => {
  // Made before the opencode half, with a Claude key that is not one whole reference: nothing authenticates the child.
  const none = hostedFixture({ noHalf: true });
  none.setTemplates([
    {
      id: 'zai-key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('claude-code'),
      preset: 'zai-glm',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: 'Bearer ${secret:ZAI_API_KEY}' } },
    },
  ]);
  expect(await opencodeModels(none, 'zai-key', now)).toEqual({ choices: [] });
  // Made before the half, with one whole reference its preset maps: the launch hands OpenCode that key, so the list is offered.
  const mapped = await opencodeModels(hostedFixture({ noHalf: true }), 'zai-key', now);
  expect(mapped.choices.map(choice => choice.id)).toEqual(['zai-coding-plan/glm-5.4', 'zai-coding-plan/glm-5.3-flash']);
});

test('the hosted fallback keeps one choice for a bare id and the same id already qualified, and the default stays on it', async () => {
  const half = {
    models: [
      { id: 'o', label: 'first', tier: 'best', efforts: [] },
      { id: 'zai-coding-plan/o', label: 'second', tier: 'best', efforts: [], default: true },
    ],
  };
  expect(await opencodeModels(hostedFixture({ halves: { opencode: half } }), 'zai-key', now)).toEqual({
    choices: [{ id: 'zai-coding-plan/o', label: 'first' }],
    default: 'zai-coding-plan/o',
  });
});

test('a preset login whose OpenCode half sets a variable its provider does not read lists nothing', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'zai',
      kind: 'templates',
      harness: HarnessKeySchema.parse('claude-code'),
      preset: 'zai-glm',
      opencode: { env: { OTHER_API_KEY: '${secret:ZAI_API_KEY}' } },
    },
  ]);
  f.sources.presets = [{ id: 'zai-glm', catalog: 'zai', variables: {} }];
  f.sources.discovery!.providers = zaiProviders;
  expect(await opencodeModels(f.logins, 'zai', now)).toEqual({ choices: [] });
});

/** A login whose OpenCode half is valid but holds only `names`, as whole references. */
const holding = (preset: string, ...names: string[]) =>
  [
    {
      id: 'zai-key',
      kind: 'templates' as const,
      harness: HarnessKeySchema.parse('claude-code'),
      preset,
      opencode: { env: Object.fromEntries(names.map(name => [name, '${secret:SOME_KEY}'])) },
    },
  ] as never;

test('with no discovery a valid half that holds only ANOTHER provider’s key lists nothing for the selected provider', async () => {
  const f = hostedFixture();
  f.setTemplates(holding('zai-glm', 'DEEPSEEK_API_KEY'));
  expect(await opencodeModels(f, 'zai-key', now)).toEqual({ choices: [] });
  // The provider's own key (with another one beside it) lists.
  f.setTemplates(holding('zai-glm', 'DEEPSEEK_API_KEY', 'ZHIPU_API_KEY'));
  expect((await opencodeModels(f, 'zai-key', now)).choices.length).toBeGreaterThan(0);
});

/** A hosted fixture (no discovery) whose preset names `catalog`, which holds `halves`. */
function hostedWith(preset: string, catalog: string, halves: Record<string, unknown>) {
  const logins = fakeLogins();
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: {
        [catalog]: {
          id: catalog,
          origin: 'built-in',
          label: catalog,
          docs: 'https://example.test/m',
          verified: '2026-12-01',
          ...halves,
        },
      },
      presets: [{ id: preset, catalog, variables: {} }],
    }),
  );
  return logins;
}

test('with no discovery every preset-backed hosted half needs ITS provider’s key, and a provider we cannot name a key for lists nothing', async () => {
  const half = { opencode: { models: [{ id: 'm', label: 'M', tier: 'best', efforts: [], default: true }] } };
  const cases = [
    ['xai', 'xai', 'XAI_API_KEY', 'xai/m'],
    ['mistral', 'mistral', 'MISTRAL_API_KEY', 'mistral/m'],
    ['google-gemini', 'google-gemini', 'GEMINI_API_KEY', 'google/m'],
    ['google-gemini', 'google-gemini', 'GOOGLE_GENERATIVE_AI_API_KEY', 'google/m'],
    ['qwen-coding-plan', 'qwen', 'ALIBABA_CODING_PLAN_API_KEY', 'alibaba-coding-plan/m'],
  ] as const;
  for (const [preset, catalog, variable, id] of cases) {
    const f = hostedWith(preset, catalog, half);
    f.setTemplates(holding(preset, variable));
    expect((await opencodeModels(f, 'zai-key', now)).choices.map(choice => choice.id)).toEqual([id]);
    f.setTemplates(holding(preset, 'OTHER_API_KEY'));
    expect(await opencodeModels(f, 'zai-key', now)).toEqual({ choices: [] });
  }
  // No key list for the provider (a gateway the table does not know): nothing is offered rather than a guess.
  const unknown = hostedWith('litellm', 'gateway', half);
  unknown.setTemplates(holding('litellm', 'GATEWAY_API_KEY'));
  expect(await opencodeModels(unknown, 'zai-key', now)).toEqual({ choices: [] });
});

test('with discovery a catalog-backed login that holds only another provider’s key lists nothing (the preset-free path too)', async () => {
  const f = fixture();
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'deepseek',
      opencode: { env: { OTHER_API_KEY: '${secret:OTHER_API_KEY}' } },
    },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  // The same login with the provider's own key lists.
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'deepseek',
      opencode: { env: { OTHER_API_KEY: '${secret:OTHER_API_KEY}', DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' } },
    },
  ]);
  expect((await opencodeModels(f.logins, 'key', now)).choices.length).toBeGreaterThan(0);
});

test('a login holding only a provider’s account or resource METADATA lists nothing; it needs an actual key or token, for every kind of environment', async () => {
  const f = fixture({ preset: false });
  // The provider's env list names metadata beside its key (models.dev: AZURE_RESOURCE_NAME, CLOUDFLARE_ACCOUNT_ID, *_BASE_URL).
  f.sources.discovery!.providers.deepseek!.env = [
    'DEEPSEEK_ACCOUNT_ID',
    'DEEPSEEK_BASE_URL',
    'DEEPSEEK_RESOURCE_NAME',
    'DEEPSEEK_API_KEY',
  ];
  const give = (shape: 'env' | 'opencode', env: Record<string, string>) =>
    f.logins.setTemplates([
      {
        id: 'key',
        kind: 'templates',
        harness: HarnessKeySchema.parse('opencode'),
        ...(shape === 'env' ? { env } : { opencode: { env } }),
      },
    ]);
  const metadata = {
    DEEPSEEK_ACCOUNT_ID: 'acct-1',
    DEEPSEEK_BASE_URL: 'https://example.test',
    DEEPSEEK_RESOURCE_NAME: 'res',
  };
  for (const shape of ['env', 'opencode'] as const) {
    give(shape, metadata);
    expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] }); // no provider is even matched by a metadata name
    give(shape, { ...metadata, DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' });
    expect((await opencodeModels(f.logins, 'key', now)).choices.length).toBeGreaterThan(0);
  }
});

test('a preset or catalog names the provider, and metadata alone still lists nothing (the legacy shared environment too)', async () => {
  const f = fixture();
  f.sources.discovery!.providers.deepseek!.env = ['DEEPSEEK_BASE_URL', 'DEEPSEEK_API_KEY'];
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'deepseek',
      env: { DEEPSEEK_BASE_URL: 'https://api.deepseek.com' },
    },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'deepseek',
      env: { DEEPSEEK_BASE_URL: 'https://api.deepseek.com', DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
    },
  ]);
  expect((await opencodeModels(f.logins, 'key', now)).choices.length).toBeGreaterThan(0);
  // The same login at another address: OpenCode is not started on it, so nothing is listed.
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'deepseek',
      env: { DEEPSEEK_BASE_URL: 'https://example.test', DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
    },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
});

test('Bedrock: a bearer token alone lists; a key id alone does not; the key id with its secret does (an explicit credential rule, not a suffix)', async () => {
  const f = fixture({ preset: false, provider: 'amazon-bedrock' });
  // The provider's env list, as models.dev gives it: the key pair, the region (metadata) and the bearer token.
  f.sources.discovery!.providers['amazon-bedrock']!.env = [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_REGION',
    'AWS_BEARER_TOKEN_BEDROCK',
  ];
  const give = (env: Record<string, string>) =>
    f.logins.setTemplates([{ id: 'key', kind: 'templates', harness: HarnessKeySchema.parse('opencode'), env }]);
  const ref = (name: string) => `\${secret:${name}}`;
  give({ AWS_BEARER_TOKEN_BEDROCK: ref('B') });
  expect((await opencodeModels(f.logins, 'key', now)).choices.length).toBeGreaterThan(0);
  give({ AWS_ACCESS_KEY_ID: ref('A') });
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  give({ AWS_ACCESS_KEY_ID: ref('A'), AWS_REGION: 'us-east-1' });
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  give({ AWS_SECRET_ACCESS_KEY: ref('S') });
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
  give({ AWS_ACCESS_KEY_ID: ref('A'), AWS_SECRET_ACCESS_KEY: ref('S') });
  expect((await opencodeModels(f.logins, 'key', now)).choices.length).toBeGreaterThan(0);
  // A named preset or catalog reaches the same rule (the provider is named, the credential still has to be one).
  f.sources.presets = [{ id: 'bedrock', catalog: 'amazon-bedrock', variables: {} }];
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'bedrock',
      env: { AWS_ACCESS_KEY_ID: ref('A') },
    },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
});

test('a key ID is never a credential by itself, for any provider without an explicit rule (the suffix rule stops at KEY, TOKEN, SECRET, CREDENTIALS)', async () => {
  const f = fixture({ preset: false });
  f.sources.discovery!.providers.deepseek!.env = ['DEEPSEEK_ACCESS_KEY_ID', 'DEEPSEEK_API_KEY'];
  f.logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      env: { DEEPSEEK_ACCESS_KEY_ID: 'id-only' },
    },
  ]);
  expect(await opencodeModels(f.logins, 'key', now)).toEqual({ choices: [] });
});

test('a login at another address than its preset lists no OpenCode model, and one at its own address does', async () => {
  const logins = hostedFixture({ noHalf: true });
  const login = (id: string, address: string) => ({
    id,
    kind: 'templates' as const,
    harness: HarnessKeySchema.parse('opencode'),
    preset: 'zai-glm',
    claude: { env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' } },
  });
  logins.setTemplates([
    login('moved', 'https://other.example.com/api/anthropic'),
    login('home', 'https://api.z.ai/api/anthropic'),
  ]);
  expect(await opencodeModels(logins, 'moved', now)).toEqual({ choices: [] });
  expect((await opencodeModels(logins, 'home', now)).default).toBe('zai-coding-plan/glm-5.4');
});

/**
 * THE SIX MAKERS' KEYS IN OPENCODE: each preset starts on ITS shop's models (models.dev's provider id), with the shop's name in front,
 * and never on another shop the same variable would also open (one MINIMAX_API_KEY opens `minimax` and `minimax-coding-plan`, the first
 * bills by use). Names read from models.dev and from the OpenCode release Ferretry installs (2.4.5) on 2026-12-27.
 */
const SHOPS = [
  { preset: 'deepseek', catalog: 'deepseek', variable: 'DEEPSEEK_API_KEY', shop: 'deepseek', model: 'deepseek-flash' },
  {
    preset: 'minimax',
    catalog: 'minimax',
    variable: 'MINIMAX_API_KEY',
    shop: 'minimax-coding-plan',
    model: 'MiniMax-M4',
  },
  { preset: 'kimi', catalog: 'kimi', variable: 'MOONSHOT_API_KEY', shop: 'moonshotai', model: 'kimi-k3' },
  {
    preset: 'openrouter',
    catalog: 'openrouter',
    variable: 'OPENROUTER_API_KEY',
    shop: 'openrouter',
    model: '~anthropic/claude-sonnet-latest',
  },
  {
    preset: 'qwen-coding-plan',
    catalog: 'qwen',
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    shop: 'alibaba-coding-plan',
    model: 'qwen3.7-plus',
  },
  {
    preset: 'mistral',
    catalog: 'mistral-codex',
    variable: 'MISTRAL_API_KEY',
    shop: 'mistral',
    model: 'mistral-large-4',
  },
] as const;

for (const maker of SHOPS) {
  test(`${maker.preset}: with no discovery read, OpenCode starts on ${maker.shop}/${maker.model} and lists nothing from another shop`, async () => {
    const logins = fakeLogins();
    logins.setTemplates([
      {
        id: 'key',
        kind: 'templates',
        harness: HarnessKeySchema.parse('opencode'),
        preset: maker.preset,
        opencode: { env: { [maker.variable]: '${secret:MADE_UP_KEY}' } },
      },
    ]);
    logins.setModelSources(
      ModelCatalogSourcesSchema.parse({
        catalogs: {
          [maker.catalog]: {
            id: maker.catalog,
            origin: 'built-in',
            label: maker.preset,
            docs: 'https://example.test/models',
            verified: '2026-12-27',
            opencode: {
              models: [{ id: maker.model, label: maker.model, tier: 'balanced', default: true, efforts: [] }],
            },
          },
        },
        presets: [{ id: maker.preset, catalog: maker.catalog, variables: {} }],
      }),
    );
    expect(await opencodeModels(logins, 'key', now)).toEqual({
      choices: [{ id: `${maker.shop}/${maker.model}`, label: maker.model }],
      default: `${maker.shop}/${maker.model}`,
    });
  });
}

test('MiniMax: when models.dev is read, the plan key lists the plan’s shop only, never the pay-by-use shop that the same variable opens', async () => {
  const logins = fakeLogins();
  logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse('opencode'),
      preset: 'minimax',
      opencode: { env: { MINIMAX_API_KEY: '${secret:MADE_UP_KEY}' } },
    },
  ]);
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: {},
      presets: [{ id: 'minimax', catalog: 'minimax', variables: {} }],
      discovery: {
        providers: {
          minimax: {
            name: 'MiniMax',
            env: ['MINIMAX_API_KEY'],
            models: { 'MiniMax-M4': { name: 'M4 by use', tool_call: true } },
          },
          'minimax-coding-plan': {
            name: 'MiniMax Token Plan',
            env: ['MINIMAX_API_KEY'],
            models: {
              'MiniMax-M4': { name: 'M4 plan', tool_call: true },
              'MiniMax-M3.1-Flash': { name: 'M3.1 Flash', tool_call: true },
            },
          },
        },
      },
    }),
  );
  const listed = await opencodeModels(logins, 'key', now);
  expect(listed.choices.map(choice => choice.id)).toEqual([
    'minimax-coding-plan/MiniMax-M4',
    'minimax-coding-plan/MiniMax-M3.1-Flash',
  ]);
});
