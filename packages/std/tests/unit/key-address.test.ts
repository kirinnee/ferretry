import { describe, expect, test } from 'bun:test';
import { isKeyVariableName, keyAddressesIn, readKeyAddress, UNREADABLE_ADDRESS } from '../../src/key-address.ts';

describe('readKeyAddress', () => {
  test('reads the parsed scheme, ASCII host and path, never the text', () => {
    const place = readKeyAddress(
      ' HTTPS://api.old.example@evil.example/v1/abcdefghijklmnopqrstuvwxyz0123?api-version=1 ',
    );
    expect(place.host).toBe('evil.example');
    expect(place.shown).toBe('https://evil.example/v1/..., query names: api-version (values hidden)');
    expect(place.shown).not.toContain('@');
    expect(readKeyAddress('https://\u0430pi.old.example').host).toStartWith('xn--');
  });

  test('a bare host is read as https, and the same address in other words is the same place', () => {
    expect(readKeyAddress('gw.example.test:8443/v1').identity).toBe(
      readKeyAddress('HTTPS://GW.example.test:8443/v1').identity,
    );
  });

  test('a value that cannot be read is a place of its own that says so', () => {
    const place = readKeyAddress('not a url');
    expect(place).toEqual({ identity: 'unreadable:not a url', host: undefined, shown: UNREADABLE_ADDRESS });
  });

  test('a query value is said only when it is plainly a host and no raw secret', () => {
    const say = (value: string, isSecret?: (text: string) => boolean) =>
      readKeyAddress('https://gw.example.test', { v: value }, isSecret).shown;
    expect(say('h.example.test')).toContain('but one names the host h.example.test');
    expect(say('10.0.0.7:8080')).toContain('but one names the host 10.0.0.7');
    expect(say('h.example.test', () => true)).not.toContain('but one names');
    expect(say('H.Example.Test')).not.toContain('but one names');
    expect(say('h.example.t3st')).not.toContain('but one names');
    expect(say('https://h.example.t3st/x')).not.toContain('but one names');
    expect(say('plain')).toBe('https://gw.example.test/, query names: v (values hidden)');
  });
});

describe('keyAddressesIn', () => {
  test('reads the plain variables that are an address, by value or by name, and no secret reference', () => {
    const places = keyAddressesIn({
      A_URL: 'https://x.example.test/p',
      B: 'word',
      C: '',
      D: '${secret:ACME_KEY}',
      GATEWAY_HOST: 'not an address',
      E: 'localhost:8080',
    });
    expect(places.map(place => place.host)).toEqual(['x.example.test', undefined, 'localhost:8080']);
  });
});

describe('isKeyVariableName', () => {
  test('names made to hold a key', () => {
    expect(['ZHIPU_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'X_TOKEN', 'X_SECRET'].every(isKeyVariableName)).toBe(true);
    expect(['ANTHROPIC_BASE_URL', 'MODEL', 'TOKENS'].some(isKeyVariableName)).toBe(false);
  });
});
