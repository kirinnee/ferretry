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
