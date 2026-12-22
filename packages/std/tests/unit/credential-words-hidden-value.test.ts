import { describe, expect, it } from 'bun:test';
import { hiddenValue, unnamedRanges } from '../../src/credential-words/index.ts';

// Every value here is a made-up stand-in.
const KEYLIKE = 'Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa';
const HASH40 = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
const UUID = '3f2b8c1e-9a47-4d65-b0e1-7c2a5d9e4f10';
const HASH64 = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3a94a8fe5ccb19ba61c4c0873';

describe('the one hidden-value predicate', () => {
  it('hides a value under a credential name', () => expect(hiddenValue('apiKey', 'abcdefghij1234')).toBe(true));
  it('hides a long key-like run under any name', () => expect(hiddenValue('note', KEYLIKE)).toBe(true));
  it('hides a sealed field by its name', () => expect(hiddenValue('vault.iv', 'QUJDREVGR0hJSktMTU5P')).toBe(true));
  it('hides a value nested in a list', () => expect(hiddenValue('vault', [{ iv: 'QUJDREVGR0hJSktMTU5P' }])).toBe(true));
  it('hides a value under the last part of a dotted key', () =>
    expect(hiddenValue('env.API_TOKEN', 'abcdefghij1234')).toBe(true));
  it('hides a bare 40 or 64 hex run by default', () => {
    expect(hiddenValue('commit', HASH40)).toBe(true);
    expect(hiddenValue('commit', HASH64)).toBe(true);
  });
  it('can leave a bare 40 or 64 hex run readable when asked', () => {
    expect(hiddenValue('commit', HASH40, 'show')).toBe(false);
    expect(hiddenValue('commit', HASH64, 'show')).toBe(false);
  });
  it('still hides a key-like run when ids are shown', () => expect(hiddenValue('note', KEYLIKE, 'show')).toBe(true));
  it('keeps a model name, a path and a plain id readable', () => {
    for (const [name, value] of [
      ['model', 'claude-opus-5-6'],
      ['cwd', '/home/someone/project/src'],
      ['id', 'runtime-3'],
      ['mode', 'plan'],
      ['count', 4],
      ['flags', ['--verbose']],
      ['url', 'https://example.com/docs'],
    ] as const)
      expect(hiddenValue(name, value)).toBe(false);
  });
  it('does not throw on a value with no JSON text', () => expect(hiddenValue('x', undefined)).toBe(false));
});

describe('what the option reaches', () => {
  it('hides a 36-character id under both settings', () => {
    expect(hiddenValue('id', UUID)).toBe(true);
    expect(hiddenValue('id', UUID, 'show')).toBe(true);
  });
});

describe('the unnamed ranges', () => {
  it('leave out only an exact 40 or 64 hex run when ids are shown', () => {
    expect(unnamedRanges(HASH40, 'show')).toEqual([]);
    expect(unnamedRanges(HASH40, 'hide')).toHaveLength(1);
    expect(unnamedRanges(KEYLIKE, 'show')).toHaveLength(1);
  });
});

describe('the readable-names option', () => {
  const KEBAB = 'review-loop-manager-for-large-pull-requests';
  const STORE = '/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-claude-code-2.1.0/bin/claude';
  it('hides a dashed name and a store path by default', () => {
    expect(hiddenValue('note', KEBAB)).toBe(true);
    expect(hiddenValue('note', STORE)).toBe(true);
  });
  it('leaves a dashed name of words and a store path readable when asked', () => {
    expect(hiddenValue('note', KEBAB, 'show', 'show')).toBe(false);
    expect(hiddenValue('note', STORE, 'show', 'show')).toBe(false);
  });
  it('still hides a UUID, an id that holds one and a key-like run when names are shown', () => {
    for (const value of [
      UUID,
      'fy_daemon_0b6c1a529f0e4d7a8c3b5e2f',
      KEYLIKE,
      'ab12-cd34-ef56-gh78-ij90-kl12-mn34-op56',
    ])
      expect([value, hiddenValue('note', value, 'show', 'show')]).toEqual([value, true]);
  });
  it('judges the rest of a store path after its hash', () => {
    expect(hiddenValue('note', '/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-python3-3.13.7', 'show', 'show')).toBe(
      false,
    );
    expect(hiddenValue('note', `/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-${KEYLIKE}`, 'show', 'show')).toBe(true);
  });
  it('does not leave a hash readable by showing names alone', () =>
    expect(hiddenValue('note', HASH40, 'hide', 'show')).toBe(true));
  it('does not leave a name readable by showing ids alone', () =>
    expect(hiddenValue('note', KEBAB, 'show', 'hide')).toBe(true));
  it('leaves out only the name runs of a text', () => {
    expect(unnamedRanges(`use ${KEBAB} with ${KEYLIKE}`, 'show', 'show')).toHaveLength(1);
  });
});
