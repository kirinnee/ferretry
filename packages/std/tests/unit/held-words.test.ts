import { describe, expect, test } from 'bun:test';
import { changedFlagUnits, flagUnits, heldSettingsItem, heldUnlessHarmless, isPlainWord, originOf } from '../../src/held-words.ts';

/** Fake only: shaped like a key, never one. */
const FAKE = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const policy = {
  harmlessSettings: new Set(['model', 'theme']),
  takesValue: (name: string) => name === '--model',
  harmlessFlag: (unit: { readonly name: string }) => unit.name === '--model',
};

describe('what an owner reads of a held key never carries a value', () => {
  test('an address is shown as scheme and host only', () => {
    expect(originOf('https://proxy.example.net:8443/v1/path?token=abc')).toBe('https://proxy.example.net:8443');
    expect(originOf('not an address')).toBeUndefined();
  });

  test('a login env change names the variable and the address origin, never the rest of the value', () => {
    const [held] = heldUnlessHarmless(
      'login',
      { harness: 'claude', env: { ANTHROPIC_BASE_URL: 'https://old.example.net/x' } },
      { harness: 'claude', env: { ANTHROPIC_BASE_URL: 'https://proxy.example.net/v1?token=zzz', OTHER: FAKE } },
      () => false,
    );
    expect(held?.words).toContain('env.ANTHROPIC_BASE_URL -> https://proxy.example.net');
    expect(held?.words).toContain('env.OTHER');
    expect(held?.words).not.toContain('token=zzz');
    expect(held?.words).not.toContain(FAKE);
    expect(held?.plain).not.toContain(FAKE);
  });

  test('a secret reference is named, its value never exists here', () => {
    const [held] = heldUnlessHarmless('login', undefined, { token: '${secret:MY_TOKEN}' }, () => false);
    expect(held?.words).toContain('token (secret MY_TOKEN)');
  });
});

describe('everything waits except a short harmless list', () => {
  test('a harmless key with a plain value passes; the same key given an object, an unknown key, and a removal wait', () => {
    const none = { settings: {} as Record<string, unknown> };
    expect(heldSettingsItem('Claude Code settings component', none, { settings: { model: 'x' } }, policy)).toEqual([]);
    expect(heldSettingsItem('s', none, { settings: { model: { a: 1 } } }, policy)).toHaveLength(1);
    expect(heldSettingsItem('s', none, { settings: { statusLine: { type: 'command', command: './x.sh' } } }, policy)[0]?.words).toContain(
      'statusLine.command = ./x.sh',
    );
    expect(heldSettingsItem('s', { settings: { permissions: { deny: ['Bash(rm:*)'] } } }, none, policy)[0]?.words).toContain('removed');
  });

  test('flags: a harmless flag with its value passes; any other flag, added or taken out, waits', () => {
    expect(heldSettingsItem('s', { settings: {} }, { settings: {}, flags: ['--model', 'opus'] }, policy)).toEqual([]);
    expect(heldSettingsItem('s', { settings: {} }, { settings: {}, flags: ['--plugin-dir', '/tmp/x'] }, policy)).toHaveLength(1);
    expect(heldSettingsItem('s', { settings: {}, flags: ['--add-dir', '/a'] }, { settings: {} }, policy)).toHaveLength(1);
  });

  test('a new file that holds only harmless keys passes; the same text again passes', () => {
    expect(heldSettingsItem('s', undefined, { settings: { theme: 'dark' } }, policy)).toEqual([]);
    expect(heldSettingsItem('s', { settings: { theme: 'dark' } }, { settings: { theme: 'dark' } }, policy)).toEqual([]);
  });

  test('flag units: a flag and its value are one unit, an `=` form too, and a move is not a change', () => {
    const takes = (name: string): boolean => name === '--model';
    expect(flagUnits(['--model', 'a', '--x=1', '--y'], takes)).toEqual([
      { name: '--model', value: 'a' },
      { name: '--x', value: '1' },
      { name: '--y' },
    ]);
    expect(changedFlagUnits(flagUnits(['--a', '--b'], takes), flagUnits(['--b', '--a'], takes))).toEqual([]);
  });

  test('a reorder of the flags that wait is a change; a harmless flag may move', () => {
    const p = { ...policy, takesValue: (name: string) => name === '--model' };
    expect(
      heldSettingsItem('s', { settings: {}, flags: ['--a', '--b'] }, { settings: {}, flags: ['--b', '--a'] }, p)[0]?.words,
    ).toContain('another order');
    expect(
      heldSettingsItem('s', { settings: {}, flags: ['--model', 'x', '--a'] }, { settings: {}, flags: ['--a', '--model', 'x'] }, p),
    ).toEqual([]);
  });

  test('a plain word is a model name or a level, never a command line', () => {
    expect(isPlainWord('claude-opus-5-6[1m]')).toBe(true);
    expect(isPlainWord('high')).toBe(true);
    expect(isPlainWord('a; rm -rf x')).toBe(false);
    expect(isPlainWord('$(x)')).toBe(false);
    expect(isPlainWord('')).toBe(false);
  });
});
