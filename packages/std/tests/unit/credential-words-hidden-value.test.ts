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

describe('the name rule a display reads', () => {
  it('hides a value under a name that ends in a credential word', () => {
    for (const name of ['DBPASSWORD', 'SIGNING_KEY', 'AZURE_OPENAI_KEY', 'apiTokens'])
      expect(hiddenValue(name, '84719302')).toBe(true);
  });
  it('hides a value under a plain name when it is a private key header', () => {
    expect(hiddenValue('NOTE', '-----BEGIN PRIVATE KEY-----')).toBe(true);
    expect(hiddenValue('NOTE', '-----BEGIN RSA PRIVATE KEY-----')).toBe(true);
  });
  it('leaves a short plain value under a plain name readable', () => {
    expect(hiddenValue('MODE', '84719302')).toBe(false);
  });
});

describe('what each reading leaves readable', () => {
  const KEBAB = '--dangerously-bypass-approvals-and-sandbox';
  const PACKAGE = '@scope/server-sequential-thinking-extended-edition';
  const STORE = '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-nodejs-22/bin/node';
  it('hide leaves nothing readable', () => {
    for (const text of [HASH40, UUID, KEBAB]) expect(hiddenValue('x', text, 'hide')).toBe(true);
  });
  it('show leaves only a bare hex id readable', () => {
    expect(hiddenValue('x', HASH64, 'show')).toBe(false);
    for (const text of [UUID, KEBAB]) expect(hiddenValue('x', text, 'show')).toBe(true);
  });
  it('settings leaves a kebab word readable, and still hides a hex id, a UUID and a key-like run', () => {
    expect(hiddenValue('x', KEBAB, 'settings')).toBe(false);
    expect(hiddenValue('x', 'allow-dangerously-skip-permissions', 'settings')).toBe(false);
    for (const text of [HASH40, UUID, KEYLIKE]) expect(hiddenValue('x', text, 'settings')).toBe(true);
  });
  it('words leaves a hex id, a UUID, a kebab word, a package and a store path readable, and still hides a key-like run', () => {
    for (const text of [HASH40, UUID, KEBAB, PACKAGE, STORE, `https://example.com/commit/${HASH40}`])
      expect(hiddenValue('x', text, 'words')).toBe(false);
    for (const text of [
      KEYLIKE,
      `https://example.com/${KEYLIKE}`,
      '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-' + KEYLIKE,
    ])
      expect(hiddenValue('x', text, 'words')).toBe(true);
  });
});

describe('the unnamed ranges', () => {
  it('leave out only an exact 40 or 64 hex run when ids are shown', () => {
    expect(unnamedRanges(HASH40, 'show')).toEqual([]);
    expect(unnamedRanges(HASH40, 'hide')).toHaveLength(1);
    expect(unnamedRanges(KEYLIKE, 'show')).toHaveLength(1);
  });
});

describe('the configuration read reading', () => {
  const KEBAB = 'review-loop-manager-for-large-pull-requests';
  const STORE = '/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-claude-code-2.1.0/bin/claude';
  it('hides a dashed name and a store path under the default reading', () => {
    expect(hiddenValue('note', KEBAB)).toBe(true);
    expect(hiddenValue('note', STORE)).toBe(true);
  });
  it('leaves a bare hash, a dashed name of words and a store path readable', () => {
    for (const value of [HASH40, HASH64, KEBAB, STORE, `see commit ${HASH40} for details`])
      expect([value, hiddenValue('note', value, 'config')]).toEqual([value, false]);
  });
  it('still hides a UUID, an id that holds one and a key-like run', () => {
    for (const value of [
      UUID,
      'fy_daemon_0b6c1a529f0e4d7a8c3b5e2f',
      KEYLIKE,
      `/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-${KEYLIKE}`,
    ])
      expect([value, hiddenValue('note', value, 'config')]).toEqual([value, true]);
  });
  it('leaves out only the readable runs of a text', () => {
    expect(unnamedRanges(`use ${KEBAB} with ${KEYLIKE}`, 'config')).toHaveLength(1);
  });
});
