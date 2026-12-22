import { describe, expect, test } from 'bun:test';
import { helperReply, helperRequest } from '../../src/lib/entry/docker-credential.ts';
import { entrySlice } from '../../src/lib/entry/route.ts';

describe('docker credential helper requests', () => {
  test('a get asks the daemon for exactly the registry docker named', () => {
    expect(helperRequest('get', 'https://index.docker.io/v1/\n')).toEqual({ ask: 'get https://index.docker.io/v1/' });
  });
  test('a get without one registry address, or with several words, asks nothing', () => {
    for (const stdin of ['', '\n', 'a b', 'https://x/\nhttps://y/'])
      expect(helperRequest('get', stdin)).toMatchObject({ code: 1, out: '' });
  });
  test('list answers none, store and erase do nothing, and none of them reaches the daemon', () => {
    expect(helperRequest('list', '')).toEqual({ out: '{}\n', err: '', code: 0 });
    for (const verb of ['store', 'erase'])
      expect(helperRequest(verb, '{"Secret":"x"}')).toEqual({ out: '', err: '', code: 0 });
  });
  test('any other verb is a usage error', () => {
    for (const verb of [undefined, 'login', 'GET']) expect(helperRequest(verb, '')).toMatchObject({ code: 1, out: '' });
  });
});

describe('docker credential helper replies', () => {
  test('what the daemon wrote is printed unchanged', () => {
    expect(helperReply('{"ServerURL":"x","Username":"u","Secret":"s"}')).toEqual({
      out: '{"ServerURL":"x","Username":"u","Secret":"s"}',
      err: '',
      code: 0,
    });
  });
  test('nothing written is docker’s "not found"; an unreachable channel is an error', () => {
    expect(helperReply('')).toEqual({ out: '', err: 'credentials not found in native keychain\n', code: 1 });
    expect(helperReply(undefined)).toMatchObject({ out: '', code: 1 });
  });
});

describe('the helper entry is chosen by the name the program was started under, never by an argument', () => {
  const as = (name: string) => ({ as: name, client: 'fy' });
  test('docker-credential-fy, however it is spelled as a path', () => {
    expect(entrySlice(['get'], as('docker-credential-fy'))).toBe('docker-credential');
    expect(entrySlice([], as('/run/x/bin/docker-credential-fy'))).toBe('docker-credential');
  });
  test('the client itself, another name or no name stays on the ordinary routes', () => {
    expect(entrySlice(['docker-credential-fy'], as('fy'))).toBe('full');
    expect(entrySlice(['get'], as('docker-credential-other'))).toBe('full');
    expect(entrySlice(['--version'], as('fy'))).toBe('version');
    expect(entrySlice(['--version'])).toBe('version');
  });
});
