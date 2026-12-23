import { describe, expect, test } from 'bun:test';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { ModelCatalogSourcesSchema, type ModelListView } from '@ferretry/plugin-logins/contract';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import type { Wire } from '../../contract/index.ts';
import { loginModelIds, modelsFromLogin } from '../../daemon/lib/models.ts';
import { ferretryStartRefusal } from '../../daemon/lib/start.ts';

const plan = (defaultModel?: string, wire: Wire = 'anthropic-messages') => ({
  wire,
  keyVar: 'ZAI_API_KEY',
  baseUrlVar: 'ANTHROPIC_BASE_URL',
  ...(defaultModel === undefined ? {} : { defaultModel }),
});
const model = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: id,
  tier: 'balanced',
  efforts: [],
  ...extra,
});
const half = (...ids: string[]) => ({ models: ids.map((id, index) => model(id, { default: index === 0 })) });

/** A z.ai login whose list was never read (its Test is a quota read, not a model list): only the preset's catalog knows its models. */
function fixture(
  options: {
    claude?: unknown;
    codex?: unknown;
    opencode?: unknown;
    preset?: string | null;
    live?: readonly string[];
    /** The address the login's Claude half carries (the stock preset's own by default). */
    baseUrl?: string;
  } = {},
) {
  const logins = fakeLogins();
  logins.setTemplates([
    {
      id: 'glm',
      kind: 'templates',
      harness: HarnessKeySchema.parse('ferretry-free'),
      ...(options.preset === null ? {} : { preset: options.preset ?? 'zai-glm' }),
      claude: {
        env: {
          ANTHROPIC_BASE_URL: options.baseUrl ?? 'https://api.z.ai/api/anthropic',
          ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
        },
      },
    },
  ]);
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: {
        gateway: {
          id: 'gateway',
          origin: 'built-in',
          label: 'Your gateway',
          docs: 'https://example.test/gateway',
          verified: '2026-12-01',
          customIds: true,
          claude: half('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'),
        },
        zai: {
          id: 'zai',
          origin: 'built-in',
          label: 'GLM / Z.ai',
          docs: 'https://example.test/zai',
          verified: '2026-12-01',
          claude: options.claude ?? half('glm-5.4', 'glm-5.3-flash'),
          ...(options.codex === undefined ? {} : { codex: options.codex }),
          ...(options.opencode === undefined ? {} : { opencode: options.opencode }),
        },
      },
      presets: [
        { id: 'zai-glm', catalog: 'zai', variables: {} },
        { id: 'custom-gateway', catalog: 'gateway', variables: {} },
      ],
    }),
  );
  const lists = {
    glm: {
      fetchedAt: '2026-12-02T09:00:00.000Z' as ModelListView['fetchedAt'],
      complete: true,
      ids: options.live ?? [],
    },
  };
  return {
    ...logins,
    modelLists: async () => (options.live === undefined ? {} : lists),
  } as typeof logins;
}

test('a z.ai login with no recorded list lists its preset catalog models, with the plan default', async () => {
  expect(await loginModelIds(fixture(), 'glm', plan('glm-5.4'))).toEqual({
    ids: ['glm-5.4', 'glm-5.3-flash'],
    defaultModel: 'glm-5.4',
  });
});

test('the recorded live list wins over the catalog', async () => {
  expect(await loginModelIds(fixture({ live: ['glm-live'] }), 'glm', plan('glm-live'))).toEqual({
    ids: ['glm-live'],
    defaultModel: 'glm-live',
  });
});

test('an empty recorded list falls back to the catalog', async () => {
  expect((await loginModelIds(fixture({ live: [] }), 'glm', plan())).ids).toEqual(['glm-5.4', 'glm-5.3-flash']);
});

test('only the half matching the login wire is offered: an OpenCode half never reaches the Ferretry picker', async () => {
  const f = fixture({ opencode: half('zai-coding-plan/glm-5.4') });
  expect((await loginModelIds(f, 'glm', plan())).ids).toEqual(['glm-5.4', 'glm-5.3-flash']);
});

test('an OpenAI wire offers the Codex half, and a wire with no half offers nothing', async () => {
  const f = fixture({ codex: half('glm-codex') });
  expect((await loginModelIds(f, 'glm', plan(undefined, 'openai-responses'))).ids).toEqual(['glm-codex']);
  expect((await loginModelIds(f, 'glm', plan(undefined, 'openai-chat'))).ids).toEqual(['glm-codex']);
  expect((await loginModelIds(fixture(), 'glm', plan(undefined, 'openai-chat'))).ids).toEqual([]);
});

test('a login whose plan cannot be read has no wire, so only its live list or nothing is offered', async () => {
  expect((await loginModelIds(fixture(), 'glm', undefined)).ids).toEqual([]);
  expect((await loginModelIds(fixture({ live: ['glm-live'] }), 'glm', undefined)).ids).toEqual(['glm-live']);
});

test('a plan default the catalog does not list is still offered, first', async () => {
  expect(await loginModelIds(fixture(), 'glm', plan('glm-new'))).toEqual({
    ids: ['glm-new', 'glm-5.4', 'glm-5.3-flash'],
    defaultModel: 'glm-new',
  });
});

test('a login with no preset and no list still offers the plan default, and with none offers nothing', async () => {
  expect(await loginModelIds(fixture({ preset: null }), 'glm', plan('glm-5.4'))).toEqual({
    ids: ['glm-5.4'],
    defaultModel: 'glm-5.4',
  });
  expect(await loginModelIds(fixture({ preset: null }), 'glm', plan())).toEqual({ ids: [] });
});

test('a preset whose catalog this machine does not hold, or a login that is not a template, offers only the default', async () => {
  expect(await loginModelIds(fixture({ preset: 'unknown' }), 'glm', plan())).toEqual({ ids: [] });
  expect(await loginModelIds(fixture(), 'missing', plan('x'))).toEqual({ ids: ['x'], defaultModel: 'x' });
  const withheld = fixture();
  withheld.setTemplates([
    { id: 'glm', kind: 'withheld', harness: HarnessKeySchema.parse('ferretry-free'), variables: ['ZAI_API_KEY'] },
  ]);
  expect(await loginModelIds(withheld, 'glm', plan())).toEqual({ ids: [] });
});

test('a catalog with only an unrelated half, and a Logins that cannot answer, offer only the default', async () => {
  const noHalves = fixture({ claude: undefined });
  expect(
    (
      await loginModelIds(
        {
          ...noHalves,
          modelSources: async () => ({
            catalogs: { zai: { id: 'zai' } },
            presets: [{ id: 'zai-glm', catalog: 'zai', variables: {} }],
          }),
        } as never,
        'glm',
        plan(),
      )
    ).ids,
  ).toEqual([]);
  expect(await loginModelIds(undefined, 'glm', plan('glm-5.4'))).toEqual({ ids: ['glm-5.4'], defaultModel: 'glm-5.4' });
  const broken = { ...fixture(), modelSources: async () => Promise.reject(new Error('down')) } as never;
  expect(await loginModelIds(broken, 'glm', plan('glm-5.4'))).toEqual({ ids: ['glm-5.4'], defaultModel: 'glm-5.4' });
});

test('a recorded-list read that fails is no list: the catalog answers', async () => {
  const f = { ...fixture(), modelLists: async () => Promise.reject(new Error('down')) } as never;
  expect((await loginModelIds(f, 'glm', plan())).ids).toEqual(['glm-5.4', 'glm-5.3-flash']);
});

test('a generic gateway login borrows no stock catalog: only its live list and the plan default are offered', async () => {
  const gateway = (live?: readonly string[]) => {
    const f = fixture(live === undefined ? {} : { live });
    f.setTemplates([
      {
        id: 'glm',
        kind: 'templates',
        harness: HarnessKeySchema.parse('ferretry-free'),
        preset: 'custom-gateway',
        env: { ZAI_API_KEY: '${secret:ZAI_API_KEY}' },
      },
    ]);
    return f;
  };
  expect(await loginModelIds(gateway(), 'glm', plan('team-chat'))).toEqual({
    ids: ['team-chat'],
    defaultModel: 'team-chat',
  });
  expect(await loginModelIds(gateway(), 'glm', plan())).toEqual({ ids: [] });
  expect(await loginModelIds(gateway(['team-chat']), 'glm', plan('team-chat'))).toEqual({
    ids: ['team-chat'],
    defaultModel: 'team-chat',
  });
});

test('an address other than the preset’s own host lends no catalog: only the live list and the plan default are offered', async () => {
  const other = fixture({ baseUrl: 'https://llm.example.test/api/anthropic' });
  expect(await loginModelIds(other, 'glm', plan('glm-5.4'))).toEqual({ ids: ['glm-5.4'], defaultModel: 'glm-5.4' });
  expect(await loginModelIds(other, 'glm', plan())).toEqual({ ids: [] });
  // The same host over plain http, a look-alike host and a secret reference in the address's place are no match either.
  for (const baseUrl of [
    'http://api.z.ai/api/anthropic',
    'https://api.z.ai.evil.test/x',
    '${secret:ZAI_URL}',
    'not a url',
  ])
    expect((await loginModelIds(fixture({ baseUrl }), 'glm', plan())).ids).toEqual([]);
  // A live list still wins whatever the address says.
  expect(
    (await loginModelIds(fixture({ baseUrl: 'https://llm.example.test/x', live: ['glm-live'] }), 'glm', plan())).ids,
  ).toEqual(['glm-live']);
});

test('the address comes from the plan itself when it fixes one, and a plan naming no address resolves to none', async () => {
  const f = fixture({ baseUrl: 'https://llm.example.test/x' });
  expect(
    (await loginModelIds(f, 'glm', { wire: 'anthropic-messages', baseUrl: 'https://api.z.ai/api/anthropic' } as never))
      .ids,
  ).toEqual(['glm-5.4', 'glm-5.3-flash']);
  expect((await loginModelIds(f, 'glm', { wire: 'anthropic-messages' } as never)).ids).toEqual([]);
  // An unset variable the plan names is no address.
  expect(
    (await loginModelIds(fixture(), 'glm', { wire: 'anthropic-messages', baseUrlVar: 'NOT_SET' } as never)).ids,
  ).toEqual([]);
});

test('with no default in the plan, the catalog’s own default stays, but only for ids the catalog gave', async () => {
  expect(await loginModelIds(fixture(), 'glm', plan())).toEqual({
    ids: ['glm-5.4', 'glm-5.3-flash'],
    defaultModel: 'glm-5.4',
  });
  // A live list is the provider's own: the catalog default is not borrowed for it.
  expect(await loginModelIds(fixture({ live: ['glm-live'] }), 'glm', plan())).toEqual({ ids: ['glm-live'] });
  // A catalog with no default row names none.
  expect(await loginModelIds(fixture({ claude: { models: [model('glm-5.4')] } }), 'glm', plan())).toEqual({
    ids: ['glm-5.4'],
  });
});

/** A key of each company as `fy login add <preset>` leaves it: its own address, no Test pressed, no model named. */
describe('a new key login that was never tested has its company’s models', () => {
  const COMPANIES = [
    ['zai-glm', 'https://api.z.ai/api/anthropic', 'glm-5.4'],
    ['deepseek', 'https://api.deepseek.com/anthropic', 'deepseek-flash'],
    ['minimax', 'https://api.minimax.io/anthropic', 'MiniMax-M3.1-Flash-Preview'],
    ['kimi', 'https://api.moonshot.ai/anthropic', 'kimi-k3'],
    ['openrouter', 'https://openrouter.ai/api', '~anthropic/claude-sonnet-latest'],
  ] as const;
  const machine = (preset: string, baseUrl: string, first: string, live?: readonly string[]) => {
    const f = fixture({ preset, baseUrl, claude: half(first, 'second'), ...(live === undefined ? {} : { live }) });
    const sources = f.modelSources;
    return {
      ...f,
      modelSources: async () => ({ ...(await sources()), presets: [{ id: preset, catalog: 'zai', variables: {} }] }),
    } as never;
  };

  test.each(COMPANIES)('%s', async (preset, baseUrl, first) => {
    const listed = await loginModelIds(machine(preset, baseUrl, first), 'glm', plan());
    expect(listed).toEqual({ ids: [first, 'second'], defaultModel: first });
    expect(modelsFromLogin(listed.ids, listed.defaultModel).default).toBe(first);
  });

  test.each(COMPANIES)(
    '%s: after a Test the list is the company’s own, and it still knows its default',
    async (preset, baseUrl, first) => {
      const listed = await loginModelIds(machine(preset, baseUrl, first, ['another', first]), 'glm', plan());
      expect(listed).toEqual({ ids: ['another', first], defaultModel: first });
    },
  );

  test.each(COMPANIES)('%s on somebody else’s address lends nothing', async (preset, _own, first) => {
    const f = machine(preset, 'https://llm.example.test/x', first);
    expect(await loginModelIds(f, 'glm', plan())).toEqual({ ids: [] });
  });
});

describe('a start with no model on a login that knows none', () => {
  const ask = async (more: Record<string, unknown>, defaultModel?: string) =>
    await ferretryStartRefusal(
      { harness: HarnessKeySchema.parse('ferretry-strict'), login: 'glm', by: 'owner', ...more } as never,
      { launchRefusal: async () => undefined },
      async () => ({ ok: true, plan: plan(defaultModel) as never }),
    );

  test('says so in one sentence instead of asking the company for no model at all', async () => {
    expect(await ask({})).toEqual({
      code: 'unservable_model',
      reason: 'No model is known for login glm. Pick a model, then start again',
    });
  });

  test('starts with a model named, with a default known, and on a resume', async () => {
    expect(await ask({ model: 'team-chat' })).toBeUndefined();
    expect(await ask({}, 'team-chat')).toBeUndefined();
    expect(await ask({ by: 'resume' })).toBeUndefined();
  });
});
