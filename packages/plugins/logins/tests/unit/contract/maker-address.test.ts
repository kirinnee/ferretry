import { describe, expect, it } from 'bun:test';
import {
  hostOfAddress,
  keyMayGoTo,
  makerHostsOf,
  plainValuesOf,
  sameDomain,
  standsAtMaker,
} from '../../../contract/maker-address.ts';
import { loginAddressHosts } from '../../../contract/maker-hosts.ts';
import type { LoginEnvironmentVariable } from '../../../contract/index.ts';

const plain = (name: string, value: string): LoginEnvironmentVariable => ({ name, kind: 'plain', value });

describe('the host of an address', () => {
  it.each([
    ['https://API.Maker.example/v1', 'api.maker.example'],
    ['http://localhost:4000', 'localhost:4000'],
    ['https://api.maker.example./v1', 'api.maker.example'],
    ['https://api.maker.example.:8443/v1', 'api.maker.example:8443'],
    ['https://api.maker.example.evil.example/v1', 'api.maker.example.evil.example'],
    ['https://{RESOURCE}.maker.example/v1', 'acme.maker.example'],
    ['https://{NOBODY}.maker.example/v1', undefined],
    ['https://{TEXT}.maker.example/v1', undefined],
    ['https://${secret:HOST}/v1', undefined],
    ['https://name:word@api.maker.example/v1', undefined],
    ['ftp://api.maker.example', undefined],
    ['not an address', undefined],
  ])('should read %s as %s', (address, host) => {
    expect(hostOfAddress(address, { RESOURCE: 'acme', TEXT: 'gateway.example/' })).toBe(host as string);
  });
});

describe('the addresses a login holds', () => {
  it('should list every address row by row, one that is not shown as null, and leave out empty ones and other variables', () => {
    const rows: LoginEnvironmentVariable[] = [
      plain('ANTHROPIC_BASE_URL', 'https://one.example'),
      plain('ANTHROPIC_BASE_URL', 'https://two.example'),
      plain('OPENAI_API_BASE', 'https://three.example'),
      plain('OPENAI_BASE_URL', ' '),
      plain('HTTPS_PROXY', 'http://proxy.example'),
      plain('OTEL_EXPORTER_OTLP_ENDPOINT', 'https://otel.example'),
      { name: 'COPILOT_PROVIDER_BASE_URL', kind: 'hidden' },
      { name: 'OTHER_BASE_URL', kind: 'secret', secrets: ['A', 'B'], set: true },
    ];
    expect(loginAddressHosts(rows, 'https://{RESOURCE}.example/v1')).toEqual([
      'one.example',
      'two.example',
      'three.example',
      null,
      null,
      null,
    ]);
    expect(loginAddressHosts([plain('RESOURCE', 'acme')], 'https://{RESOURCE}.example/v1')).toEqual(['acme.example']);
    expect(loginAddressHosts([], undefined)).toEqual([]);
  });

  it('should fill nothing from a name two halves set differently, or that is not plain in one of them', () => {
    expect(
      plainValuesOf([
        plain('SAME', 'a'),
        plain('SAME', 'a'),
        plain('TWICE', 'a'),
        plain('TWICE', 'b'),
        plain('HALF', 'a'),
        { name: 'HALF', kind: 'hidden' },
      ]),
    ).toEqual({ SAME: 'a' });
  });

  it('should read a maker’s hosts from its clues and its written addresses', () => {
    expect(
      makerHostsOf(
        ['API.maker.example'],
        ['https://{R}.maker.example', undefined, '1', 'https://api.maker.example/x'],
        {
          R: 'acme',
        },
      ),
    ).toEqual(['api.maker.example', 'acme.maker.example']);
  });
});

describe('where a key may go', () => {
  const maker = { builtIn: true, makerHosts: ['api.maker.example', 'cn.maker.example'] };
  const file = { builtIn: false, makerHosts: [] };
  const at = (...hosts: string[]) => ({ addresses: hosts, ownHosts: new Set(hosts) });

  it('should allow the hosts of a built-in maker while every address is the maker’s, or none is written', () => {
    expect(keyMayGoTo('quota.maker.example', { ...maker, ...at('api.maker.example', 'cn.maker.example') })).toBe(true);
    expect(keyMayGoTo('quota.maker.example', { ...maker, ...at() })).toBe(true);
    expect(standsAtMaker({ ...maker, addresses: ['api.maker.example', null] })).toBe(false);
  });

  it('should allow the login’s own host only when every address is there', () => {
    expect(keyMayGoTo('gw.example', { ...maker, ...at('gw.example', 'gw.example') })).toBe(true);
    expect(keyMayGoTo('gw.example', { ...maker, ...at('gw.example', 'api.maker.example') })).toBe(false);
    expect(keyMayGoTo('api.maker.example', { ...maker, ...at('gw.example', 'api.maker.example') })).toBe(false);
    expect(
      keyMayGoTo('gw.example', { ...file, addresses: ['gw.example', null], ownHosts: new Set(['gw.example']) }),
    ).toBe(false);
  });

  it('should allow nothing for a preset of this machine whose login names no address', () => {
    expect(keyMayGoTo('api.maker.example', { ...file, ...at() })).toBe(false);
  });

  it('should take the caller’s word for two hosts that are one place', () => {
    expect(keyMayGoTo('www.a.test', { ...file, ...at('api.a.test') }, sameDomain)).toBe(true);
    expect(keyMayGoTo('www.a.test', { ...file, ...at('api.a.test') })).toBe(false);
    expect(keyMayGoTo('a.test', { ...file, ...at('b.test') }, sameDomain)).toBe(false);
  });
});
