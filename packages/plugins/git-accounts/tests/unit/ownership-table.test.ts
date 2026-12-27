/**
 * Git accounts reads the ONE ownership rule: every row of the shared decision table, in both list orders, through the account
 * lookup (`decideAccountForFolder`, which `gh`, the push check and merge consent read through `accountForFolder`) and through the
 * launch, so the account a ferret pushes as is the account the table names, and nothing else.
 */
import { describe, expect, test } from 'bun:test';
import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { OWNERSHIP_TABLE, TABLE_HOME } from '@ferretry/plugin-projects/contract/testing';
import type { GitAccount } from '../../contract/index.ts';
import { accountForFolder, decideAccountForFolder } from '../../daemon/lib/account-for-folder.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';

const ACCOUNTS = ['acc-p', 'acc-w', 'acc-b', 'acc-h', 'acc-a', 'acc-r', 'acc-x', 'acc-z', 'acc-root', 'acc-o', 'acc-i'];
const IDS = [...ACCOUNTS, 'first', 'pin', 'pin-1', 'pin-2'];
const gitAccount = (id: string): GitAccount =>
  ({
    id,
    provider: 'github',
    host: 'github.com',
    hostUserId: id,
    login: id,
    scopes: [],
    keys: {},
    createdAt: '2026-12-21T00:00:00.000Z',
  }) as GitAccount;

describe('the account a folder pushes as is the ownership table’s, on every row and in both list orders', () => {
  for (const row of OWNERSHIP_TABLE)
    test(`line ${row.line}: ${row.name}`, async () => {
      for (const projects of [row.projects, row.projects.toReversed()]) {
        const common = async () => row.commonDirectory;
        const decided = await decideAccountForFolder(row.folder, projects, () => true, common, TABLE_HOME);
        const plain = await accountForFolder(row.folder, projects, () => true, common, TABLE_HOME);
        switch (row.account.kind) {
          case 'linked':
            expect(decided).toMatchObject({ account: row.account.account, project: row.owner, available: true });
            expect(plain?.account).toBe(row.account.account as never);
            break;
          case 'none':
            expect(decided).toBeUndefined();
            break;
          case 'conflict':
            expect(decided !== undefined && 'conflict' in decided ? [...decided.conflict].toSorted() : decided).toEqual(
              [...(row.claimants ?? [row.owner ?? ''])].toSorted(),
            );
            expect(plain).toBeUndefined();
            break;
          case 'several':
            expect(decided !== undefined && 'several' in decided ? decided.several.id : decided).toBe(
              row.account.project as never,
            );
            expect(plain).toBeUndefined();
            break;
          case 'unlisted':
            expect(decided !== undefined && 'unlisted' in decided ? decided.unlisted.id : decided).toBe(
              row.account.project as never,
            );
            expect(plain).toBeUndefined();
            break;
        }

        const launch = accountLaunchParts({
          commonDirectory: common,
          home: async () => TABLE_HOME,
          projects: async () => projects,
          accounts: async () => IDS.map(gitAccount),
          kit: async () => ({
            socket: '/run/k.sock',
            publicKeyFile: '/run/k.pub',
            knownHosts: '/run/kh',
            auth: false,
            signing: false,
          }),
        }).parts({ folder: row.folder } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);
        if (row.account.kind === 'conflict') {
          await expect(launch).rejects.toBeInstanceOf(LaunchRefusal);
          continue;
        }
        const parts = await launch;
        const env = JSON.stringify(parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : [])));
        const said = parts.flatMap(part => (part.kind === 'instruction' ? [part.id] : []));
        if (row.account.kind === 'none') expect(parts).toEqual([]); // owner Q7: the owner's own Git setup, unchecked
        if (row.account.kind === 'unlisted') {
          expect(said).toEqual(['git-accounts-folder-unlisted']);
          expect(env).toContain('IdentityAgent=none');
        }
        if (row.account.kind === 'several') {
          expect(said).toEqual(['git-accounts-folder-several']);
          const [words = ''] = parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : []));
          for (const stopped of ['git push', 'git pull', 'git fetch', 'git clone'])
            expect(words).toContain(`\`${stopped}\``);
          expect(words).toContain('over GitHub do not work, a public repository included');
          expect(env).toContain('IdentityAgent=none');
        }
        if (row.account.kind === 'linked') {
          expect(said).toEqual([]);
          expect(env).toContain(row.account.account);
        }
      }
    });
});
