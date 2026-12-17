import { expect, test } from 'bun:test';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { ModelCatalogSourcesSchema, type ModelListView } from '@ferretry/plugin-logins/contract';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { loginModelIds } from '../../daemon/lib/models.ts';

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
  options: { claude?: unknown; codex?: unknown; preset?: string | null; live?: readonly string[] } = {},
) {
  const logins = fakeLogins();
  logins.setTemplates([
    {
      id: 'glm',
      kind: 'templates',
      harness: HarnessKeySchema.parse('ferretry-free'),
      ...(options.preset === null ? {} : { preset: options.preset ?? 'zai-glm' }),
      env: { ZAI_API_KEY: '${secret:ZAI_API_KEY}' },
    },
  ]);
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: {
        zai: {
          id: 'zai',
          origin: 'built-in',
          label: 'GLM / Z.ai',
          docs: 'https://example.test/zai',
          verified: '2026-12-01',
          claude: options.claude ?? half('glm-5.4', 'glm-5.3-flash'),
          ...(options.codex === undefined ? {} : { codex: options.codex }),
        },
      },
      presets: [{ id: 'zai-glm', catalog: 'zai', variables: {} }],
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
  expect(await loginModelIds(fixture(), 'glm', 'glm-5.4')).toEqual({
    ids: ['glm-5.4', 'glm-5.3-flash'],
    defaultModel: 'glm-5.4',
  });
});

test('the recorded live list wins over the catalog', async () => {
  expect(await loginModelIds(fixture({ live: ['glm-live'] }), 'glm', 'glm-live')).toEqual({
    ids: ['glm-live'],
    defaultModel: 'glm-live',
  });
});

test('an empty recorded list falls back to the catalog', async () => {
  expect((await loginModelIds(fixture({ live: [] }), 'glm')).ids).toEqual(['glm-5.4', 'glm-5.3-flash']);
});

test('every half of the catalog is pooled without repeats, in catalog order', async () => {
  const f = fixture({ codex: half('glm-5.3-flash', 'glm-codex') });
  expect((await loginModelIds(f, 'glm')).ids).toEqual(['glm-5.4', 'glm-5.3-flash', 'glm-codex']);
});

test('a plan default the catalog does not list is still offered, first', async () => {
  expect(await loginModelIds(fixture(), 'glm', 'glm-new')).toEqual({
    ids: ['glm-new', 'glm-5.4', 'glm-5.3-flash'],
    defaultModel: 'glm-new',
  });
});

test('a login with no preset and no list still offers the plan default, and with none offers nothing', async () => {
  expect(await loginModelIds(fixture({ preset: null }), 'glm', 'glm-5.4')).toEqual({
    ids: ['glm-5.4'],
    defaultModel: 'glm-5.4',
  });
  expect(await loginModelIds(fixture({ preset: null }), 'glm')).toEqual({ ids: [] });
});

test('a preset whose catalog this machine does not hold, or a login that is not a template, offers only the default', async () => {
  expect(await loginModelIds(fixture({ preset: 'unknown' }), 'glm')).toEqual({ ids: [] });
  expect(await loginModelIds(fixture(), 'missing', 'x')).toEqual({ ids: ['x'], defaultModel: 'x' });
  const withheld = fixture();
  withheld.setTemplates([
    { id: 'glm', kind: 'withheld', harness: HarnessKeySchema.parse('ferretry-free'), variables: ['ZAI_API_KEY'] },
  ]);
  expect(await loginModelIds(withheld, 'glm')).toEqual({ ids: [] });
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
      )
    ).ids,
  ).toEqual([]);
  expect(await loginModelIds(undefined, 'glm', 'glm-5.4')).toEqual({ ids: ['glm-5.4'], defaultModel: 'glm-5.4' });
  const broken = { ...fixture(), modelSources: async () => Promise.reject(new Error('down')) } as never;
  expect(await loginModelIds(broken, 'glm', 'glm-5.4')).toEqual({ ids: ['glm-5.4'], defaultModel: 'glm-5.4' });
});

test('a recorded-list read that fails is no list: the catalog answers', async () => {
  const f = { ...fixture(), modelLists: async () => Promise.reject(new Error('down')) } as never;
  expect((await loginModelIds(f, 'glm')).ids).toEqual(['glm-5.4', 'glm-5.3-flash']);
});
