/**
 * Pulls reads the ONE ownership rule: every row of the shared decision table, in both list orders. Where a project names the
 * folder's repository the PR is read for the table's owner as the table's account (the one the push uses), and a folder with no
 * account by the table is never read as anyone's.
 */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { OWNERSHIP_TABLE, TABLE_HOME } from '@ferretry/plugin-projects/contract/testing';
import { prFlowLaunchParts } from '../../daemon/features/ferret/index.ts';
import { scopeOfFolder } from '../../daemon/features/ferret/scope.ts';

const slug = (text: string): string => text.replace(/[^A-Za-z0-9]+/gu, '-').replace(/^-|-$/gu, '') || 'root';

/** Every repository row and repository from elsewhere given a GitHub remote, so a scope can name one. */
const withRemotes = (project: ProjectInfo): ProjectInfo => ({
  ...project,
  repos: project.repos?.map(repo => ({
    ...repo,
    remote: `https://github.com/o/${slug(`${project.id}-${repo.path}`)}`,
  })),
  extraRepos: project.extraRepos?.map(extra => ({ ...extra, remote: `https://github.com/o/${slug(extra.path)}` })),
});

describe('the PR a ferret reads is the ownership table’s project and account, on every row and in both list orders', () => {
  for (const row of OWNERSHIP_TABLE)
    test(`line ${row.line}: ${row.name}`, () => {
      const projects = row.projects.map(withRemotes);
      for (const list of [projects, projects.toReversed()]) {
        const verdict = scopeOfFolder(row.folder, list, () => true, row.commonDirectory, TABLE_HOME);
        if (row.owner === undefined) {
          expect(verdict).toEqual({ ok: false, why: row.claimants === undefined ? 'no-project' : 'no-account' });
          continue;
        }
        if (row.account.kind === 'unlisted' || (row.via !== 'path' && row.account.kind !== 'linked')) {
          expect(verdict).toEqual({ ok: false, why: 'no-account' });
          continue;
        }
        if (row.via === 'path') {
          // Nothing names the repository: Pulls reads the path holder's row, and only ever for the table's owner.
          if (verdict.ok) expect(verdict.scope.project).toBe(row.owner);
          continue;
        }
        const account = row.account.kind === 'linked' ? row.account.account : '';
        // A root repository never scanned has no row: its repository is then the project's only one, or none.
        if (!verdict.ok) expect(verdict.why).toBe('no-repo');
        else expect(verdict.scope).toMatchObject({ project: row.owner, account });
      }
    });
});

describe('Pulls judges the home project by the home folder Projects read', () => {
  // Table line 4 with the listing project unlinked: by the home folder it owns the work tree, so there is no account; without the
  // home folder the home project's main checkout would win and lend its account.
  const row = OWNERSHIP_TABLE.find(each => each.line === '4');
  const accounts = { list: async () => [{ id: 'acc-h' }, { id: 'acc-w' }] as never };
  test('the launch hook takes the home folder from ownershipOfFolder', async () => {
    if (row === undefined) throw new Error('the table has a line 4');
    const projects = row.projects.map(each => (each.id === 'w' ? { ...each, accounts: [] } : withRemotes(each)));
    const port = (home: string | undefined) => ({
      list: async () => projects,
      ownershipOfFolder: async () => ({ project: undefined, commonDirectory: row.commonDirectory, home }),
    });
    expect(
      await prFlowLaunchParts({ projects: port(TABLE_HOME), accounts }).parts({ folder: row.folder } as never),
    ).toEqual([]);
    expect(
      await prFlowLaunchParts({ projects: port(undefined), accounts }).parts({ folder: row.folder } as never),
    ).toHaveLength(1);
  });
});
