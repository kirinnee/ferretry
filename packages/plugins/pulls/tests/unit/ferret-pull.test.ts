import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { MergeConsentSetting, ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  FERRET_PULL_ROUTE,
  FERRET_PULL_WORDS,
  FerretPullSchema,
  MERGE_CARD_INSTRUCTION,
  MERGE_DECIDE_INSTRUCTION,
  PR_FLOW_INSTRUCTION,
  PR_FLOW_PART_ID,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { ferretPullRoutes, prFlowLaunchParts } from '../../daemon/features/ferret/index.ts';
import { tallyChecks } from '../../daemon/features/ferret/read.ts';
import { scopeOfFolder, standsIn } from '../../daemon/features/ferret/scope.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOW_SEC = 1_789_990_000;
const SHA = '7'.repeat(40);

const info = (patch: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: PROJECT,
    name: 'demo',
    path: '/work/demo',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo.git', provider: 'github' }],
    ...patch,
  }) as ProjectInfo;

const exists = (id: string) => id === FAKE_ACCOUNT;

/** Projects as the launch hook and the route read them: the list, and a folder's own Git common directory (none unless named). */
const projectsOf = (list: readonly ProjectInfo[], common?: string) => ({
  list: async () => list,
  ownershipOfFolder: async () => ({ project: undefined, commonDirectory: common }),
  mergeConsent: async (): Promise<MergeConsentSetting> => 'never',
});

describe('scopeOfFolder: which project, repository and account a folder is', () => {
  test('a folder inside a project and its repository takes the repository and the account', () => {
    const verdict = scopeOfFolder('/work/demo/src', [info()], exists);
    expect(verdict).toEqual({
      ok: true,
      scope: { project: PROJECT, account: FAKE_ACCOUNT, repo: { provider: 'github', owner: 'octo', name: 'demo' } },
    });
  });

  test('a folder in no project is refused, even next to one', () => {
    expect(scopeOfFolder('/work/other', [info()], exists)).toEqual({ ok: false, why: 'no-project' });
    expect(scopeOfFolder('/work/demo-two', [info()], exists)).toEqual({ ok: false, why: 'no-project' });
  });

  test('a project with no account, or one whose account is gone, is `no-account`', () => {
    expect(scopeOfFolder('/work/demo', [info({ accounts: [] })], exists)).toEqual({ ok: false, why: 'no-account' });
    expect(scopeOfFolder('/work/demo', [info({ accounts: ['gha_gone'] })], exists)).toEqual({
      ok: false,
      why: 'no-account',
    });
  });

  test('two repositories and a folder in neither is `no-repo`; the deepest repository wins', () => {
    const two = info({
      repos: [
        { path: 'a', remote: 'https://github.com/octo/a', provider: 'github' },
        { path: 'b', remote: 'https://github.com/octo/b', provider: 'github' },
      ],
    });
    expect(scopeOfFolder('/work/demo', [two], exists)).toEqual({ ok: false, why: 'no-repo' });
    const verdict = scopeOfFolder('/work/demo/b/src', [two], exists);
    expect(verdict.ok && verdict.scope.repo.name).toBe('b');
  });

  test('a managed worktree outside the project folder joins its project by the repository common directory', () => {
    const project = info({ git: { commonDirectory: '/work/demo/.git' } });
    const tree = { path: '/wt/demo-x', commonDirectory: '/work/demo/.git' };
    expect(scopeOfFolder('/wt/demo-x/pkg', [project], exists, tree.commonDirectory).ok).toBe(true);
    expect(scopeOfFolder('/wt/demo-x', [project], exists)).toEqual({ ok: false, why: 'no-project' });
  });

  describe('a folder belongs to its project the same way as on every other surface', () => {
    const extra = {
      path: '/srv/tool',
      commonDirectory: '/real/tool/.git',
      addedAt: '2026-12-19T00:00:00.000Z',
      remote: 'https://github.com/octo/tool',
      provider: 'github',
    };
    const rich = info({
      accounts: [FAKE_ACCOUNT],
      repos: [
        {
          path: 'argon',
          remote: 'https://github.com/octo/argon',
          provider: 'github',
          checkouts: 2,
          checkoutPaths: ['argon', 'argon-2'],
        },
        {
          path: 'zinc',
          remote: 'https://github.com/octo/zinc',
          provider: 'github',
          commonDirectories: ['/main/zinc/.git'],
        },
      ],
      extraRepos: [extra],
    } as Partial<ProjectInfo>);
    const scope = (folder: string, common?: string) => scopeOfFolder(folder, [rich], exists, common);

    test('a ferret in a repository from elsewhere has the project, its first account and that repository', () => {
      const verdict = scope('/srv/tool/src');
      expect(verdict).toEqual({
        ok: true,
        scope: { project: PROJECT, account: FAKE_ACCOUNT, repo: { provider: 'github', owner: 'octo', name: 'tool' } },
      });
    });

    test('a managed work tree of a repository from elsewhere, outside every project folder, has it too', () => {
      const tree = { path: '/wt/tool-x', commonDirectory: '/real/tool/.git' };
      const verdict = scope('/wt/tool-x/pkg', tree.commonDirectory);
      expect(verdict.ok && verdict.scope.repo.name).toBe('tool');
    });

    test('a managed work tree of a clone, or of a nested repository whose main sits elsewhere, finds its own repository', () => {
      const second = scope('/wt/a2', '/work/demo/argon-2/.git');
      expect(second.ok && second.scope.repo.name).toBe('argon');
      const nested = scope('/wt/z', '/main/zinc/.git');
      expect(nested.ok && nested.scope.repo.name).toBe('zinc');
    });

    test('a repository from elsewhere with no readable remote is no-repo, and a work tree of an unknown repository is no-project', () => {
      const bare = info({ extraRepos: [{ ...extra, remote: undefined }] } as never);
      expect(scopeOfFolder('/srv/tool', [bare], exists)).toEqual({ ok: false, why: 'no-repo' });
      expect(scope('/wt/else', '/else/.git')).toEqual({
        ok: false,
        why: 'no-project',
      });
    });
  });
});

describe('a repository attached from elsewhere keeps its own identity inside a project whose root is a Git repository', () => {
  // The project root is a repository (the scanner lists only `.` for it) with an account pinned on that row, and `tool` is attached
  // from elsewhere. A work tree of `tool` made by hand inside the project root is `tool`'s, not the root repository's.
  const root = info({
    git: { commonDirectory: '/work/demo/.git' },
    repos: [{ path: '.', remote: 'https://github.com/octo/demo.git', provider: 'github', account: 'gha_pinned' }],
    extraRepos: [
      {
        path: '/elsewhere/tool',
        commonDirectory: '/elsewhere/tool/.git',
        addedAt: '2026-12-19T00:00:00.000Z',
        remote: 'https://github.com/octo/tool',
        provider: 'github',
      },
    ],
  } as Partial<ProjectInfo>);
  const tree = '/work/demo/wt/tool-x';

  test('the extra repository answers by its Git identity ahead of the root scan row that holds the folder by path', () => {
    const verdict = scopeOfFolder(
      tree,
      [root],
      id => id === FAKE_ACCOUNT || id === 'gha_pinned',
      '/elsewhere/tool/.git',
    );
    // The project's first account, never the root repository's pin.
    expect(verdict).toEqual({
      ok: true,
      scope: { project: PROJECT, account: FAKE_ACCOUNT, repo: { provider: 'github', owner: 'octo', name: 'tool' } },
    });
  });

  test('the root repository still answers for its own folders, and for its own work tree', () => {
    const own = scopeOfFolder('/work/demo/src', [root], id => id === 'gha_pinned', '/work/demo/.git');
    expect(own.ok && own.scope).toMatchObject({ account: 'gha_pinned', repo: { name: 'demo' } });
    const blind = scopeOfFolder(tree, [root], id => id === 'gha_pinned');
    expect(blind.ok && blind.scope).toMatchObject({ repo: { name: 'demo' } });
  });
});

describe('a work tree made by hand under a broad home project is its repository, not the home project', () => {
  const HOME = '77777777-7777-4777-8777-777777777777';
  const home = info({
    id: HOME as never,
    name: 'home',
    path: '/home/k',
    repos: [{ path: 'notes', remote: 'https://github.com/octo/notes.git', provider: 'github' }],
  } as Partial<ProjectInfo>);
  const demo = info({ git: { commonDirectory: '/work/demo/.git' } });
  const tree = '/home/k/wt/demo-x';

  test('the pure scope: the folder own repository answers before the project that contains it', () => {
    const verdict = scopeOfFolder(tree, [home, demo], exists, '/work/demo/.git');
    expect(verdict.ok && verdict.scope).toMatchObject({ project: PROJECT, repo: { name: 'demo' } });
    // Without the folder's Git identity the broad project that contains it is all there is to go on.
    const blind = scopeOfFolder(tree, [home, demo], exists);
    expect(blind.ok && blind.scope).toMatchObject({ project: HOME, repo: { name: 'notes' } });
  });

  test('the pure scope: a repository found by a scan beats the project that contains the folder, and its row is the one chosen', () => {
    const container = info({
      path: '/work/box',
      repos: [
        {
          path: 'other',
          remote: 'https://github.com/octo/other.git',
          provider: 'github',
          commonDirectories: ['/work/box/other/.git'],
        },
        {
          path: 'demo',
          remote: 'https://github.com/octo/demo.git',
          provider: 'github',
          commonDirectories: ['/work/box/demo/.git'],
        },
      ],
    } as Partial<ProjectInfo>);
    // The folder stands under the row of `other` by path, but its Git identity is demo's.
    const verdict = scopeOfFolder('/work/box/other/wt', [container], exists, '/work/box/demo/.git');
    expect(verdict.ok && verdict.scope.repo.name).toBe('demo');
  });

  test('the route reads the folder own Git identity: the PR lookup uses the repository project and account, not the home project one', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    seed(github, []);
    // Both projects answer for a remote; only demo's common directory is the folder's. Home would have queried octo/notes.
    const host = await boot(github, [home, demo], tree, true, undefined, '/work/demo/.git');
    const answer = await host.request('GET', path('f1'), { query: { branch: 'feat/x' }, as: owner() });
    expect(FerretPullSchema.parse(answer.json())).toMatchObject({ outcome: 'pull', project: PROJECT, number: 9 });
  });

  test('the launch hook reads it too: a tree of a repository with no account of its own is not given the home project loop', async () => {
    const accounts = { list: async () => [{ id: FAKE_ACCOUNT }] as never };
    const bare = info({ accounts: [] });
    const part = prFlowLaunchParts({ projects: projectsOf([home, bare], '/work/demo/.git'), accounts });
    // Home is linked, but the folder is the unlinked repository's: it is not told to push and open a PR as home's account.
    expect(await part.parts({ folder: tree } as never)).toEqual([]);
    const blind = prFlowLaunchParts({ projects: projectsOf([home, bare]), accounts });
    expect(await blind.parts({ folder: tree } as never)).toHaveLength(1);
  });
});

describe('tallyChecks', () => {
  test('counts each state and names the red jobs by their id', () => {
    const { checks, failedJobs } = tallyChecks([
      { id: 1, name: 'build', status: 'completed', conclusion: 'success' },
      { id: 2, name: 'lint', status: 'completed', conclusion: 'failure' },
      { id: 3, name: 'test', status: 'in_progress', conclusion: null },
      { id: 4, name: 'deploy', status: 'queued', conclusion: null },
      { id: 5, name: 'docs', status: 'completed', conclusion: 'skipped' },
      { nonsense: true },
    ]);
    expect(checks).toEqual({ total: 5, passed: 2, failed: 1, running: 1, queued: 1 });
    expect(failedJobs).toEqual([{ id: '2', name: 'lint' }]);
  });
});

describe('the push → PR → CI launch part', () => {
  const spec = (folder: string) => ({ folder }) as never;
  const accounts = { list: async () => [{ id: FAKE_ACCOUNT }] as never };

  test('a ferret in a project with a linked account is given the one instruction', async () => {
    const part = prFlowLaunchParts({ projects: projectsOf([info()]), accounts });
    expect(await part.parts(spec('/work/demo/src'))).toEqual([
      { kind: 'instruction', id: PR_FLOW_PART_ID, text: PR_FLOW_INSTRUCTION },
    ]);
  });

  test('the merge card is taught in one line, and only where the project lets a ferret ask', async () => {
    const said = async (mergeConsent: () => Promise<MergeConsentSetting>) =>
      (
        await prFlowLaunchParts({ projects: { ...projectsOf([info()]), mergeConsent }, accounts }).parts(
          spec('/work/demo'),
        )
      )
        .map(part => ('text' in part ? part.text : ''))
        .join('');
    // Nothing written: the lead decides, and no card line sends it to the person. "Ask me first": the card line. Never: no merge line at all.
    expect(await said(async () => 'always')).toBe(`${PR_FLOW_INSTRUCTION}\n${MERGE_DECIDE_INSTRUCTION}`);
    expect(await said(async () => 'ask')).toBe(`${PR_FLOW_INSTRUCTION}\n${MERGE_CARD_INSTRUCTION}`);
    expect(MERGE_CARD_INSTRUCTION).not.toContain('\n');
    expect(MERGE_DECIDE_INSTRUCTION).not.toContain('\n');
    expect(MERGE_DECIDE_INSTRUCTION).toContain('a helper hands it to its lead');
    expect(MERGE_DECIDE_INSTRUCTION).not.toContain('%merge');
    expect(PR_FLOW_INSTRUCTION).not.toMatch(/merge|unasked/iu);
    expect(await said(async () => 'never')).toBe(PR_FLOW_INSTRUCTION);
    expect(await said(async () => Promise.reject(new Error('unread')))).toBe(PR_FLOW_INSTRUCTION);
  });

  test('no project, no linked account, or an account that is gone: nothing new', async () => {
    const none = prFlowLaunchParts({ projects: projectsOf([info()]), accounts });
    expect(await none.parts(spec('/elsewhere'))).toEqual([]);
    const unlinked = prFlowLaunchParts({ projects: projectsOf([info({ accounts: [] })]), accounts });
    expect(await unlinked.parts(spec('/work/demo'))).toEqual([]);
    const gone = prFlowLaunchParts({ projects: projectsOf([info({ accounts: ['gha_gone'] })]), accounts });
    expect(await gone.parts(spec('/work/demo'))).toEqual([]);
  });

  test('the instruction teaches the loop and carries no token word', () => {
    for (const word of ['git push -u origin HEAD', 'gh pr create --head', 'fy pr status', 'fy pr logs'])
      expect(PR_FLOW_INSTRUCTION).toContain(word);
    expect(PR_FLOW_INSTRUCTION).not.toMatch(/token|secret|password/iu);
  });
});

const listPath = (branch: string) =>
  `/repos/octo/demo/pulls?state=all&head=octo:${encodeURIComponent(branch)}&sort=created&direction=desc&per_page=30`;

function seed(github: FakeGithub, runs: unknown[], reviews: unknown[] = []) {
  github.set(listPath('feat/x'), [
    {
      number: 9,
      title: 'secret title',
      state: 'open',
      html_url: 'https://github.com/octo/demo/pull/9',
      user: { login: 'alice' },
      created_at: '2026-11-09T10:00:00Z',
      updated_at: '2026-11-09T11:00:00Z',
      merged_at: null,
      head: { sha: SHA, ref: 'feat/x' },
      base: { ref: 'main' },
    },
  ]);
  github.set(`/repos/octo/demo/commits/${SHA}/check-runs?per_page=100`, { check_runs: runs });
  github.set(`/repos/octo/demo/actions/runs?head_sha=${SHA}&per_page=50`, { workflow_runs: [] });
  github.set(`/repos/octo/demo/pulls/9/reviews?per_page=100`, reviews);
}

async function boot(
  github: FakeGithub,
  project: ProjectInfo | readonly ProjectInfo[] | null = info(),
  folder: string | undefined = '/work/demo/src',
  asOwner = true,
  live?:
    | { readonly state: 'branch'; readonly branch: string }
    | { readonly state: 'detached' }
    | { readonly state: 'not-git' },
  /** The folder's own Git common directory, as Projects reads it from the disk. */
  common?: string,
) {
  const projects: readonly ProjectInfo[] = project === null ? [] : 'id' in project ? [project] : project;
  return await testHost({
    plugins: [daemon],
    ...(asOwner ? { gate: new StandInAdmission(() => ownerStanding()) } : {}),
    clock: fixedClock(new Date(NOW_SEC * 1000).toISOString()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: {
        list: async () => projects,
        find: async (id: string) => projects.find(p => p.id === id),
        ownershipOfFolder: async () => ({ project: undefined, commonDirectory: common }),
      },
    },
    uses: {
      ferrets: {
        workFolder: async (id: string) => (folder === undefined || id === 'nobody' ? undefined : { folder }),
        ...(live === undefined ? {} : { workBranch: async () => live }),
        managedWorktrees: async () => [
          {
            path: '/work/demo/wt',
            branch: 'feat/x',
            repositoryRoot: '/work/demo',
            commonDirectory: '/work/demo/.git',
            relativeCwd: '',
            createdAt: '2026-11-01T00:00:00Z',
            initialHead: SHA,
            branchPreexisted: false,
          },
        ],
      },
    },
  });
}

const path = (ferretId: string) => FERRET_PULL_ROUTE.replace('GET ', '').replace(':ferret', ferretId);

describe('GET /v1/pulls/for-ferret/:ferret', () => {
  test('answers the ferret’s PR, review, checks and red jobs; names no title and no token', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    seed(
      github,
      [
        { id: 501, name: 'build', status: 'completed', conclusion: 'success' },
        { id: 502, name: 'lint', status: 'completed', conclusion: 'failure' },
      ],
      [{ user: { login: 'bob' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-09T12:00:00Z' }],
    );
    const host = await boot(github);
    const answer = await host.request('GET', path('f1'), { query: { branch: 'feat/x' }, as: owner() });
    expect(answer.status).toBe(200);
    const body = FerretPullSchema.parse(answer.json());
    expect(body).toMatchObject({
      outcome: 'pull',
      project: PROJECT,
      branch: 'feat/x',
      number: 9,
      state: 'open',
      review: 'changes_requested',
      ci: 'failing',
      checks: { total: 2, passed: 1, failed: 1, running: 0, queued: 0 },
      failedJobs: [{ id: '502', name: 'lint' }],
    });
    expect(JSON.stringify(body)).not.toContain('secret title');
  });

  test('without a branch the ferret’s own worktree names it', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    seed(github, []);
    const host = await boot(github, info(), '/work/demo/wt');
    const answer = await host.request('GET', path('f1'), { as: owner() });
    expect(FerretPullSchema.parse(answer.json())).toMatchObject({ outcome: 'pull', branch: 'feat/x', ci: 'none' });
  });

  test('a ferret in a checkout Ferretry did not make is answered for the branch its folder is on now', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    seed(github, []);
    // `/work/demo/f1` is in no managed worktree: only the live branch can name the PR.
    const host = await boot(github, info(), '/work/demo/f1', true, { state: 'branch', branch: 'feat/x' });
    const answer = await host.request('GET', path('f1'), { as: owner() });
    expect(FerretPullSchema.parse(answer.json())).toMatchObject({ outcome: 'pull', branch: 'feat/x', number: 9 });
  });

  test('after a switch inside a managed worktree the live branch wins over the one it was made on', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    github.set(listPath('feat/after'), []);
    const host = await boot(github, info(), '/work/demo/wt', true, { state: 'branch', branch: 'feat/after' });
    const answer = await host.request('GET', path('f1'), { as: owner() });
    expect(FerretPullSchema.parse(answer.json())).toMatchObject({ outcome: 'none', branch: 'feat/after' });
  });

  test('says the right reason when there is truly no branch: a detached head, or no checkout at all', async () => {
    const reason = async (live: Parameters<typeof boot>[4]) =>
      FerretPullSchema.parse(
        (
          await (
            await boot(new FakeGithub(), info(), '/work/demo/f1', true, live)
          ).request('GET', path('f1'), { as: owner() })
        ).json(),
      );
    expect(await reason({ state: 'detached' })).toMatchObject({ outcome: 'unavailable', why: 'no-branch' });
    const none = await reason({ state: 'not-git' });
    expect(none).toMatchObject({ outcome: 'unavailable', why: 'not-git' });
    expect(none.outcome === 'unavailable' && none.message).not.toContain('detached');
    // A detached head inside a managed worktree is still detached: the registry's old branch does not stand in for it.
    expect(
      await (async () =>
        FerretPullSchema.parse(
          (
            await (
              await boot(new FakeGithub(), info(), '/work/demo/wt', true, { state: 'detached' })
            ).request('GET', path('f1'), { as: owner() })
          ).json(),
        ))(),
    ).toMatchObject({ why: 'no-branch' });
  });

  test('a branch with no PR is `none`', async () => {
    const github = new FakeGithub();
    github.rate(5000, NOW_SEC + 3000);
    github.set(listPath('feat/none'), []);
    const host = await boot(github);
    const answer = await host.request('GET', path('f1'), { query: { branch: 'feat/none' }, as: owner() });
    expect(FerretPullSchema.parse(answer.json())).toMatchObject({ outcome: 'none', branch: 'feat/none' });
  });

  describe('and where the ferret stands now', () => {
    const several = info({
      repos: [
        { path: 'demo', remote: 'https://github.com/octo/demo.git', provider: 'github' },
        { path: 'tool', remote: 'https://github.com/octo/tool.git', provider: 'github' },
      ],
    });
    const far = info({
      id: '22222222-2222-4222-8222-222222222222',
      name: 'far',
      path: '/work/demo/far',
      repos: [{ path: '.', remote: 'https://github.com/octo/far.git', provider: 'github' }],
    } as Partial<ProjectInfo>);
    const ask = async (
      folder: string | undefined,
      projects: readonly ProjectInfo[] = [several],
      own = '/work/demo',
    ) => {
      const branch = 'feat/x';
      const github = new FakeGithub();
      github.rate(5000, NOW_SEC + 3000);
      seed(github, []);
      github.set(listPath('main'), []);
      const host = await boot(github, projects, own);
      const query = { branch, ...(folder === undefined ? {} : { folder }) };
      const answer = await host.request('GET', path('f1'), { query, as: owner() });
      return answer.status === 200 ? FerretPullSchema.parse(answer.json()) : answer.status;
    };

    test('a ferret above several repositories is answered for the one it stands in, and above them is told so', async () => {
      expect(await ask('/work/demo/demo/src')).toMatchObject({ outcome: 'pull', number: 9, repo: { name: 'demo' } });
      expect(await ask('/work/demo')).toMatchObject({
        why: 'no-repo',
        message: expect.stringContaining('above the 2 repositories of its project'),
      });
      // The strip on the screen names no folder: its sentence is as it was.
      expect(await ask(undefined)).toMatchObject({ why: 'no-repo', message: FERRET_PULL_WORDS['no-repo'] });
    });

    test('an inner repository that is detached has no branch: the one of the ferret’s own folder is never lent to it', async () => {
      const github = new FakeGithub();
      github.rate(5000, NOW_SEC + 3000);
      seed(github, []);
      const host = await boot(github, several, '/work/demo', true, { state: 'branch', branch: 'feat/x' });
      const told = async (query: Record<string, string>) =>
        FerretPullSchema.parse((await host.request('GET', path('f1'), { query, as: owner() })).json());
      expect(await told({ folder: '/work/demo/demo' })).toMatchObject({ outcome: 'unavailable', why: 'no-branch' });
      expect(await told({ folder: '/work/demo/demo', branch: 'feat/x' })).toMatchObject({ number: 9 });
      const alone = await boot(github, info(), '/work/demo', true, { state: 'branch', branch: 'feat/x' });
      const own = await alone.request('GET', path('f1'), { query: { folder: '/work/demo' }, as: owner() });
      expect(FerretPullSchema.parse(own.json())).toMatchObject({ number: 9 });
    });

    test('a neighbour repository of the same project is not lent: only what lies in its own folder counts', async () => {
      expect(await ask('/work/demo/tool', [several], '/work/demo/demo')).toMatchObject({ repo: { name: 'demo' } });
      for (const [folder, inside] of [
        ['/w/a', true],
        ['/w/a/b/', true],
        ['/w', false],
        ['/w/ab', false],
        ['/w/a/../b', false],
        ['/w/a/./b', false],
        ['/w/a//b', false],
      ] as const)
        expect(standsIn('/w/a', folder), folder).toBe(inside);
    });

    test('a folder outside its own, one of another project, or one that is no plain path counts for nothing', async () => {
      const own = info();
      for (const folder of [
        '/work/demo/far/src',
        '/work/other',
        '/work/demo-two',
        '/work/demo/../secret',
        '/work/demo//far',
      ])
        expect(await ask(folder, [far, own]), folder).toMatchObject({ outcome: 'pull', project: PROJECT, number: 9 });
      for (const query of [{ folder: '' }, { folder: `/${'x'.repeat(5000)}` }] as const) {
        const host = await boot(new FakeGithub());
        expect((await host.request('GET', path('f1'), { query, as: owner() })).status).toBe(400);
      }
    });
  });

  test('says why when it cannot look: no folder, no project, no account, no branch', async () => {
    const why = async (host: Awaited<ReturnType<typeof boot>>, id = 'f1') =>
      FerretPullSchema.parse((await host.request('GET', path(id), { query: { branch: 'b' }, as: owner() })).json());
    expect(await why(await boot(new FakeGithub()), 'nobody')).toMatchObject({
      outcome: 'unavailable',
      why: 'no-folder',
    });
    expect(await why(await boot(new FakeGithub(), null))).toMatchObject({ why: 'no-project' });
    expect(await why(await boot(new FakeGithub(), info({ accounts: [] })))).toMatchObject({ why: 'no-account' });
    const detached = await boot(new FakeGithub(), info(), '/work/demo/src');
    const noBranch = await detached.request('GET', path('f1'), { as: owner() });
    expect(FerretPullSchema.parse(noBranch.json())).toMatchObject({ outcome: 'unavailable', why: 'no-branch' });
  });

  test('a ferret may look up only itself; no GitHub read is made for another ferret', async () => {
    const reads: string[] = [];
    const github = {
      get: async (reading: { path: string }) => {
        reads.push(reading.path);
        throw new Error('no read expected');
      },
      getAll: async (reading: { path: string }) => {
        reads.push(reading.path);
        throw new Error('no read expected');
      },
    };
    const route = ferretPullRoutes({
      github: github as never,
      projects: projectsOf([info()]),
      accounts: { list: async () => [{ id: FAKE_ACCOUNT }] as never },
      ferrets: () => ({ workFolder: async () => undefined }) as never,
      nowMs: () => NOW_SEC * 1000,
      watched: async () => ({ projects: [] }),
    })[FERRET_PULL_ROUTE];
    const call = (named: string) =>
      ({
        params: new Map([['ferret', named]]),
        request: { query: new Map([['branch', ['feat/x']]]) },
        credential: { tokenClass: 'ferret', ferret: 'f1' },
      }) as never;
    await expect(route(call('f2'))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(reads).toEqual([]);
    // Its own id passes the gate (and answers `no-folder` here: this stub knows no folder).
    expect((await route(call('f1'))).status).toBe(200);
  });

  test('refuses an unknown parameter and a bad branch', async () => {
    const host = await boot(new FakeGithub());
    const status = async (query: Record<string, string>) =>
      (await host.request('GET', path('f1'), { query, as: owner() })).status;
    expect(await status({ other: '1' })).toBe(400);
    expect(await status({ branch: 'has space' })).toBe(400);
  });
});
