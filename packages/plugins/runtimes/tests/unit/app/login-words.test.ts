import { describe, expect, it } from 'bun:test';
import { loginWords } from '../../../app/lib/login-words.ts';
import { loginView, runtimeView } from './support/picker.ts';

const catalog = (label: string) => ({
  catalog: { id: 'c', label, origin: 'built-in' as const, customIds: false, docs: 'https://example.test' },
  choices: [{ id: 'm', label: 'M', efforts: [], available: true }],
  default: 'm',
});

const runtime = (wrapper: string, login: string, store: 'host' | 'ferretry' | 'environment', more = {}) =>
  runtimeView({ wrapper, credential: { id: login, store, status: 'ready' }, ...more } as never);

describe('loginWords: a login by its own name, with no tool in it', () => {
  it('names a login as the first page of a computer does, by the logins’ own list', () => {
    const words = loginWords(
      [runtime('claude-a', 'a', 'host'), runtime('codex-b', 'b', 'host', { harness: 'codex' })],
      [loginView('a', 'ready', { label: 'work' }), loginView('b', 'ready', { harness: 'codex' })],
    );
    expect(words.get('a')).toEqual({ name: 'Claude · work' });
    expect(words.get('b')).toEqual({ name: 'ChatGPT' });
  });

  it('never puts an email in a name, and gives one only when two logins would otherwise read alike', () => {
    const logins = [
      loginView('a', 'ready', { email: 'one@example.com' }),
      loginView('b', 'ready', { email: 'two@example.com' }),
      loginView('c', 'ready', { harness: 'codex', email: 'three@example.com' }),
    ];
    const words = loginWords(
      [runtime('r1', 'a', 'host'), runtime('r2', 'b', 'host'), runtime('r3', 'c', 'host', { harness: 'codex' })],
      logins,
    );
    // Two Claude logins: the second is numbered, and each says whose it is. The Codex one is alone, so it says nothing.
    expect(words.get('a')).toEqual({ name: 'Claude', who: 'one@example.com' });
    expect(words.get('b')).toEqual({ name: 'Claude 2', who: 'two@example.com' });
    expect(words.get('c')).toEqual({ name: 'ChatGPT' });
    expect([...words.values()].map(each => each.name).join(' ')).not.toContain('@');
  });

  it('says nobody’s email for a twin that has none', () => {
    const words = loginWords(
      [runtime('r1', 'a', 'host'), runtime('r2', 'b', 'host')],
      [loginView('a', 'ready'), loginView('b', 'ready', { email: undefined })],
    );
    expect(words.get('a')).toEqual({ name: 'Claude' });
    expect(words.get('b')).toEqual({ name: 'Claude 2' });
  });

  it('names only the logins the runtimes spend, unless it is asked for every one', () => {
    const logins = [loginView('a', 'ready', { label: 'one' }), loginView('b', 'ready', { label: 'two' })];
    const used = [runtime('r1', 'a', 'host')];
    expect([...loginWords(used, logins).keys()]).toEqual(['a']);
    expect([...loginWords(used, logins, true).keys()].toSorted()).toEqual(['a', 'b']);
    expect(loginWords(used, logins, true).get('b')).toEqual({ name: 'Claude · two' });
  });

  it('names a key by its list of models when the login says neither a label nor a provider', () => {
    const key = loginView('glm', 'ready', { store: 'environment' });
    const words = loginWords([runtime('r1', 'glm', 'environment', { models: catalog('GLM / Z.ai') })], [key]);
    expect(words.get('glm')).toEqual({ name: 'GLM / Z.ai' });
  });

  it('keeps a key’s own label, and its provider, ahead of its list of models', () => {
    const labelled = loginView('k1', 'ready', { store: 'environment', label: 'work key' });
    const preset = loginView('k2', 'ready', {
      store: 'environment',
      environment: { preset: { id: 'deepseek', label: 'DeepSeek', docs: 'https://example.test' } },
    } as never);
    const words = loginWords(
      [
        runtime('r1', 'k1', 'environment', { models: catalog('Other') }),
        runtime('r2', 'k2', 'environment', { models: catalog('Other') }),
      ],
      [labelled, preset],
    );
    expect(words.get('k1')).toEqual({ name: 'work key' });
    expect(words.get('k2')).toEqual({ name: 'DeepSeek' });
  });

  it('says a key with no list of models "API key"', () => {
    const words = loginWords([runtime('r1', 'k', 'environment')], [loginView('k', 'ready', { store: 'environment' })]);
    expect(words.get('k')).toEqual({ name: 'API key' });
  });

  it('names a login the list does not hold by its tool, or by its key’s list of models', () => {
    const words = loginWords(
      [
        runtime('r1', 'gone-host', 'host'),
        runtime('r2', 'gone-ferretry', 'ferretry', { harness: 'codex' }),
        runtime('r3', 'gone-key', 'environment', { models: catalog('DeepSeek') }),
        runtime('r4', 'gone-bare-key', 'environment'),
        runtime('r5', 'gone-dsh', 'host', { harness: 'dsh', harnessDisplayName: 'DeepSeek dsh' }),
      ],
      [],
    );
    expect(words.get('gone-host')).toEqual({ name: 'Claude Code login' });
    expect(words.get('gone-ferretry')).toEqual({ name: 'Codex login' });
    expect(words.get('gone-key')).toEqual({ name: 'DeepSeek' });
    expect(words.get('gone-bare-key')).toEqual({ name: 'API key' });
    expect(words.get('gone-dsh')).toEqual({ name: 'DeepSeek dsh login' });
  });

  it('has nothing for no runtimes, and names every login when asked', () => {
    expect(loginWords([], [loginView('a', 'ready')]).size).toBe(0);
    expect(loginWords([], [loginView('a', 'ready')], true).get('a')).toEqual({ name: 'Claude' });
  });
});
