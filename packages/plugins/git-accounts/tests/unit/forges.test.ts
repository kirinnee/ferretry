import { describe, expect, test } from 'bun:test';
import { GIT_PROVIDERS, GitAccountsConfigSchema, type GitAccount } from '../../contract/index.ts';
import { forgeFor } from '../../daemon/forges/index.ts';

const account: GitAccount = {
  id: 'github-15990242',
  provider: 'github',
  host: 'github.com',
  hostUserId: '15990242',
  login: 'octo',
  scopes: [],
  keys: {},
  createdAt: '2026-12-14T00:00:00.000Z',
};

describe('the forge seam', () => {
  test('every provider in the list has a forge that names itself', () => {
    for (const provider of GIT_PROVIDERS) expect(forgeFor(provider).provider).toBe(provider);
  });

  test('GitHub: where it signs in, where its API and keys live, and how its commit address is spelled', () => {
    const github = forgeFor('github');
    expect([github.host, github.verificationHost, github.apiBase]).toEqual([
      'github.com',
      'github.com',
      'https://api.github.com',
    ]);
    expect(github.deviceCodeUrl).toBe('https://github.com/login/device/code');
    expect(github.accessTokenUrl).toBe('https://github.com/login/oauth/access_token');
    expect(github.userUrl).toBe('https://api.github.com/user');
    expect(github.keyPaths).toEqual({ auth: '/user/keys', signing: '/user/ssh_signing_keys', gpg: '/user/gpg_keys' });
    expect(github.noreplyEmail(account)).toBe('15990242+octo@users.noreply.github.com');
    expect(github.insteadOf).toEqual({ ssh: 'git@github.com:', https: 'https://github.com/' });
    expect(github.knownHosts()).toContain('github.com ssh-ed25519 ');
    expect(github.revokeUrl).toBe('https://github.com/settings/applications');
  });

  test('GitHub: the client id comes from the machine settings under providers.github', () => {
    const config = GitAccountsConfigSchema.parse({ providers: { github: { clientId: 'Ov23mine' } } });
    expect(forgeFor('github').clientId(config)).toBe('Ov23mine');
  });

  test('GitHub: "who am I" gives the user id as text, and anything else is not an answer', () => {
    const github = forgeFor('github');
    expect(
      github.parseUser({ id: 15990242, login: 'octo', name: 'Octo', avatar_url: 'https://x.example/a.png' }),
    ).toEqual({
      hostUserId: '15990242',
      login: 'octo',
      name: 'Octo',
      avatarUrl: 'https://x.example/a.png',
    });
    expect(github.parseUser({ id: 7, login: 'bare', name: null })).toEqual({ hostUserId: '7', login: 'bare' });
    for (const bad of [undefined, null, {}, { id: 'x', login: 'a' }, { id: -1, login: 'a' }, { id: 1, login: '' }])
      expect(github.parseUser(bad)).toBeUndefined();
  });

  test('GitHub: the API rules refuse what Git accounts never makes', () => {
    const github = forgeFor('github');
    expect(github.apiRules.GET.some(rule => rule.test('/user'))).toBe(true);
    expect(github.apiRules.DELETE.some(rule => rule.test('/user/keys/12'))).toBe(true);
    expect(github.apiRules.DELETE.some(rule => rule.test('/repos/a/b'))).toBe(false);
    expect(github.apiQuery.test('?per_page=100')).toBe(true);
  });
});
