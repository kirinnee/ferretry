import { describe, expect, it } from 'bun:test';
import { GitAccountsViewSchema } from '@ferretry/plugin-accounts/contract';
import type { GitAccount, GitProjectKey } from '../../contract/index.ts';
import { gitAccountsView } from '../../daemon/lib/accounts-view.ts';

const PUBLIC_KEY = `ssh-ed25519 ${'A'.repeat(68)} Ferretry`;
const FINGERPRINT = `SHA256:${'B'.repeat(43)}`;
const PROJECT = '2f4e8f1c-8d0a-4a41-9d3a-0f7b5f2a9c11';

const account = (over: Partial<GitAccount> = {}): GitAccount => ({
  id: 'github-1',
  provider: 'github',
  host: 'github.com',
  hostUserId: '1',
  login: 'octo',
  scopes: ['repo'],
  keys: {},
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const key = (over: Partial<GitProjectKey> = {}): GitProjectKey => ({
  projectId: PROJECT,
  projectName: 'ferretry',
  accountId: 'github-1',
  title: 'Ferretry box · ferretry',
  publicKey: PUBLIC_KEY,
  fingerprint: FINGERPRINT,
  authKeyId: '123',
  complete: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const read = async (accounts: GitAccount[], keys: GitProjectKey[]) =>
  GitAccountsViewSchema.parse(
    await gitAccountsView({ accounts: async () => accounts, projectKeys: async () => keys }).view(),
  );

describe('what Git accounts tells Accounts', () => {
  it('answers the token as held with its scopes, the project keys and their state', async () => {
    const view = await read(
      [account(), account({ id: 'github-2', login: 'other' })],
      [key(), key({ accountId: 'github-2', complete: false, projectName: 'x' })],
    );
    expect(view.available).toBe(true);
    expect(view.accounts[0]).toMatchObject({
      login: 'octo',
      token: { held: true, scopes: ['repo'] },
      projectKeys: [{ projectName: 'ferretry', fingerprint: FINGERPRINT, state: 'registered' }],
    });
    expect(view.accounts[1]?.projectKeys).toMatchObject([{ projectName: 'x', state: 'incomplete' }]);
  });

  it('names a GPG signing key by its fingerprint and an account that needs reconnecting', async () => {
    const view = await read(
      [
        account({
          needsReconnect: true,
          connectedBy: 'token',
          name: 'Octo Cat',
          keys: { signing: { title: 'sign', format: 'gpg', openpgpFingerprint: 'C'.repeat(40) } },
        }),
      ],
      [],
    );
    expect(view.accounts[0]).toMatchObject({
      needsReconnect: true,
      connectedBy: 'token',
      name: 'Octo Cat',
      signing: { kind: 'gpg', fingerprint: 'C'.repeat(40) },
      projectKeys: [],
    });
  });

  it('copies public fields only: nothing outside the view reaches the answer', async () => {
    const polluted = { ...account(), accessToken: `ghp_${'a'.repeat(36)}` } as GitAccount;
    const answer = JSON.stringify(
      await gitAccountsView({ accounts: async () => [polluted], projectKeys: async () => [key()] }).view(),
    );
    expect(answer).not.toContain('ghp_');
    expect(answer).not.toContain('accessToken');
  });

  it('answers the SSH signing kind when an old record says so', async () => {
    const view = await read(
      [account({ keys: { signing: { title: 's', publicKey: PUBLIC_KEY, fingerprint: FINGERPRINT } } })],
      [],
    );
    expect(view.accounts[0]?.signing).toEqual({ kind: 'ssh', fingerprint: FINGERPRINT });
  });
});
