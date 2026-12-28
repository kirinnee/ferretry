import { describe, expect, test } from 'bun:test';
import {
  type EnvironmentLoginTemplate,
  filledNames,
  type GivenByLogin,
  launchStanding,
  type LoginPlaceRule,
  type LoginPlaceSources,
} from '../../../contract/index.ts';

/** A tool of the test's own: `PLACE` is its address, `KEY` its key. */
const given: GivenByLogin[] = [];
const rule: LoginPlaceRule = {
  half: template => template.codex,
  place: login => {
    given.push(login);
    const names = filledNames(login.env);
    if (names.includes('PLACE') || login.hasProvider) return 'own-address';
    return names.includes('KEY') ? 'open' : 'signed-in';
  },
};
const login = (id: string, rest: object): EnvironmentLoginTemplate =>
  ({ kind: 'templates', id, harness: 'codex', ...rest }) as EnvironmentLoginTemplate;

const sources = (over: Partial<Record<'templates' | 'addresses', unknown>> = {}): LoginPlaceSources => ({
  logins: {
    environmentTemplates: async () => [
      login('key', { env: { KEY: 'word' } }),
      login('blank', { env: { KEY: 'word', PLACE: ' ' } }),
      login('gateway', { env: { KEY: 'word' }, codex: { env: { PLACE: 'https://one.example' } } }),
      login('provider', { env: {}, codexProvider: { id: 'one' } }),
      login('half', { env: {}, codex: { env: {}, codexProvider: { id: 'one' } } }),
      login('year', {}),
      { kind: 'withheld', id: 'withheld', harness: 'codex', variables: ['KEY'] } as EnvironmentLoginTemplate,
    ],
    signInAddresses: async () => ({ named: 'https://gateway.example' }),
    ...over,
  },
  runtimes: {
    catalog: async () => [
      { id: 'r-1', name: 'one', credential: { id: 'key' } },
      { id: 'r-2', name: 'two', credential: { id: 'named' } },
    ],
  },
});

describe('where a launch’s login sends its key by itself', () => {
  test.each([
    ['key', 'open'],
    ['blank', 'open'],
    ['gateway', 'own-address'],
    ['provider', 'own-address'],
    ['half', 'own-address'],
    ['year', 'signed-in'],
    ['withheld', 'own-address'],
    ['a-sign-in', 'signed-in'],
  ] as const)('login %s: %s', async (id, place) => {
    expect(await launchStanding(sources(), { login: id }, rule)).toEqual({ place });
  });

  test('a login that names its address goes there, whatever it is', async () => {
    const standing = { place: 'own-address', address: 'https://gateway.example' } as const;
    expect(await launchStanding(sources(), { login: 'named' }, rule)).toEqual(standing);
    expect(await launchStanding(sources(), { runtime: 'r-2' }, rule)).toEqual(standing);
  });

  test('a launch that names no login is on its runtime’s, by id or by name; nobody finds it: nothing counts beside it', async () => {
    expect(await launchStanding(sources(), { runtime: 'r-1' }, rule)).toEqual({ place: 'open' });
    expect(await launchStanding(sources(), { runtime: 'one' }, rule)).toEqual({ place: 'open' });
    expect(await launchStanding(sources(), { runtime: 'gone' }, rule)).toEqual({ place: 'own-address' });
    expect(await launchStanding(sources(), {}, rule)).toEqual({ place: 'signed-in' });
    expect(await launchStanding({ ...sources(), runtimes: undefined }, { runtime: 'r-1' }, rule)).toEqual({
      place: 'own-address',
    });
  });

  test('without Logins there is no login of variables; a read that fails leaves nothing of a profile beside it', async () => {
    expect(await launchStanding({ logins: undefined, runtimes: undefined }, { login: 'key' }, rule)).toEqual({
      place: 'signed-in',
    });
    const fails = async () => {
      throw new Error('not now');
    };
    const broken = { logins: { environmentTemplates: fails, signInAddresses: async () => ({}) }, runtimes: undefined };
    expect(await launchStanding(broken, { login: 'key' }, rule)).toEqual({ place: 'own-address' });
  });

  test('the half written for the tool stands over what the halves share', async () => {
    given.length = 0;
    await launchStanding(sources(), { login: 'gateway' }, rule);
    expect(given).toEqual([{ env: { KEY: 'word', PLACE: 'https://one.example' }, hasProvider: false }]);
  });
});
