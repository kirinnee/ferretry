import { expect, test } from 'bun:test';
import { HarnessConfigSchema, KIRO_CONFIG } from '../../contract/index.ts';
import { hostDataHomeOf } from '../../daemon/lib/sign-in.ts';

const config = (value: object) => HarnessConfigSchema.parse(value);

test('an API-key ferret has no host data folder; a host one defaults to the XDG data home below the owner’s home', () => {
  expect(hostDataHomeOf(config({}), '/home/owner')).toBeUndefined();
  expect(hostDataHomeOf(config({ signIn: 'host' }), '/home/owner')).toBe('/home/owner/.local/share');
  expect(hostDataHomeOf(config({ signIn: 'host' }), '/home/owner/')).toBe('/home/owner/.local/share');
  expect(hostDataHomeOf(config({ signIn: 'host', hostDataHome: '/srv/xdg' }), '/home/owner')).toBe('/srv/xdg');
});

test('the sign-in switch defaults to the API key, and the host folder must be an absolute path', () => {
  expect(config({}).signIn).toBe('api-key');
  expect(() => config({ signIn: 'browser' })).toThrow();
  expect(() => config({ signIn: 'host', hostDataHome: 'relative' })).toThrow();
});

test('turning the machine sign-in on, or pointing it at another folder, loosens what agents may spend; turning it off does not', () => {
  const loosens = KIRO_CONFIG.loosens;
  const before = config({});
  expect(loosens(before, config({ signIn: 'host' }))).toEqual(['agents now spend this machine’s own Kiro sign-in']);
  expect(loosens(undefined, config({ signIn: 'host' }))).toEqual(['agents now spend this machine’s own Kiro sign-in']);
  expect(loosens(config({ signIn: 'host' }), config({ signIn: 'host' }))).toEqual([]);
  expect(loosens(config({ signIn: 'host' }), config({ signIn: 'host', hostDataHome: '/srv/xdg' }))).toEqual([
    'agents now spend the Kiro sign-in kept in a different folder',
  ]);
  expect(loosens(config({ signIn: 'host' }), config({}))).toEqual([]);
  expect(loosens(before, before)).toEqual([]);
});
