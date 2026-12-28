import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { ModelCatalogFileSchema } from '@ferretry/plugin-logins/contract';
import { configText } from './fixtures/config-text.ts';
import { launchModelEnvironment } from '../../../daemon/lib/launch-model.ts';
import { type LastRow, lastCatalog } from '../../../daemon/lib/models/last-row.ts';
import { runtimeModels } from '../../../daemon/lib/models/runtime.ts';
import {
  CLAUDE_OWN_CATALOGS,
  CLAUDE_TIER_VARIABLES,
  CLAUDES_OWN_NAME,
  FABLE_VARIABLE,
  fableFollowsOpus,
  fableOfAHandMadeLogin,
  onACloud,
  catalogModelFor,
  catalogModelValue,
  type ModelCatalog,
  ownFableOf,
} from '../../../daemon/lib/models/schema.ts';

/**
 * THE FABLE SLOT. Claude Code asks for `fable` under Claude's own name unless a variable says otherwise, so on a login that is not
 * Claude's the slot follows the `opus` one (else `sonnet`), and Claude's own key and the clouds that serve it are left as they were.
 */
const MODELS = join(import.meta.dir, '../../../../logins/daemon/data/models');
const SHIPPED = readdirSync(MODELS)
  .filter(name => name.endsWith('.yaml'))
  .map(name => {
    const id = name.replace(/\.yaml$/u, '');
    const read = configText.read(readFileSync(join(MODELS, name), 'utf8'));
    if (!read.ok) throw new Error(`model catalog ${id} does not parse`);
    return { ...ModelCatalogFileSchema.parse(read.read.value), id, origin: 'built-in' as const } satisfies ModelCatalog;
  });
const WITH_CLAUDE = SHIPPED.filter(catalog => catalog.claude !== undefined);

/** The Fable a list holds of its own, as its slot is pinned to it: the id with its context suffix. */
const ownFableValue = (catalog: ModelCatalog): string | undefined => {
  const own = catalog.claude === undefined ? undefined : ownFableOf(catalog.claude);
  return own === undefined ? undefined : catalogModelValue(own);
};

describe('the fable slot over every shipped catalog', () => {
  test('there are shipped catalogs to read', () => {
    expect(WITH_CLAUDE.length).toBeGreaterThan(10);
  });
  for (const catalog of WITH_CLAUDE) {
    test(`${catalog.id}: ${CLAUDE_OWN_CATALOGS.has(catalog.id) ? 'Claude’s own, no fable slot written' : 'fable is the list’s own Fable, else the opus model, never empty'}`, () => {
      const { env } = runtimeModels({ harness: 'claude', modelSet: undefined, catalog });
      const tiers = catalog.claude?.tiers;
      if (CLAUDE_OWN_CATALOGS.has(catalog.id)) {
        expect(env).not.toHaveProperty(FABLE_VARIABLE);
        return;
      }
      if (tiers === undefined) {
        // A list that pins no slot writes none, so Claude Code's own aliases decide, as before.
        expect(env).toEqual({});
        return;
      }
      // A maker of ours always pins opus or sonnet, so "nothing is written" never happens for one.
      expect(tiers.opus ?? tiers.sonnet).toBeDefined();
      expect(env[FABLE_VARIABLE]).toBe(ownFableValue(catalog) ?? tiers.opus ?? tiers.sonnet);
    });
  }
});

/**
 * EVERY PRESET, not a list of makers: the rule reads the preset's own catalog, so a maker added tomorrow is walked by the same row.
 * A preset that sends Claude Code to an address of its own (a real `ANTHROPIC_BASE_URL` that is not Anthropic's, in its `claude`
 * half or in the top `env` of a preset whose harness is `claude`; an empty address, as a gateway asks for, is no address yet) must
 * end with `fable` on a model of THAT catalog, found in its list. One way out only: PINS_NOTHING (a proxy of one's own lists no
 * model, so the person's own opus value decides, by `fableOfAHandMadeLogin`). Any other preset with an address must name a
 * catalog that pins opus or sonnet, or the row is red; and a list whose opus is a Claude name (a gateway that sells Claude's
 * models) must hold a Fable of its own and pin `fable` to it, never to its Opus.
 */
const ENDPOINTS = join(import.meta.dir, '../../../../logins/daemon/data/endpoints');
const PINS_NOTHING: ReadonlySet<string> = new Set(['litellm']);
interface EnvShape {
  readonly ANTHROPIC_BASE_URL?: { readonly value?: string };
}
interface PresetShape {
  readonly catalog?: string;
  readonly harness?: string;
  readonly env?: EnvShape;
  readonly claude?: { readonly env?: EnvShape };
}
const PRESETS = readdirSync(ENDPOINTS)
  .filter(name => name.endsWith('.yaml'))
  .map(name => {
    const read = configText.read(readFileSync(join(ENDPOINTS, name), 'utf8'));
    if (!read.ok) throw new Error(`preset ${name} does not parse`);
    const file = read.read.value as PresetShape;
    const env = file.harness === 'claude' ? { ...file.env, ...file.claude?.env } : file.claude?.env;
    const base = env?.ANTHROPIC_BASE_URL?.value;
    return { id: name.replace(/\.yaml$/u, ''), catalog: file.catalog, base };
  });
const hasAnAddressOfItsOwn = (base: string | undefined): boolean =>
  base !== undefined && URL.canParse(base) && !/(?:^|\.)anthropic\.com$/iu.test(new URL(base).hostname);
const ADDRESS_OF_ITS_OWN = PRESETS.filter(({ base }) => hasAnAddressOfItsOwn(base));

describe('the fable slot over every preset that has an address of its own', () => {
  test('the makers, the gateways and the other presets with an address are all walked (it cannot pass by walking nothing)', () => {
    const walked = ADDRESS_OF_ITS_OWN.map(({ id }) => id);
    const seven = ['friendli', 'fireworks', 'synthetic', 'baseten', 'deepinfra', 'together', 'novita'];
    // The two that keep the address in the top `env`, and the two gateways of Claude's own models.
    const others = ['qwen-coding-plan', 'vercel-ai-gateway', 'litellm', 'openrouter'];
    for (const id of [...seven, ...others]) expect(walked).toContain(id);
    // An empty address is no address yet: a gateway that asks for one is not walked, and says so here.
    expect(walked).not.toContain('custom-gateway');
  });
  for (const preset of ADDRESS_OF_ITS_OWN) {
    const catalog = SHIPPED.find(({ id }) => id === preset.catalog);
    if (PINS_NOTHING.has(preset.id)) {
      test(`${preset.id}: pins no slot on purpose, so no fable line is written and the person's own opus decides`, () => {
        expect(catalog).toBeDefined();
        if (catalog === undefined) return;
        expect(catalog.claude?.tiers).toBeUndefined();
        expect(runtimeModels({ harness: 'claude', modelSet: undefined, catalog }).env).toEqual({});
      });
      continue;
    }
    test(`${preset.id}: fable is a model of its own catalog`, () => {
      // No way out: a wrong catalog name, a catalog with no Claude half or one that pins neither opus nor sonnet is red.
      const opus = catalog?.claude?.tiers?.opus ?? catalog?.claude?.tiers?.sonnet;
      expect(opus).toBeDefined();
      if (catalog?.claude === undefined) return;
      const { env } = runtimeModels({ harness: 'claude', modelSet: undefined, catalog });
      const fable = env[FABLE_VARIABLE];
      expect(fable).toBeDefined();
      expect(fable).toBe(ownFableValue(catalog) ?? opus);
      expect(catalogModelFor(catalog.claude, 'fable', catalog.id)).toBeDefined();
      // A list of Claude's models must hold its own Fable and pin it: fable is never Claude's Opus, in silence, there.
      if (CLAUDES_OWN_NAME.test(opus ?? '')) {
        expect(ownFableValue(catalog)).toBeDefined();
        expect(fable).not.toBe(opus);
      } else expect(fable).not.toMatch(CLAUDES_OWN_NAME);
    });
  }
});

describe('a list that holds a Fable of its own pins fable to it', () => {
  const FABLES: Readonly<Record<string, string>> = {
    openrouter: '~anthropic/claude-fable-latest[1m]',
    'vercel-ai-gateway': 'claude-code/anthropic/claude-fable-5.2[1m]',
  };
  for (const [id, fable] of Object.entries(FABLES)) {
    const catalog = SHIPPED.find(entry => entry.id === id) as ModelCatalog;
    const half = catalog.claude as NonNullable<ModelCatalog['claude']>;
    test(`${id}: fable is its Fable, a person's own opus does not move it, a person's own fable wins`, () => {
      const { env } = runtimeModels({ harness: 'claude', modelSet: undefined, catalog });
      expect(env[FABLE_VARIABLE]).toBe(fable);
      expect(catalogModelFor(half, 'fable', id)?.id).toBe(fable.replace(/\[[^\]]*\]$/u, ''));
      expect(env[CLAUDE_TIER_VARIABLES.opus]).toMatch(CLAUDES_OWN_NAME);
      expect(fableFollowsOpus(env, {}, { [CLAUDE_TIER_VARIABLES.opus]: 'mine' })[FABLE_VARIABLE]).toBe(fable);
      expect(fableFollowsOpus(env, {}, { [FABLE_VARIABLE]: 'theirs' })).not.toHaveProperty(FABLE_VARIABLE);
    });
  }
  test('two Fables in one list: the first listed counts', () => {
    const half = (SHIPPED.find(entry => entry.id === 'openrouter') as ModelCatalog).claude as NonNullable<
      ModelCatalog['claude']
    >;
    const own = ownFableOf(half) as NonNullable<ReturnType<typeof ownFableOf>>;
    const second = { ...own, id: 'anthropic/claude-fable-5.2', default: false };
    expect(ownFableOf({ ...half, models: [...half.models, second] })?.id).toBe(own.id);
    expect(ownFableOf({ ...half, models: [second, ...half.models] })?.id).toBe(second.id);
  });
});

describe('the first moment after an update, and a list older than the program', () => {
  const openrouter = SHIPPED.find(entry => entry.id === 'openrouter') as ModelCatalog;
  const half = openrouter.claude as NonNullable<ModelCatalog['claude']>;
  const own = ownFableOf(half);
  // What the old version published, and what a list read from the net that is older than this program holds: no Fable in it.
  const older: ModelCatalog = {
    ...openrouter,
    claude: { ...half, models: half.models.filter(model => model !== own) },
  };
  const fableOf = (catalog: ModelCatalog): string | undefined =>
    runtimeModels({ harness: 'claude', modelSet: undefined, catalog }).env[FABLE_VARIABLE];
  const opusOf = (catalog: ModelCatalog): string | undefined =>
    runtimeModels({ harness: 'claude', modelSet: undefined, catalog }).env[CLAUDE_TIER_VARIABLES.opus];

  test('a list of Claude names with no Fable of its own writes no fable line, never opus; the list with it heals that', () => {
    expect(own).toBeDefined();
    // The opus there is a Claude name, so Opus is never given in silence: the line is simply not written, as before.
    expect(opusOf(older)).toMatch(CLAUDES_OWN_NAME);
    expect(fableOf(older)).toBeUndefined();
    expect(catalogModelFor(older.claude as NonNullable<ModelCatalog['claude']>, 'fable', 'openrouter')).toBeUndefined();
    expect(fableOf(openrouter)).toBe('~anthropic/claude-fable-latest[1m]');
  });
  test('a maker’s list without Claude names and without a Fable stays on opus', () => {
    const zai = SHIPPED.find(entry => entry.id === 'zai') as ModelCatalog;
    expect(ownFableOf(zai.claude as NonNullable<ModelCatalog['claude']>)).toBeUndefined();
    expect(fableOf(zai)).toBe(opusOf(zai));
    expect(fableOf(zai)).toBeDefined();
  });
  test('the models the old version published lay no Fable over the built-in list: no line at first, their Fable once the list is read', () => {
    const row: LastRow = {
      kind: 'claude',
      modelCatalog: { id: 'openrouter', label: 'OpenRouter', customIds: true },
      defaultModel: catalogModelValue(half.models.find(model => model.default) as NonNullable<typeof own>),
      models: (older.claude?.models ?? []).map(model => ({
        id: catalogModelValue(model),
        displayName: model.label,
        tier: model.tier,
        context: model.context,
        efforts: [...model.efforts],
        available: true as const,
      })),
      launchEnv: runtimeModels({ harness: 'claude', modelSet: undefined, catalog: older }).env,
    };
    const last = lastCatalog(openrouter, 'claude', row, undefined) as ModelCatalog;
    expect(opusOf(last)).toMatch(CLAUDES_OWN_NAME);
    expect(fableOf(last)).toBeUndefined();
    expect(fableOf(openrouter)).toBe('~anthropic/claude-fable-latest[1m]');
  });
  test('a launch keeps the list’s own Fable to the letter: it is not mistaken for a person’s and not swapped for opus', () => {
    const fable = '~anthropic/claude-fable-latest[1m]';
    const opus = '~anthropic/claude-opus-latest[1m]';
    const launch = launchModelEnvironment({
      kind: 'claude',
      defaultModel: opus,
      secretEnv: {},
      modelCatalog: { id: 'openrouter', label: 'OpenRouter', customIds: true },
      models: [{ id: opus, available: true as const }],
      launchEnv: {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
        ANTHROPIC_DEFAULT_OPUS_MODEL: opus,
        ANTHROPIC_DEFAULT_FABLE_MODEL: fable,
      },
    });
    expect(launch?.[FABLE_VARIABLE]).toBe(fable);
  });
});

describe('catalogModelFor(fable)', () => {
  const zai = WITH_CLAUDE.find(catalog => catalog.id === 'zai') as ModelCatalog;
  const half = zai.claude as NonNullable<ModelCatalog['claude']>;
  test('names the model the opus slot is pinned to, for a catalog that is not Claude’s own', () => {
    expect(catalogModelFor(half, 'fable', 'zai')?.id).toBe(catalogModelFor(half, 'opus')?.id);
    expect(catalogModelFor(half, 'fable', 'zai')).toBeDefined();
  });
  test('names nothing for Claude’s own catalogs or when no catalog is named', () => {
    expect(catalogModelFor(half, 'fable', 'anthropic')).toBeUndefined();
    expect(catalogModelFor(half, 'fable')).toBeUndefined();
  });
});

describe('fableFollowsOpus', () => {
  const derived = { [CLAUDE_TIER_VARIABLES.opus]: 'maker-large', [FABLE_VARIABLE]: 'maker-large' };
  test('follows the opus slot as it stands after the person’s own value is laid over', () => {
    expect(fableFollowsOpus(derived, {}, { [CLAUDE_TIER_VARIABLES.opus]: 'mine' })[FABLE_VARIABLE]).toBe('mine');
    // A stale copy of the slot in the login is laid over by the catalog, so it does not count.
    expect(fableFollowsOpus(derived, { [CLAUDE_TIER_VARIABLES.opus]: 'stale' })[FABLE_VARIABLE]).toBe('maker-large');
  });
  test('keeps the derived value when nobody changed opus', () => {
    expect(fableFollowsOpus(derived, {})).toEqual(derived);
  });
  test('a fable of the person’s own is never touched', () => {
    const kept = { [CLAUDE_TIER_VARIABLES.opus]: 'maker-large' };
    expect(fableFollowsOpus(derived, { [FABLE_VARIABLE]: 'mine' })).toEqual(kept);
    expect(fableFollowsOpus(derived, {}, { [FABLE_VARIABLE]: 'mine' })).toEqual(kept);
  });
  test('writes no fable where the catalog pinned none', () => {
    const none = { [CLAUDE_TIER_VARIABLES.opus]: 'maker-large' };
    expect(fableFollowsOpus(none, {}, { [CLAUDE_TIER_VARIABLES.opus]: 'mine' })).toEqual(none);
  });
  test('falls to the sonnet slot with no opus value; a fable the list pinned with no slot beside it is its own and stays', () => {
    const sonnet = { [CLAUDE_TIER_VARIABLES.sonnet]: 'maker-mid', [FABLE_VARIABLE]: 'maker-mid' };
    expect(fableFollowsOpus(sonnet, {})[FABLE_VARIABLE]).toBe('maker-mid');
    expect(fableFollowsOpus({ [FABLE_VARIABLE]: 'x' }, {})).toEqual({ [FABLE_VARIABLE]: 'x' });
    // A catalog that pinned no fable gets none, whatever the person's opus is.
    expect(fableFollowsOpus({}, {}, { [CLAUDE_TIER_VARIABLES.opus]: 'mine' })).toEqual({});
  });
});

describe('onACloud: the one question, asked in both places', () => {
  test('a CLAUDE_CODE_USE_ switch that is on counts; empty or off does not', () => {
    expect(onACloud({ CLAUDE_CODE_USE_FOUNDRY: '1' })).toBe(true);
    expect(onACloud({ CLAUDE_CODE_USE_BEDROCK: 'true' })).toBe(true);
    for (const off of ['', '0', 'false', 'No', 'OFF']) expect(onACloud({ CLAUDE_CODE_USE_VERTEX: off })).toBe(false);
    expect(onACloud({ ANTHROPIC_BASE_URL: 'https://x.test' })).toBe(false);
  });
  test('a switch kept in the secret store counts by its name', () => {
    expect(onACloud({}, ['CLAUDE_CODE_USE_FOUNDRY'])).toBe(true);
    expect(onACloud({}, ['ANTHROPIC_AUTH_TOKEN'])).toBe(false);
  });
});

describe('fableOfAHandMadeLogin', () => {
  const maker = { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' };
  const opus = (value: string) => ({ ...maker, [CLAUDE_TIER_VARIABLES.opus]: value });
  test('another maker\u2019s address and opus value: fable takes the opus value', () => {
    expect(fableOfAHandMadeLogin(opus('glm-5.4'), undefined)).toBe('glm-5.4');
    expect(fableOfAHandMadeLogin(opus('glm-5.4'), 'litellm')).toBe('glm-5.4');
  });
  test('an opus value that is itself a Claude name writes nothing: that proxy serves Claude and may serve the real Fable', () => {
    for (const name of [
      'claude-opus-5-6',
      'claude-opus-5-6[1m]',
      'anthropic/claude-opus-5-6',
      '~anthropic/claude-opus-latest',
      'us.anthropic.claude-opus-5-6',
      'Claude-Opus-5-6',
    ])
      expect(fableOfAHandMadeLogin(opus(name), undefined)).toBeUndefined();
  });
  test('a name that only mentions Claude further in is a maker\u2019s own model', () => {
    expect(fableOfAHandMadeLogin(opus('glm-5.4-not-claude'), undefined)).toBe('glm-5.4-not-claude');
  });
  test('a cloud switched on, a fable already set, Claude\u2019s own catalog, no opus value, no address: nothing', () => {
    expect(fableOfAHandMadeLogin({ ...opus('glm-5.4'), CLAUDE_CODE_USE_FOUNDRY: '1' }, undefined)).toBeUndefined();
    expect(fableOfAHandMadeLogin({ ...opus('glm-5.4'), [FABLE_VARIABLE]: 'mine' }, undefined)).toBeUndefined();
    expect(fableOfAHandMadeLogin(opus('glm-5.4'), 'anthropic')).toBeUndefined();
    expect(fableOfAHandMadeLogin(maker, undefined)).toBeUndefined();
    expect(fableOfAHandMadeLogin({ [CLAUDE_TIER_VARIABLES.opus]: 'glm-5.4' }, undefined)).toBeUndefined();
  });
});
