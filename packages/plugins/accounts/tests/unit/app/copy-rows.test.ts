/**
 * The rows Accounts gives the Vault's "Copy to another machine" panel (`vault.copy-accounts`): names and facts, never a value; an SSH
 * key account and a Git account are listed with their reason and never copyable.
 */
import { describe, expect, it } from 'bun:test';
import { CopyAccountRowsSchema, VAULT_COPY_ACCOUNTS_HOOK } from '@ferretry/core-vault/contract';
import { COPY_ACCOUNTS_HOOK, copyAccountRows } from '../../../app/lib/copy-rows.ts';

const account = (id: string, label: string, patch: Record<string, unknown> = {}) => ({
  id,
  label,
  fields: { password: true },
  kind: 'login',
  factors: [],
  signIns: [],
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-01T10:00:00.000Z',
  ...patch,
});
const list = (...accounts: unknown[]) => ({ v: 1, health: 'ready', accounts, signIns: [] }) as never;
const gits = (available: boolean) =>
  ({
    available,
    accounts: [{ id: 'github-octo', login: 'octo', provider: 'github' }],
  }) as never;

describe('the account rows', () => {
  it('is given under the name the Vault offers', () => {
    expect(COPY_ACCOUNTS_HOOK).toBe(VAULT_COPY_ACCOUNTS_HOOK);
  });

  it('lists each account by handle and title, and says whether Ferretry makes its 2FA codes', () => {
    const rows = copyAccountRows(
      list(
        account('GOOGLE', 'Google', { username: 'kirin' }),
        account('GITHUB', 'GitHub', {
          factors: [
            { kind: 'totp', automatic: true },
            { kind: 'sms', automatic: false },
          ],
        }),
        account('NOSEED', 'Plain', { factors: [{ kind: 'sms', automatic: false }] }),
      ),
      undefined,
    );
    expect(rows).toEqual([
      { id: 'GITHUB', title: 'GitHub', seed: true },
      { id: 'GOOGLE', title: 'Google · kirin', seed: false },
      { id: 'NOSEED', title: 'Plain', seed: false },
    ]);
  });

  it('lists an SSH key account as one a private key never leaves, by kind or by holding a key', () => {
    const rows = copyAccountRows(
      list(account('DEPLOY', 'Deploy', { kind: 'ssh-key' }), account('BOX', 'Box', { ssh: { publicKey: 'x' } })),
      undefined,
    );
    expect(rows.map(row => [row.id, row.blocked])).toEqual([
      ['BOX', 'ssh-key'],
      ['DEPLOY', 'ssh-key'],
    ]);
  });

  it('lists a Git account after the accounts, blocked, and none when Git accounts is off', () => {
    const on = copyAccountRows(list(account('GITHUB', 'GitHub')), gits(true));
    expect(on.map(row => [row.id, row.title, row.blocked])).toEqual([
      ['GITHUB', 'GitHub', undefined],
      ['github-octo', 'GitHub · octo', 'git-account'],
    ]);
    expect(copyAccountRows(list(account('GITHUB', 'GitHub')), gits(false))).toHaveLength(1);
  });

  it('answers rows the Vault’s own narrowing accepts, and no row holds a value', () => {
    const rows = copyAccountRows(
      list(
        account('GITHUB', 'GitHub', { password: 'hunter2-hunter2' }),
        account('DEPLOY', 'Deploy', { kind: 'ssh-key' }),
      ),
      gits(true),
    );
    expect(CopyAccountRowsSchema.safeParse(rows).success).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('hunter2');
  });
});
