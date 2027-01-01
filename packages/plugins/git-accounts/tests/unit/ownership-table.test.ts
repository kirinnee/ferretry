/**
 * Git accounts reads the ONE ownership rule: every row of the shared decision table, in both list orders, through the account
 * lookup (`decideAccountForFolder`, which `gh`, the push check and merge consent read through `accountForFolder`) and through the
 * launch, so the account a ferret pushes as is the account the table names, and nothing else.
 */
import { describe, expect, test } from 'bun:test';
import { type LaunchPart, LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { OWNERSHIP_TABLE, TABLE_HOME } from '@ferretry/plugin-projects/contract/testing';
import type { GitAccount } from '../../contract/index.ts';
import { decideAccountForFolder } from '../../daemon/lib/account-for-folder.ts';
import { accountForFolder } from '../support/account-for-folder.ts';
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

const wordsOf = (parts: readonly LaunchPart[]): string =>
  parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])).join(' ');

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
          case 'linked-below':
            expect(decided !== undefined && 'linkedBelow' in decided ? decided.linkedBelow.length : 0).toBeGreaterThan(
              0,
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

        const deps = {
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
        };
        const start = async (closedPushes: () => Promise<string | undefined>) =>
          await accountLaunchParts({ ...deps, closedPushes }).parts({
            folder: row.folder,
            harness: 'claude-code',
          } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);
        const launch = start(async () => "/run/it's/closed");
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
        if (row.account.kind === 'several' || row.account.kind === 'linked-below') {
          const id = `git-accounts-folder-${row.account.kind}`;
          expect(said).toEqual([id]);
          // Git stays the person's own, but for a push to a linked repository.
          expect(parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))).toEqual([
            {
              GIT_CONFIG_PARAMETERS: String.raw`'protocol.ssh.allow=never' 'protocol.https.allow=never' 'protocol.http.allow=never' 'include.path=/run/it'\''s/closed'`,
              GIT_CONFIG_COUNT: '4',
              GIT_CONFIG_KEY_0: 'protocol.ssh.allow',
              GIT_CONFIG_VALUE_0: 'never',
              GIT_CONFIG_KEY_1: 'protocol.https.allow',
              GIT_CONFIG_VALUE_1: 'never',
              GIT_CONFIG_KEY_2: 'protocol.http.allow',
              GIT_CONFIG_VALUE_2: 'never',
              GIT_CONFIG_KEY_3: 'include.path',
              GIT_CONFIG_VALUE_3: "/run/it's/closed",
            },
          ]);
          expect(wordsOf(parts)).toContain('any other repository linked to a Ferretry project, is closed here');
          // Too many to close one by one, or not written: no identity, and the truth about what that stops.
          {
            const instead = await start(async () => undefined);
            expect(instead.flatMap(part => (part.kind === 'instruction' ? [part.id] : []))).toEqual([id]);
            expect(JSON.stringify(instead)).toContain('IdentityAgent=none');
            for (const stopped of ['git push', 'git pull', 'git fetch', 'git clone'])
              expect(wordsOf(instead)).toContain(`\`${stopped}\``);
            expect(wordsOf(instead)).toContain('over GitHub do not work, a public repository included');
          }
        }
        if (row.account.kind === 'linked') {
          expect(said).toEqual([]);
          expect(env).toContain(row.account.account);
        }
      }
    });
});
