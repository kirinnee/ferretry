import { describe, expect, test } from 'bun:test';
import {
  launchModelEnvironment,
  launchStartModel,
  presetElsewhere,
  readsAnotherCatalog,
  resumedModel,
} from '../../../daemon/lib/launch-model.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';

const DEEPSEEK = {
  kind: 'claude' as const,
  defaultModel: 'deepseek-flash[1m]',
  secretEnv: { ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}' },
  modelCatalog: { id: 'deepseek', label: 'DeepSeek', customIds: false },
  models: [{ id: 'deepseek-flash[1m]', available: true as const }],
  launchEnv: {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-flash[1m]',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash',
    CLAUDE_CODE_SUBAGENT_MODEL: 'deepseek-flash',
  },
};

describe('launchModelEnvironment', () => {
  test('hands on the default and the tier names, and no other variable of the login', () => {
    expect(launchModelEnvironment(DEEPSEEK)).toEqual({
      ANTHROPIC_MODEL: 'deepseek-flash[1m]',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-flash[1m]',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'deepseek-flash[1m]',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash',
      CLAUDE_CODE_SUBAGENT_MODEL: 'deepseek-flash',
    });
  });
  test('the model the owner wrote on the login wins over the list’s default', () => {
    const own = { ...DEEPSEEK, launchEnv: { ...DEEPSEEK.launchEnv, ANTHROPIC_MODEL: 'mine' } };
    expect(launchModelEnvironment(own)?.ANTHROPIC_MODEL).toBe('mine');
  });
  test('a runtime’s pinned model is its published default, whatever its small models are', () => {
    const openrouter = {
      ...DEEPSEEK,
      defaultModel: '~anthropic/claude-sonnet-latest[1m]',
      modelCatalog: { ...DEEPSEEK.modelCatalog, id: 'openrouter' },
    };
    expect(launchModelEnvironment(openrouter)?.ANTHROPIC_MODEL).toBe('~anthropic/claude-sonnet-latest[1m]');
  });
  test('a slot names only a model the runtime serves, else the runtime’s own model', () => {
    const glm = {
      ...DEEPSEEK,
      defaultModel: 'glm-5.3',
      models: [
        { id: 'glm-5.3', available: true as const },
        { id: 'glm-5.3-flash', available: true as const },
        // Published, and not there for this key.
        { id: 'glm-5.4', available: false as const, unavailableReason: 'x' },
      ],
      modelCatalog: { id: 'zai', label: 'GLM', customIds: false },
      launchEnv: {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
      },
    };
    const pinned = {
      ANTHROPIC_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    };
    expect(launchModelEnvironment(glm)).toEqual(pinned);
    // A company that takes ids its list does not have (a gateway) is taken at its word, and so is a runtime that lists nothing.
    const open = { ...glm, modelCatalog: { ...glm.modelCatalog, customIds: true } };
    expect(launchModelEnvironment(open)?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.4');
    expect(launchModelEnvironment({ ...glm, models: [] })?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.4');
    // The owner's own main model need not be on the list, so it is never what a slot falls back to.
    const own = { ...glm, launchEnv: { ...glm.launchEnv, ANTHROPIC_MODEL: 'glm-5.4' } };
    expect(launchModelEnvironment(own)).toEqual({ ...pinned, ANTHROPIC_MODEL: 'glm-5.4' });
    const { ANTHROPIC_MODEL: _main, ...slots } = pinned;
    expect(launchModelEnvironment({ ...glm, secretEnv: { ANTHROPIC_MODEL: '${secret:MODEL}' } })).toEqual(slots);
    // With no model to name instead, the slot is left out.
    expect(launchModelEnvironment({ ...glm, defaultModel: null })).toEqual({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    });
  });
  test('an address or a model kept in the secret store counts by its name, and its value goes nowhere', () => {
    const { ANTHROPIC_BASE_URL: _address, ...rest } = DEEPSEEK.launchEnv;
    const secretEnv = { ANTHROPIC_BASE_URL: '${secret:ADDRESS}' };
    expect(launchModelEnvironment({ ...DEEPSEEK, launchEnv: rest, secretEnv })?.ANTHROPIC_MODEL).toBe(
      'deepseek-flash[1m]',
    );
    const named = launchModelEnvironment({ ...DEEPSEEK, secretEnv: { ANTHROPIC_MODEL: '${secret:MODEL}' } });
    expect(named).not.toHaveProperty('ANTHROPIC_MODEL');
    expect(named?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('deepseek-flash');
  });
  test('a field the owner left empty names nothing', () => {
    const empty = { ...DEEPSEEK, launchEnv: { ANTHROPIC_BASE_URL: 'https://a.test', ANTHROPIC_MODEL: '' } };
    expect(launchModelEnvironment(empty)).toEqual({ ANTHROPIC_MODEL: 'deepseek-flash[1m]' });
  });
  test('says nothing for Claude on a cloud: no address, and its names may be the owner’s own deployments', () => {
    const foundry = {
      ...DEEPSEEK,
      launchEnv: { CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_DEFAULT_OPUS_MODEL: 'my-opus' },
    };
    expect(launchModelEnvironment(foundry)).toBeUndefined();
  });
  test('says nothing for Claude’s own models, for Codex, and for a login with no list', () => {
    expect(
      launchModelEnvironment({ ...DEEPSEEK, modelCatalog: { ...DEEPSEEK.modelCatalog, id: 'anthropic' } }),
    ).toBeUndefined();
    expect(launchModelEnvironment({ ...DEEPSEEK, kind: 'codex', launchEnv: { DEEPSEEK_HOME: 'x' } })).toBeUndefined();
    expect(launchModelEnvironment({ ...DEEPSEEK, modelCatalog: undefined })).toBeUndefined();
  });
});

describe('launchModelEnvironment: the fable slot', () => {
  test('a row an older version published (opus, no fable) gets fable = opus at the first start', () => {
    expect(launchModelEnvironment(DEEPSEEK)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('deepseek-flash[1m]');
  });
  test('a fable of the owner or the list is kept to the letter, in the file and in the secret store', () => {
    const own = { ...DEEPSEEK, launchEnv: { ...DEEPSEEK.launchEnv, ANTHROPIC_DEFAULT_FABLE_MODEL: 'my-fable' } };
    expect(launchModelEnvironment(own)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('my-fable');
    const secret = { ...DEEPSEEK, secretEnv: { ...DEEPSEEK.secretEnv, ANTHROPIC_DEFAULT_FABLE_MODEL: '${secret:F}' } };
    expect(launchModelEnvironment(secret)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
  });
  test('no opus value, no fable value: a gateway that serves Claude\u2019s own Fable is left as today', () => {
    const { ANTHROPIC_DEFAULT_OPUS_MODEL: _opus, ...rest } = DEEPSEEK.launchEnv;
    expect(launchModelEnvironment({ ...DEEPSEEK, launchEnv: rest })).not.toHaveProperty(
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
    );
  });
  test('a slot the runtime does not serve names the runtime\u2019s default, fable too', () => {
    const glm = {
      ...DEEPSEEK,
      defaultModel: 'glm-5.3',
      models: [{ id: 'glm-5.3', available: true as const }],
      modelCatalog: { id: 'zai', label: 'GLM', customIds: false },
      launchEnv: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4' },
    };
    expect(launchModelEnvironment(glm)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('glm-5.3');
  });
  test('a gateway whose opus value is itself a Claude name writes no fable; the same gateway with a maker\u2019s model does', () => {
    const gateway = {
      ...DEEPSEEK,
      defaultModel: 'glm-5.4',
      models: [],
      modelCatalog: { id: 'gateway', label: 'Gateway', customIds: true },
      launchEnv: {
        ANTHROPIC_BASE_URL: 'https://litellm.example.test',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6',
      },
    };
    expect(launchModelEnvironment(gateway)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
    expect(launchModelEnvironment(gateway)?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('claude-opus-5-6');
    const prefixed = {
      ...gateway,
      launchEnv: { ...gateway.launchEnv, ANTHROPIC_DEFAULT_OPUS_MODEL: 'anthropic/claude-opus-5-6' },
    };
    expect(launchModelEnvironment(prefixed)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
    const maker = { ...gateway, launchEnv: { ...gateway.launchEnv, ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4' } };
    expect(launchModelEnvironment(maker)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('glm-5.4');
  });
  test('OpenRouter\u2019s row that has its fable already keeps it, Claude-named opus and all', () => {
    const openrouter = {
      ...DEEPSEEK,
      defaultModel: '~anthropic/claude-opus-latest[1m]',
      models: [],
      modelCatalog: { id: 'openrouter', label: 'OpenRouter', customIds: false },
      launchEnv: {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
        ANTHROPIC_DEFAULT_OPUS_MODEL: '~anthropic/claude-opus-latest[1m]',
        ANTHROPIC_DEFAULT_FABLE_MODEL: '~anthropic/claude-opus-latest[1m]',
      },
    };
    expect(launchModelEnvironment(openrouter)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('~anthropic/claude-opus-latest[1m]');
  });
  test('a cloud switched on, in the file or in the secret store, writes no fable slot even with an address', () => {
    const foundry = { ...DEEPSEEK, launchEnv: { ...DEEPSEEK.launchEnv, CLAUDE_CODE_USE_FOUNDRY: '1' } };
    expect(launchModelEnvironment(foundry)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
    const kept = { ...DEEPSEEK, secretEnv: { ...DEEPSEEK.secretEnv, CLAUDE_CODE_USE_FOUNDRY: '${secret:C}' } };
    expect(launchModelEnvironment(kept)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
    // Switched off, it is no cloud.
    const off = { ...DEEPSEEK, launchEnv: { ...DEEPSEEK.launchEnv, CLAUDE_CODE_USE_FOUNDRY: '0' } };
    expect(launchModelEnvironment(off)?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('deepseek-flash[1m]');
  });
  test('Claude\u2019s own key and the clouds that serve it write no fable slot', () => {
    for (const id of ['anthropic', 'amazon-bedrock', 'bedrock-mantle', 'google-vertex']) {
      const own = { ...DEEPSEEK, modelCatalog: { id, label: id, customIds: false } };
      expect(launchModelEnvironment(own)).not.toHaveProperty('ANTHROPIC_DEFAULT_FABLE_MODEL');
    }
  });
});

describe('launchStartModel', () => {
  const CLAUDE = {
    kind: 'claude' as const,
    defaultModel: 'claude-opus-5-6',
    secretEnv: {},
    modelCatalog: { id: 'anthropic', label: 'Claude', customIds: false },
  };
  test('names the default the picker shows, with the window it was published with', () => {
    expect(launchStartModel(CLAUDE)).toBe('claude-opus-5-6');
    expect(launchStartModel({ ...CLAUDE, defaultModel: 'claude-opus-5-6[1m]' })).toBe('claude-opus-5-6[1m]');
  });
  test('names nothing on another company, on a cloud, with no list, and where the model is a secret', () => {
    expect(launchStartModel(DEEPSEEK)).toBeUndefined();
    expect(launchStartModel({ ...CLAUDE, launchEnv: { CLAUDE_CODE_USE_BEDROCK: '1' } })).toBeUndefined();
    for (const off of ['', '0', 'false'])
      expect(launchStartModel({ ...CLAUDE, launchEnv: { CLAUDE_CODE_USE_BEDROCK: off } })).toBe('claude-opus-5-6');
    expect(launchStartModel({ ...CLAUDE, modelCatalog: undefined })).toBeUndefined();
    expect(launchStartModel({ ...CLAUDE, defaultModel: null })).toBeUndefined();
    expect(launchStartModel({ ...CLAUDE, secretEnv: { ANTHROPIC_MODEL: '${secret:M}' } })).toBeUndefined();
  });
});

describe('resumedModel', () => {
  const OPENROUTER = ['~anthropic/claude-opus-latest[1m]', '~anthropic/claude-sonnet-latest[1m]'];

  test('finds the model a conversation was switched to, spelled as the list has it', () => {
    expect(resumedModel('deepseek-v4-pro', ['deepseek-flash[1m]', 'deepseek-v4-pro[1m]'])).toBe('deepseek-v4-pro[1m]');
    expect(resumedModel('MiniMax-M3', ['MiniMax-M4', 'MiniMax-M3'])).toBe('MiniMax-M3');
    expect(resumedModel('anthropic/claude-opus-5.5', OPENROUTER)).toBe('~anthropic/claude-opus-latest[1m]');
  });
  test('never brings back a name the company does not list', () => {
    expect(resumedModel('claude-opus-5-5', ['deepseek-flash[1m]'])).toBeUndefined();
    expect(resumedModel('claude-opus-5-5', OPENROUTER)).toBeUndefined();
  });
});

describe('which logins must not start Claude Code without a model', () => {
  const login = (store: string, names: string[], preset?: string) =>
    ({
      store,
      environment: {
        variables: names.map(name => ({ name })),
        ...(preset === undefined ? {} : { preset: { id: preset } }),
      },
    }) as never;

  test('presetElsewhere: only a key made from a preset that has an address', () => {
    expect(presetElsewhere(login('environment', ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'], 'deepseek'))).toBe(
      'deepseek',
    );
    expect(presetElsewhere(login('environment', ['ANTHROPIC_API_KEY'], 'anthropic-api-key'))).toBeUndefined();
    expect(presetElsewhere(login('environment', ['CLAUDE_CODE_OAUTH_TOKEN']))).toBeUndefined();
    expect(presetElsewhere(login('environment', ['CLAUDE_CODE_USE_BEDROCK'], 'amazon-bedrock'))).toBeUndefined();
    expect(presetElsewhere(login('environment', ['ANTHROPIC_BASE_URL']))).toBeUndefined();
    expect(presetElsewhere({ store: 'host' })).toBeUndefined();
  });
  test('readsAnotherCatalog: another company’s, never Claude’s own, never none', () => {
    const sources = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };
    const reads = (preset: string) => readsAnotherCatalog(preset, 'claude', sources);
    expect(['deepseek', 'openrouter', 'zai-glm', 'minimax'].map(reads)).toEqual([true, true, true, true]);
    expect(['anthropic-api-key', 'gone'].map(reads)).toEqual([false, false]);
  });
});
