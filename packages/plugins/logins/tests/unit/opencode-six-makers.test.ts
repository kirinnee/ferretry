import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { offeredFor, opencodeKeyMissing, opencodeNativeEnv } from '../../contract/index.ts';
import { builtInModelCatalogs } from '../../daemon/lib/catalog/catalog.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset, presetLoginRefusal } from '../../daemon/lib/presets/login.ts';
import { credentialIssues } from '../../daemon/lib/shared/credential.ts';
import { presetDefaultEnv } from '../support/preset-env.ts';

/**
 * OPENCODE WITH THE KEYS OF SIX MAKERS (DeepSeek, MiniMax, Kimi, OpenRouter, Qwen, Mistral). OpenCode reads a provider's key from the
 * variable models.dev lists for that provider; before these entries a key of these makers reached it under a name it does not read, so
 * a runtime made there never started. Each preset now keeps an `opencode:` half beside its other halves, with the maker's own variable
 * (read from https://models.dev/api.json and from the OpenCode release Ferretry installs, 2.4.5, on 2026-12-27) and the SAME secret.
 */
const MAKERS = [
  { preset: 'deepseek', variable: 'DEEPSEEK_API_KEY', secret: 'DEEPSEEK_API_KEY', start: 'deepseek-flash' },
  { preset: 'minimax', variable: 'MINIMAX_API_KEY', secret: 'MINIMAX_API_KEY', start: 'MiniMax-M4' },
  { preset: 'kimi', variable: 'MOONSHOT_API_KEY', secret: 'MOONSHOT_API_KEY', start: 'kimi-k3' },
  {
    preset: 'openrouter',
    variable: 'OPENROUTER_API_KEY',
    secret: 'OPENROUTER_API_KEY',
    start: '~anthropic/claude-sonnet-latest',
  },
  {
    preset: 'qwen-coding-plan',
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    secret: 'DASHSCOPE_API_KEY',
    start: 'qwen3.7-plus',
  },
  { preset: 'mistral', variable: 'MISTRAL_API_KEY', secret: 'MISTRAL_API_KEY', start: 'mistral-large-4' },
] as const;

const presetOf = (id: string) => {
  const found = builtInPresets().find(entry => entry.id === id);
  if (found === undefined) throw new Error(`no preset ${id}`);
  return found;
};

describe('each of the six makers gives OpenCode its own key, under the name OpenCode reads', () => {
  for (const maker of MAKERS) {
    test(`${maker.preset}: ${maker.variable} is the one secret ${maker.secret}, as a reference and never a value`, () => {
      const preset = presetOf(maker.preset);
      expect(preset.opencode?.env[maker.variable]?.secretName).toBe(maker.secret);
      expect(Object.keys(preset.opencode?.env ?? {})).toEqual([maker.variable]);
      const env = presetDefaultEnv(preset);
      expect(presetLoginRefusal(preset, { env })).toBeUndefined();
      const login = credentialFromPreset(preset, { env });
      expect(login.opencode).toEqual({ env: { [maker.variable]: secretReference(maker.secret) } });
      expect(credentialIssues(login)).toEqual([]);
      expect(JSON.stringify(login)).not.toMatch(/sk-/u);
    });

    test(`${maker.preset}: a login made before the half existed still hands OpenCode the same key, so it starts now`, () => {
      const preset = presetOf(maker.preset);
      const login = credentialFromPreset(preset, { env: presetDefaultEnv(preset) });
      const before = { ...login, opencode: undefined };
      expect(opencodeNativeEnv(before)).toEqual(login.opencode?.env);
      expect(opencodeKeyMissing(before)).toBe(false);
    });

    test(`${maker.preset}: OpenCode is offered again for it, by the preset's own half (no edit in the offer rule)`, () => {
      const preset = presetOf(maker.preset);
      expect(preset.opencode).toBeDefined();
      expect(
        offeredFor({
          harnesses: ['claude-code', 'codex', 'opencode'],
          catalog: preset.catalog,
          opencodeHalf: preset.opencode !== undefined,
        }),
      ).toBeUndefined();
    });

    test(`${maker.preset}: the catalog's OpenCode list starts on ${maker.start}, and a priced model keeps exactly its price and link`, () => {
      const preset = presetOf(maker.preset);
      const catalog = builtInModelCatalogs()[preset.catalog ?? ''];
      const models = catalog?.opencode?.models ?? [];
      expect(models.find(model => model.default === true)?.id).toBe(maker.start);
      for (const model of models) {
        const other = [...(catalog?.claude?.models ?? []), ...(catalog?.codex?.models ?? [])].find(
          entry => entry.id === model.id && entry.price !== undefined,
        );
        if (other !== undefined) expect(model.price).toEqual(other.price);
      }
    });
  }

  test('GLM is unchanged: its half, its variable and its list (no list of its own, it borrows the Claude one)', () => {
    const glm = presetOf('zai-glm');
    expect(Object.keys(glm.opencode?.env ?? {})).toEqual(['ZHIPU_API_KEY']);
    expect(builtInModelCatalogs().zai?.opencode).toBeUndefined();
  });

  test('a plan key lists no model of a shop that bills by use: Qwen and MiniMax name only the plan’s own models', () => {
    const qwen = builtInModelCatalogs().qwen?.opencode?.models.map(model => model.id) ?? [];
    expect(qwen).toEqual(['qwen3.7-plus']);
    const minimax = builtInModelCatalogs().minimax?.opencode?.models.map(model => model.id) ?? [];
    expect(minimax).toEqual(['MiniMax-M4']);
  });
});
