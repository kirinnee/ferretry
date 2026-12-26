import { describe, expect, test } from 'bun:test';
import { START_EXPLAINED_MAX } from '@ferretry/core-ferrets/contract';
import {
  tmuxMissingSentence,
  tmuxTooOldSentence,
  tmuxUnavailable,
} from '../../../../daemon/adapters/tmux/tmux-unavailable.ts';

const BASE =
  'tmux is missing on this computer, and no ferret can start without it. Settings, Computer tools installs it';

/** A computer that has exactly these programs, at these places. */
const has =
  (...names: string[]) =>
  async (name: string): Promise<string | undefined> =>
    names.includes(name) ? `/usr/bin/${name}` : undefined;

describe('the sentence for a computer with no tmux', () => {
  test('apt, dnf, then Homebrew (no sudo on a Mac), by what the same lookup finds', async () => {
    expect(await tmuxMissingSentence(has('apt-get'))).toBe(`${BASE}, or in a terminal: sudo apt install tmux`);
    expect(await tmuxMissingSentence(has('dnf'))).toBe(`${BASE}, or in a terminal: sudo dnf install tmux`);
    expect(await tmuxMissingSentence(has('brew'))).toBe(`${BASE}, or in a terminal: brew install tmux`);
    expect(await tmuxMissingSentence(has('apt-get', 'brew'))).toBe(`${BASE}, or in a terminal: sudo apt install tmux`);
  });

  test('nothing found, or a Nix computer: the sentence ends after "installs it."', async () => {
    expect(await tmuxMissingSentence(has())).toBe(`${BASE}.`);
    expect(await tmuxMissingSentence(has('nix', 'apt-get'))).toBe(`${BASE}.`);
    expect(await tmuxMissingSentence(has('nix-env', 'brew'))).toBe(`${BASE}.`);
  });

  test('a lookup that fails is the plain sentence, not a failure', async () => {
    const broken = async (): Promise<string | undefined> => {
      throw new Error('no lookup');
    };
    expect(await tmuxMissingSentence(broken)).toBe(`${BASE}.`);
  });
});

/** The check over a computer where tmux is (or is not) at one path, with the answer of `-V` as set. */
function computer(state: { tmux: string | undefined; label?: string | undefined }) {
  const asked = { release: 0 };
  const deps = {
    locate: async (name: string) =>
      name === 'tmux' ? state.tmux : name === 'apt-get' ? '/usr/bin/apt-get' : undefined,
    release: async () => {
      asked.release += 1;
      return state.label;
    },
  };
  return { state, asked, check: tmuxUnavailable(deps) };
}

describe('Runner.unavailable of the tmux runner', () => {
  test('no tmux: the sentence with the line for this computer', async () => {
    const c = computer({ tmux: undefined });
    expect(await c.check()).toBe(`${BASE}, or in a terminal: sudo apt install tmux`);
    expect(c.asked.release).toBe(0);
  });

  test('tmux installed a minute later is found by the next ask: nothing is remembered about its absence', async () => {
    const c = computer({ tmux: undefined, label: 'tmux 3.4' });
    expect(await c.check()).toContain('tmux is missing');
    c.state.tmux = '/usr/bin/tmux';
    expect(await c.check()).toBeUndefined();
  });

  test('3.2 and newer, a next- build and a letter release are fine', async () => {
    for (const label of ['tmux 3.2', 'tmux 3.4', 'tmux 3.6a', 'tmux next-3.7', 'tmux 4.0']) {
      expect(await computer({ tmux: '/usr/bin/tmux', label }).check()).toBeUndefined();
    }
  });

  test('older than 3.2 says which release it is, and that ferrets need 3.2 or newer', async () => {
    const c = computer({ tmux: '/usr/bin/tmux', label: 'tmux 3.0a' });
    expect(await c.check()).toBe(tmuxTooOldSentence('3.0a'));
    expect(tmuxTooOldSentence('3.0a')).toContain('The tmux on this computer is 3.0a, and ferrets need 3.2 or newer.');
    expect(await computer({ tmux: '/usr/bin/tmux', label: 'tmux 2.9' }).check()).toContain('2.9');
  });

  test('an answer that cannot be read does not block, and is asked again next time (never remembered)', async () => {
    const c = computer({ tmux: '/usr/bin/tmux', label: undefined });
    expect(await c.check()).toBeUndefined();
    expect(await c.check()).toBeUndefined();
    expect(c.asked.release).toBe(2);
    const odd = computer({ tmux: '/usr/bin/tmux', label: 'tmux master' });
    expect(await odd.check()).toBeUndefined();
  });

  test('a tmux that is new enough is remembered per path: `tmux -V` is asked once, another path is another file', async () => {
    const c = computer({ tmux: '/usr/bin/tmux', label: 'tmux 3.4' });
    await c.check();
    await c.check();
    expect(c.asked.release).toBe(1);
    c.state.tmux = '/home/someone/.nix-profile/bin/tmux';
    await c.check();
    expect(c.asked.release).toBe(2);
  });

  test('a tmux that is too old is asked EVERY time: upgraded in place (same path, same file time), the very next start works', async () => {
    const c = computer({ tmux: '/nix/store/x/bin/tmux', label: 'tmux 3.0a' });
    expect(await c.check()).toBe(tmuxTooOldSentence('3.0a'));
    expect(await c.check()).toBe(tmuxTooOldSentence('3.0a'));
    expect(c.asked.release).toBe(2);
    c.state.label = 'tmux 3.6a';
    expect(await c.check()).toBeUndefined();
    expect(c.asked.release).toBe(3);
    await c.check();
    expect(c.asked.release).toBe(3);
  });

  test('the longest sentence a person can be told fits the 300 characters a start_failed explanation keeps', async () => {
    const longest = [
      tmuxTooOldSentence('openbsd-3.1-rc99'),
      await tmuxMissingSentence(has('dnf')),
      await tmuxMissingSentence(has('apt-get')),
    ];
    for (const sentence of longest) expect(sentence.length).toBeLessThanOrEqual(START_EXPLAINED_MAX);
  });
});
