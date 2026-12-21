import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { device, ferret, testHost } from '@ferretry/kernel/testing';
import { implementDaemon, definePlugin } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  AccountsGitView,
  GIT_VIEW_KEY,
  GitAccountsViewSchema,
  GitViewAccountSchema,
} from '../../../contract/git-view.ts';
import accounts from '../../../daemon/index.ts';
import { NamedSealedDocuments } from '../../integration/daemon/support.ts';

const FINGERPRINT = `SHA256:${'A'.repeat(43)}`;
const PUBLIC_KEY = `ssh-ed25519 ${'A'.repeat(68)} Ferretry`;

const account = {
  id: 'github-1',
  provider: 'github',
  host: 'github.com',
  login: 'octo',
  connectedAt: '2026-12-01T00:00:00.000Z',
  token: { held: true, scopes: ['repo', 'read:org'] },
  signing: { kind: 'gpg', fingerprint: 'A'.repeat(40) },
  projectKeys: [
    {
      projectId: '2f4e8f1c-8d0a-4a41-9d3a-0f7b5f2a9c11',
      projectName: 'ferretry',
      publicKey: PUBLIC_KEY,
      fingerprint: FINGERPRINT,
      state: 'registered',
    },
  ],
};

describe('the Git accounts view schema carries public facts only', () => {
  it('reads a full account', () => {
    expect(GitViewAccountSchema.parse(account).token).toEqual({ held: true, scopes: ['repo', 'read:org'] });
  });

  it('refuses any field it does not name, so no token or key field can ride along', () => {
    for (const extra of ['accessToken', 'token_value', 'privateKey', 'secret'])
      expect(GitViewAccountSchema.safeParse({ ...account, [extra]: 'x' }).success).toBe(false);
    expect(GitViewAccountSchema.safeParse({ ...account, token: { ...account.token, value: 'x' } }).success).toBe(false);
    const key = account.projectKeys[0]!;
    expect(GitViewAccountSchema.safeParse({ ...account, projectKeys: [{ ...key, privateKey: 'x' }] }).success).toBe(
      false,
    );
  });

  it('refuses a token or a private key placed in a text field', () => {
    const pat = `ghp_${'a'.repeat(36)}`;
    for (const bad of [
      { ...account, login: pat },
      { ...account, name: `github_pat_${'b'.repeat(40)}` },
      { ...account, token: { held: true, scopes: [pat] } },
      { ...account, projectKeys: [{ ...account.projectKeys[0]!, projectName: '-----BEGIN OPENSSH PRIVATE KEY-----' }] },
      { ...account, projectKeys: [{ ...account.projectKeys[0]!, publicKey: '-----BEGIN OPENSSH PRIVATE KEY-----' }] },
    ])
      expect(GitViewAccountSchema.safeParse(bad).success).toBe(false);
  });

  it('refuses a private key where a fingerprint belongs', () => {
    expect(
      GitViewAccountSchema.safeParse({ ...account, signing: { kind: 'gpg', fingerprint: 'not-a-fingerprint' } })
        .success,
    ).toBe(false);
  });

  it('is offered only to Git accounts', () => {
    expect(AccountsGitView.name).toBe('accounts.git-view');
    expect(AccountsGitView.takers).toEqual(['git-accounts']);
    expect(GIT_VIEW_KEY).toBe('git');
  });
});

/** A stand-in for Git accounts that answers the hook with whatever the test hands it. */
const taker = (answer: () => unknown) =>
  implementDaemon(
    definePlugin({
      id: 'git-accounts',
      title: 'Git accounts stand-in',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: AccountsGitView, key: GIT_VIEW_KEY }] },
    }),
    { build: () => ({ hooks: { 'accounts.git-view:git': { view: async () => answer() } } }) } as never,
  );

async function host(plugins: readonly unknown[]) {
  return await testHost({
    plugins: plugins as never,
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new NamedSealedDocuments(),
    },
  });
}

describe('GET /v1/accounts/git-accounts', () => {
  it('shows Git accounts to a device with secrets.use and no configure grant', async () => {
    const h = await host([accounts, taker(() => ({ available: true, accounts: [account] }))]);
    try {
      const read = await h.request('GET', '/v1/accounts/git-accounts', {
        as: device('read-only-phone', ['secrets.use']),
      });
      expect(read.status).toBe(200);
      expect(GitAccountsViewSchema.parse(read.json()).accounts[0]?.login).toBe('octo');
      expect((await h.request('GET', '/v1/accounts/git-accounts', { as: device('no-secrets', []) })).status).toBe(403);
    } finally {
      await h.stop();
    }
  });
  it('answers what Git accounts gave, parsed by the strict schema', async () => {
    const h = await host([accounts, taker(() => ({ available: true, accounts: [account] }))]);
    try {
      const read = await h.request('GET', '/v1/accounts/git-accounts');
      expect(read.status).toBe(200);
      expect(GitAccountsViewSchema.parse(read.json()).accounts[0]?.login).toBe('octo');
      expect(JSON.stringify(read.json())).not.toMatch(/ghp_|PRIVATE KEY/u);
    } finally {
      await h.stop();
    }
  });

  it('says "not available", never "no accounts", when Git accounts is off', async () => {
    const h = await host([accounts]);
    try {
      expect((await h.request('GET', '/v1/accounts/git-accounts')).json()).toEqual({ available: false, accounts: [] });
    } finally {
      await h.stop();
    }
  });

  it('refuses a provider that answers a token-shaped field instead of passing it on', async () => {
    const leaked = { available: true, accounts: [{ ...account, accessToken: `ghp_${'a'.repeat(36)}` }] };
    const h = await host([accounts, taker(() => leaked)]);
    try {
      const read = await h.request('GET', '/v1/accounts/git-accounts');
      expect(read.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(read)).not.toContain('ghp_');
    } finally {
      await h.stop();
    }
  });

  it('is the owner’s view: a ferret is refused', async () => {
    const h = await host([accounts, taker(() => ({ available: true, accounts: [account] }))]);
    try {
      expect((await h.request('GET', '/v1/accounts/git-accounts', { as: ferret('F1') })).status).toBe(403);
    } finally {
      await h.stop();
    }
  });
});

describe('the hook’s reach', () => {
  it('is named only by Accounts’ contract, manifest, route and boot and by Git accounts’ manifest, boot and view', async () => {
    const root = join(import.meta.dir, '../../../../../..');
    const found: string[] = [];
    for await (const path of new Bun.Glob('packages/**/*.{ts,tsx}').scan({ cwd: root })) {
      if (/(^|\/)(node_modules|tests|generated|dist)\//u.test(path)) continue;
      if ((await readFile(join(root, path), 'utf8')).includes('AccountsGitView')) found.push(path);
    }
    expect(found.sort()).toEqual([
      'packages/plugins/accounts/contract/git-view.ts',
      'packages/plugins/accounts/daemon/accounts.ts',
      'packages/plugins/accounts/manifest.ts',
      'packages/plugins/git-accounts/manifest.ts',
    ]);
    expect(z.literal(GIT_VIEW_KEY).safeParse('git').success).toBe(true);
  });
});
