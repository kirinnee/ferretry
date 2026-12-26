import { describe, expect, it } from 'bun:test';
import {
  type NamedRuntime,
  harnessWord,
  isMachineMadeRuntimeName,
  modelDisplayName,
  modelWords,
  profileDisplayName,
  runtimeToolName,
  terminalSignInWords,
} from '../../contract/index.ts';

const source = (overrides: Partial<NamedRuntime> & Pick<NamedRuntime, 'harness'>): NamedRuntime => ({
  name: overrides.harness === 'codex' ? 'codex-you' : 'claude-you',
  credential: { id: overrides.harness === 'codex' ? 'codex-you' : 'claude-you', store: 'host' },
  ...overrides,
});

describe('the small words runtimes share (the name of a runtime is runtime-words.test.ts)', () => {
  it('reads the names the machine makes as machine-made', () => {
    const claude = source({ harness: 'claude-code' });
    for (const name of ['claude-you', 'claude-default', 'claude-default-2', 'claude']) {
      expect(isMachineMadeRuntimeName({ ...claude, name })).toBe(true);
    }
    // A derived runtime is named by its login's id, whatever that id is spelled like.
    expect(isMachineMadeRuntimeName({ ...claude, name: 'work', credential: { id: 'work', store: 'ferretry' } })).toBe(
      true,
    );
    expect(isMachineMadeRuntimeName({ ...claude, name: 'Claude Atelier' })).toBe(false);
  });

  it('says the harness in the words a person uses', () => {
    expect(harnessWord('claude-code')).toBe('Claude');
    expect(harnessWord('codex')).toBe('Codex');
  });

  it('names the built-in profiles in words and leaves the owner’s own profile as typed', () => {
    expect(profileDisplayName('ferretry-codex')).toBe('Ferretry standard for Codex');
    expect(profileDisplayName('ferretry-claude-code')).toBe('Ferretry standard for Claude');
    expect(profileDisplayName('ferretry-claude-pinned-opus-5')).toBe('Ferretry standard for Claude, pinned to opus-5');
    expect(profileDisplayName('ferretry-claude-pinned-opus-5-own')).toBe(
      "Ferretry standard for Claude, pinned to opus-5 (this machine's own)",
    );
    expect(profileDisplayName('Review')).toBe('Review');
    expect(profileDisplayName('ferretry-codexy')).toBe('ferretry-codexy');
  });

  it('names the profiles an import makes in words, never as claude-default', () => {
    expect(profileDisplayName('claude-default')).toBe('Your Claude setup');
    expect(profileDisplayName('codex-default')).toBe('Your Codex setup');
    expect(profileDisplayName('codex-default-2')).toBe('Your Codex setup (2)');
    expect(profileDisplayName('claude-starter')).toBe('Claude starter');
    // Only the two words an import uses: a profile the owner made with a similar name stays as typed.
    expect(profileDisplayName('claude-review')).toBe('claude-review');
  });
});

describe('model names and the terminal sign-in words (O12 S2)', () => {
  const choices = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-haiku-5-5' }];

  it('names a model by its catalog label and falls back to the id', () => {
    expect(modelDisplayName('claude-opus-5-5', choices)).toBe('Opus 5.5');
    expect(modelDisplayName('claude-haiku-5-5', choices)).toBe('claude-haiku-5-5');
    expect(modelDisplayName('gpt-6.1-sol')).toBe('gpt-6.1-sol');
    expect(modelDisplayName('gpt-6.1-sol', choices)).toBe('gpt-6.1-sol');
  });

  it('never calls a terminal sign-in Ferretry cannot see "ready"', () => {
    expect(terminalSignInWords('host', 'ready')).toBe('Uses the sign-in on this machine');
    expect(terminalSignInWords('host', 'needs_sign_in')).toBeUndefined();
    expect(terminalSignInWords('ferretry', 'ready')).toBeUndefined();
    expect(terminalSignInWords('environment', 'ready')).toBeUndefined();
  });
});

describe('runtimeToolName: the tool a runtime runs its ferrets in', () => {
  it('is the tool as a person says it, its own display name first', () => {
    expect(runtimeToolName({ harness: 'claude-code' })).toBe('Claude Code');
    expect(runtimeToolName({ harness: 'codex' })).toBe('Codex');
    expect(runtimeToolName({ harness: 'opencode', harnessDisplayName: 'OpenCode' })).toBe('OpenCode');
    expect(runtimeToolName({ harness: 'claude-code', harnessDisplayName: 'Claude' })).toBe('Claude');
  });

  it('says a tool it has no words for as it is', () => {
    expect(runtimeToolName({ harness: 'dsh' })).toBe('dsh');
  });
});

describe('modelWords: a model as a person says it', () => {
  const choices = [{ id: 'opus[1m]', label: 'Opus (catalog)' }, { id: 'raw' }];

  it('takes the name its login’s list gives it', () => {
    expect(modelWords('opus[1m]', choices)).toBe('Opus (catalog)');
  });

  it('falls back to the words a Claude id is made of', () => {
    expect(modelWords('opus')).toBe('Opus');
    expect(modelWords('sonnet')).toBe('Sonnet');
    expect(modelWords('haiku')).toBe('Haiku');
    expect(modelWords('fable')).toBe('Fable');
    expect(modelWords('opus[1m]')).toBe('Opus (1M context)');
    expect(modelWords('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelWords('claude-sonnet-5')).toBe('Sonnet 5');
    expect(modelWords('claude-opus-5-5[1m]')).toBe('Opus 5.5 (1M context)');
  });

  it('falls back to the words a GPT id is made of', () => {
    expect(modelWords('gpt-6')).toBe('GPT-6');
    expect(modelWords('gpt-6-sol')).toBe('GPT-6 Sol');
    expect(modelWords('gpt-6.2-sol-high')).toBe('GPT-6.2 Sol High');
  });

  it('leaves an id of any other shape as it is, even when a list holds it with no label', () => {
    expect(modelWords('glm-5.3')).toBe('glm-5.3');
    expect(modelWords('raw', choices)).toBe('raw');
    expect(modelWords('deepseek/flash', [])).toBe('deepseek/flash');
  });
});
