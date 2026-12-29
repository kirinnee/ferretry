/**
 * Pulls reads the ONE ownership rule: every row of the shared decision table, in both list orders. Where a project names the
 * folder's repository the PR is read for the table's owner as the table's account (the one the push uses), and a folder with no
 * account by the table is never read as anyone's.
 */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { OWNERSHIP_TABLE, TABLE_HOME } from '@ferretry/plugin-projects/contract/testing';
import { prFlowLaunchParts } from '../../daemon/features/ferret/index.ts';
import { scopeOfFolder, type ScopeVerdict } from '../../daemon/features/ferret/scope.ts';

const slug = (text: string): string => text.replace(/[^A-Za-z0-9]+/gu, '-').replace(/^-|-$/gu, '') || 'root';

/**
 * Every repository row and repository from elsewhere given a GitHub remote, so a scope can name one. A project rooted at a
 * repository that no scan listed gets its `.` row, so its root repository is routable too (its pin and account are unchanged:
 * the row names none).
 */
const withRemotes = (project: ProjectInfo): ProjectInfo => {
  const repos = project.repos ?? [];
  const rooted = project.git !== undefined && !repos.some(repo => repo.path === '.');
  return {
    ...project,
    repos: (rooted ? [...repos, { path: '.' }] : repos).map(repo => ({
      ...repo,
      remote: `https://github.com/o/${slug(`${project.id}-${repo.path}`)}`,
    })),
    extraRepos: project.extraRepos?.map(extra => ({ ...extra, remote: `https://github.com/o/${slug(extra.path)}` })),
  };
};

/**
 * What every row whose scope Pulls can name must give: the repository, spelt out per row (the remote `withRemotes` gave the row or
 * attached repository that names the folder's repository), so a row cannot pass by being refused. A row missing here fails.
 */
const REPO_OF: Readonly<Record<string, string>> = {
  'a repository attached from elsewhere beats an unlinked home scan that lists its main checkout': 'home-alex-work-app',
  'a repository attached from elsewhere beats a non-home scan that holds its main checkout': 'srv-w-app',
  'a repository attached from elsewhere beats a project rooted at it (a record the registry would refuse today)':
    'srv-b',
  'the project rooted at the repository beats a scan that holds its main checkout and the folder': 'r',
  'ordinary: a plain checkout in its own project, under the home project': 'x',
  'a root repository’s own scan row pins its account (owner Q2)': 'd',
  'a project rooted at a linked work tree keeps its `.` row’s pin, though the row lists no common directories': 'wt',
  'a hand-made work tree of an attached repository inside a rooted project is the attached one, on the project’s first account':
    'elsewhere-tool',
  'the scan that holds the main checkout beats a deeper scan that holds the folder and lists only a work tree': 'w-app',
  'a non-Git container’s scan row owns a hand-made work tree under the home project, which only holds it by path':
    'box-demo',
  'the container outside home that holds the main checkout beats the home scan that lists the work tree': 'w-app',
  'a scan row’s pin beats the project’s first account (owner Q2)': 'w-app',
  'a non-home scan that lists only a work tree beats the home scan that holds the main checkout (home last)':
    'w-app-wt',
  'a home scan that holds the main checkout beats a deeper home scan that lists only a work tree':
    'root-home-alex-code-app',
  'ordinary: the home project’s own repositories are its own': 'home-notes',
  'a home scan that is the only one to list a work tree owns it': 'home-wt-app',
  'within a line the project that holds the folder wins over a deeper one that does not': 'r',
  'within a line the deepest project holding the folder wins': 'x',
  'within a line, when none holds the folder, the deepest project wins in either order': 'bb-wt',
};

/** The rows nobody names, which the path holder answers (or does not): the outcome of each, spelt out. */
const PATH_OUTCOME: Readonly<Record<string, ScopeVerdict>> = {
  'a repository nobody names, inside a linked project whose scan was capped, is an unlisted clone': {
    ok: false,
    why: 'no-account',
  },
  'a repository nobody names, in a project with a complete scan, is the path holder’s with no account': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-a' } },
  },
  'a project’s named worktree folder is its own, ahead of a project that holds it by path': {
    ok: false,
    why: 'no-repo',
  },
  // Line 8a changes what Git and gh are given, not what is read here.
  'the folder above its one repository takes the project’s account': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-app' } },
  },
  'the folder above repositories that all have one account takes it, a pin that says the same included': {
    ok: false,
    why: 'no-repo',
  },
  'the folder above repositories with two accounts gets neither': { ok: false, why: 'no-repo' },
  'only the repositories below THIS folder count: a sibling with another account does not': {
    ok: false,
    why: 'no-repo',
  },
  'one repository with an account and one with none is not one account': { ok: false, why: 'no-account' },
  'the repository of a project nested below gives no account here, and is closed for a push': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-inner-app' } },
  },
  'beside a nested project’s repository, its own one still counts, and alone': { ok: false, why: 'no-repo' },
  'a row cut at its cap is one repository all the same, whichever of its clones the folder holds': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-clones-a' } },
  },
  'a project with no linked account gives its folder nothing (owner Q7)': { ok: false, why: 'no-account' },
  'a repository nobody names yet, with a named one inside it, is not a folder above': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-new-lib' } },
  },
  'the home project gives no plain folder its account, and what it links below is closed': {
    ok: true,
    scope: { project: 'home', account: 'acc-h', repo: { provider: 'github', owner: 'o', name: 'home-code-app' } },
  },
  'a folder in no repository is the deepest holder’s, and takes its account': { ok: false, why: 'no-repo' },
  'beside repositories with two accounts it takes neither': { ok: false, why: 'no-repo' },
  'an EMPTY project folder takes the project’s first account': { ok: false, why: 'no-repo' },
  'so does one nobody has looked at, and a folder a running copy stands in': { ok: false, why: 'no-repo' },
  'an empty project folder with no account gives nothing (owner Q7)': { ok: false, why: 'no-account' },
  'a project whose repositories are attached from elsewhere gives its own folder their account': {
    ok: false,
    why: 'no-repo',
  },
  'an attached repository and a pinned one are two accounts': {
    ok: true,
    scope: { project: 'p', account: 'pin', repo: { provider: 'github', owner: 'o', name: 'p-app' } },
  },
  'so it is for a folder beside it': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-a' } },
  },
  'a repository Git could not read is still its row’s, not the ones below it': {
    ok: true,
    scope: { project: 'p', account: 'pin', repo: { provider: 'github', owner: 'o', name: 'p-app' } },
  },
  'a folder no project holds, above a linked repository, gets no account, and that one is closed': {
    ok: false,
    why: 'no-project',
  },
  'a project with no account, above a linked project’s repository, closes that one': { ok: false, why: 'no-account' },
  'a folder above repositories nobody linked is nobody’s (owner Q7)': { ok: false, why: 'no-project' },
  'the home folder itself is left alone, whatever stands below it': { ok: false, why: 'no-project' },
  'a plain folder BESIDE the one repository of a linked project takes its account': {
    ok: true,
    scope: { project: 'p', account: 'acc-p', repo: { provider: 'github', owner: 'o', name: 'p-app' } },
  },
  'ordinary: a scratch folder nobody holds or names is nobody’s': { ok: false, why: 'no-project' },
};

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
        if (row.via === 'path') {
          const outcome = PATH_OUTCOME[row.name];
          if (outcome === undefined) throw new Error(`row "${row.name}" has no path outcome`);
          expect(verdict).toEqual(outcome);
          continue;
        }
        if (row.account.kind !== 'linked') {
          expect(verdict).toEqual({ ok: false, why: 'no-account' });
          continue;
        }
        const name = REPO_OF[row.name];
        if (name === undefined) throw new Error(`row "${row.name}" names no repository`);
        expect(verdict).toEqual({
          ok: true,
          scope: {
            project: row.owner,
            account: row.account.account,
            repo: { provider: 'github', owner: 'o', name },
          },
        });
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
      mergeConsent: async () => 'never' as const,
    });
    expect(
      await prFlowLaunchParts({ projects: port(TABLE_HOME), accounts }).parts({ folder: row.folder } as never),
    ).toEqual([]);
    expect(
      await prFlowLaunchParts({ projects: port(undefined), accounts }).parts({ folder: row.folder } as never),
    ).toHaveLength(1);
  });
});
