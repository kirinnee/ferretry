import { describe, expect, it } from 'bun:test';
import { freshName, nameIn, nameTaken, runtimeWords } from '../../../app/lib/runtime-words.ts';
import { loginView, runtimeView } from './support/picker.ts';

const on = (wrapper: string, login: string, more: Record<string, unknown> = {}) =>
  runtimeView({ wrapper, credential: { id: login, store: 'host', status: 'ready' }, ...more } as never);

describe('runtimeWords: a runtime by its name, its one harness and the login that pays', () => {
  it('names a runtime nobody named for its login, and says its harness and login apart', () => {
    const words = runtimeWords(
      [on('claude-a', 'a'), on('codex-b', 'b', { harness: 'codex' })],
      [loginView('a', 'ready', { label: 'work' }), loginView('b', 'ready', { harness: 'codex' })],
    );
    expect(words.get('claude-a')).toEqual({ name: 'Claude · work', harness: 'Claude Code', login: 'Claude · work' });
    expect(words.get('codex-b')).toEqual({ name: 'ChatGPT', harness: 'Codex', login: 'ChatGPT' });
  });

  it('puts the name its owner gave first, whether it is a label or a name that is not machine-made', () => {
    const logins = [loginView('a', 'ready')];
    const labelled = runtimeWords([on('claude-a', 'a', { label: 'Daily driver' })], logins).get('claude-a');
    expect(labelled?.name).toBe('Daily driver');
    expect(labelled?.login).toBe('Claude');
    const named = runtimeWords([on('claude-a', 'a', { name: 'My own one' })], logins).get('My own one');
    expect(named?.name).toBe('My own one');
  });

  it('calls a runtime nobody named by its login, numbered only when that is taken, and never by its harness', () => {
    const logins = [loginView('a', 'ready'), loginView('b', 'ready', { harness: 'codex' })];
    const twins = runtimeWords([on('claude-a', 'a'), on('claude-b', 'a'), on('claude-c', 'a')], logins);
    expect([...twins.values()].map(each => each.name)).toEqual(['Claude', 'Claude 2', 'Claude 3']);
    // The harness is the badge's to say: two harnesses on one login are told apart by number too.
    const harnessApart = runtimeWords(
      [on('claude-a', 'a'), on('codex-a', 'a', { harness: 'codex' })],
      [loginView('a', 'ready', { harnesses: ['claude-code', 'codex'] })],
    );
    expect(harnessApart.get('claude-a')?.name).toBe('Claude');
    expect(harnessApart.get('codex-a')?.name).toBe('Claude 2');
    expect(harnessApart.get('codex-a')?.harness).toBe('Codex');
  });

  it('gives each login’s first runtime its name before any login’s second, whatever the order', () => {
    const logins = [loginView('a', 'ready'), loginView('b', 'ready', { label: 'Claude 2' })];
    const words = runtimeWords([on('claude-a1', 'a'), on('claude-a2', 'a'), on('claude-b', 'b')], logins);
    expect(words.get('claude-a1')?.name).toBe('Claude');
    expect(words.get('claude-b')?.name).toBe('Claude · Claude 2');
    expect(new Set([...words.values()].map(each => each.name)).size).toBe(3);
  });

  it('never moves a name somebody typed: a later runtime that wanted it takes a number', () => {
    const logins = [loginView('a', 'ready')];
    const typed = runtimeWords([on('claude-a', 'a'), on('claude-b', 'a', { label: 'Claude' })], logins);
    expect(typed.get('claude-b')?.name).toBe('Claude');
    expect(typed.get('claude-a')?.name).toBe('Claude 2');
  });

  it('says whose account a login is only when another login reads the same, and takes the logins of hidden runtimes in', () => {
    const logins = [
      loginView('a', 'ready', { email: 'one@example.com' }),
      loginView('b', 'ready', { email: 'two@example.com' }),
    ];
    const listed = [on('claude-a', 'a')];
    const alone = runtimeWords(listed, [loginView('a', 'ready', { email: 'one@example.com' })]).get('claude-a');
    expect(alone).not.toHaveProperty('who');
    // The other runtime is hidden from the list, but its login still makes this one's name ambiguous.
    const hidden = runtimeWords(listed, logins, [...listed, on('claude-b', 'b')]).get('claude-a');
    expect(hidden?.who).toBe('one@example.com');
    expect(hidden?.login).toBe('Claude');
  });

  it('reads a login the machine does not list by its stored id, never as nothing', () => {
    const words = runtimeWords([on('claude-a', 'a')], []);
    expect(words.get('claude-a')?.login).toBe('Claude Code login');
  });
});

describe('nameIn, nameTaken and freshName', () => {
  const words = runtimeWords(
    [on('claude-a', 'a', { label: 'Work Claude' }), on('claude-b', 'b', { label: 'Home' })],
    [loginView('a', 'ready', { label: 'work' }), loginView('b', 'ready', { label: 'home' })],
  );

  it('says a runtime by the name it is shown by, and by its stored name when it is not shown', () => {
    expect(nameIn(words, 'claude-a')).toBe('Work Claude');
    expect(nameIn(words, 'claude-gone')).toBe('claude-gone');
  });

  it('knows a name is taken however it is cased or spaced, except by the one asking', () => {
    expect(nameTaken(words, ' work CLAUDE ')).toBe(true);
    expect(nameTaken(words, 'Work Claude', 'claude-a')).toBe(false);
    expect(nameTaken(words, 'Work Claude', 'claude-b')).toBe(true);
    expect(nameTaken(words, 'Something else')).toBe(false);
  });

  it('offers the login’s name, then numbered from 2, and never the harness', () => {
    expect(freshName(words, 'Claude · new')).toBe('Claude · new');
    expect(freshName(words, 'Home')).toBe('Home 2');
    const more = runtimeWords([on('claude-a', 'a', { label: 'Home' }), on('claude-b', 'a', { label: 'Home 2' })], []);
    expect(freshName(more, 'Home')).toBe('Home 3');
  });
});
