import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { ModelCatalogFileSchema } from '@ferretry/plugin-logins/contract';
import { configText } from './fixtures/config-text.ts';
import { runtimeModels } from '../../../daemon/lib/models/runtime.ts';
import {
  CLAUDE_OWN_CATALOGS,
  CLAUDE_TIER_VARIABLES,
  FABLE_VARIABLE,
  fableFollowsOpus,
  fableOfAHandMadeLogin,
  onACloud,
  catalogModelFor,
  type ModelCatalog,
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

describe('the fable slot over every shipped catalog', () => {
  test('there are shipped catalogs to read', () => {
    expect(WITH_CLAUDE.length).toBeGreaterThan(10);
  });
  for (const catalog of WITH_CLAUDE) {
    test(`${catalog.id}: ${CLAUDE_OWN_CATALOGS.has(catalog.id) ? 'Claude’s own, no fable slot written' : 'fable is the opus model, never empty'}`, () => {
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
      expect(env[FABLE_VARIABLE]).toBe(tiers.opus ?? tiers.sonnet);
    });
  }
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
  test('falls to the sonnet slot with no opus value, and writes nothing with neither', () => {
    const sonnet = { [CLAUDE_TIER_VARIABLES.sonnet]: 'maker-mid', [FABLE_VARIABLE]: 'maker-mid' };
    expect(fableFollowsOpus(sonnet, {})[FABLE_VARIABLE]).toBe('maker-mid');
    expect(fableFollowsOpus({ [FABLE_VARIABLE]: 'x' }, {})).toEqual({});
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
