import { describe, expect, test } from 'bun:test';
import { parseRelayDirectory } from '../../../host/relay-directory.ts';

describe('FY_RELAY_DIRECTORY_ORIGIN as the host reads it', () => {
  test('unset and blank are no override: the hosted directory', () => {
    expect(parseRelayDirectory(undefined)).toEqual({ kind: 'hosted' });
    expect(parseRelayDirectory('   ')).toEqual({ kind: 'hosted' });
  });
  test('off asks no directory at all', () => {
    expect(parseRelayDirectory('off')).toEqual({ kind: 'off' });
    expect(parseRelayDirectory(' off ')).toEqual({ kind: 'off' });
  });
  test('anything else is the directory origin as written', () => {
    expect(parseRelayDirectory('http://127.0.0.1:9')).toEqual({ kind: 'origin', origin: 'http://127.0.0.1:9' });
  });
});
