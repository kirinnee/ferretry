import { describe, expect, test } from 'bun:test';
import { carriesItsModels, launchModelEnvironment, resumedModel } from '../../../daemon/lib/launch-model.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';

const DEEPSEEK = {
  kind: 'claude' as const,
  defaultModel: 'deepseek-flash[1m]',
  secretEnv: { ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}' },
  modelCatalog: { id: 'deepseek', label: 'DeepSeek', customIds: false },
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

describe('carriesItsModels', () => {
  const SOURCES = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };
  const carries = (more: object) =>
    carriesItsModels({ kind: 'templates', id: 'a', harness: 'claude-code', ...more } as never, 'claude', SOURCES);
  const at = (address: string) => ({ env: { ANTHROPIC_BASE_URL: address } });

  test('a key of another company, wherever its file has the address', () => {
    expect(carries({ preset: 'deepseek', ...at('https://api.deepseek.com/anthropic') })).toBe(true);
    expect(carries({ preset: 'openrouter', claude: at('https://openrouter.ai/api') })).toBe(true);
  });
  test('never Claude’s own key, at its own address too, a one-year token, a cloud, or a login with no catalog', () => {
    expect(carries({ preset: 'anthropic-api-key', ...at('https://api.anthropic.com') })).toBe(false);
    expect(carries({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'x' } })).toBe(false);
    expect(carries({ preset: 'amazon-bedrock', env: { CLAUDE_CODE_USE_BEDROCK: '1' } })).toBe(false);
    expect(carries(at('https://my.gateway.test'))).toBe(false);
    expect(carries({ kind: 'withheld', variables: ['ANTHROPIC_BASE_URL'] })).toBe(false);
  });
});
