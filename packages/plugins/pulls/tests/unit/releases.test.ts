import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { Log } from '@ferretry/kernel/contract';
import { MemoryStateFolder, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  MAX_COMPARE_COMMITS,
  MAX_READY_PULLS,
  NO_SECRET_FIELDS,
  PULLS_CACHE,
  PULLS_CODES,
  ReleasesAnswerSchema,
  type ReleaseEntry,
} from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import daemon from '../../daemon/index.ts';
import { pullOfMessage, pullsOfCommits, readReleases } from '../../daemon/features/releases/read.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const NOW_SEC = 1_789_990_000;
const NOW_MS = NOW_SEC * 1000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const repoOf = (name: string) => ({ provider: 'github', owner: 'octo', name }) as const;
const scopeOf = (name: string) => ({ project: P1, account: FAKE_ACCOUNT, repo: repoOf(name) });

function world() {
  const github = new FakeGithub();
  github.rate(5000, NOW_SEC + 3000);
  const folder = new MemoryStateFolder(() => NOW_MS);
  const cache = new PullsCache(folder.port([PULLS_CACHE]), () => NOW_MS, quiet);
  const client = new GithubClient(github.accounts, cache, () => NOW_MS, quiet);
  return { github, client };
}

const RELEASE = {
  tag_name: 'v1.2.0',
  name: 'Spring release',
  published_at: '2026-02-01T10:00:00Z',
  html_url: 'https://github.com/octo/demo/releases/tag/v1.2.0',
  draft: false,
  prerelease: false,
};
const commit = (message: string) => ({ sha: 'a'.repeat(40), commit: { message } });

/** Serves one repository: its default branch, its latest release and the compare since that tag. */
function serve(
  github: FakeGithub,
  name: string,
  parts: { release?: unknown; commits?: string[]; ahead?: number; branch?: string },
) {
  const branch = parts.branch ?? 'main';
  github.set(`/repos/octo/${name}`, { default_branch: branch });
  if (parts.release !== undefined) github.set(`/repos/octo/${name}/releases/latest`, parts.release);
  const commits = parts.commits ?? [];
  github.setCompare(`/repos/octo/${name}/compare/v1%2E2%2E0%2E%2E%2E${branch}`, commits.map(commit), parts.ahead);
}

describe('which PR a commit message names', () => {
  test('a squash merge ends its first line with the number; a merge commit carries the title in its body', () => {
    expect(pullOfMessage('Fix the flaky retry (#41)\n\nlong body')).toEqual({
      number: 41,
      title: 'Fix the flaky retry',
    });
    expect(pullOfMessage('Merge pull request #42 from octo/feat\n\nAdd the export button\n')).toEqual({
      number: 42,
      title: 'Add the export button',
    });
    expect(pullOfMessage('Merge pull request #43 from octo/feat')).toEqual({
      number: 43,
      title: 'Pull request #43',
    });
  });

  test('a direct push, a number mid-line and a number that is not one name no PR', () => {
    expect(pullOfMessage('chore: bump')).toBeUndefined();
    expect(pullOfMessage('see (#12) for context here')).toBeUndefined();
    expect(pullOfMessage('weird (#0)')).toBeUndefined();
    expect(pullOfMessage('')).toBeUndefined();
  });

  test('a long title is cut with an ellipsis, never dropped', () => {
    const pull = pullOfMessage(`${'x'.repeat(400)} (#7)`);
    expect(pull?.title).toHaveLength(300);
    expect(pull?.title.endsWith('…')).toBe(true);
  });

  test('commits come oldest first and the PRs come out newest first, each number once', () => {
    const found = pullsOfCommits(['A (#1)', 'direct push', 'B (#2)', 'B again (#2)', 'C (#3)']);
    expect(found.map(pull => pull.number)).toEqual([3, 2, 1]);
    expect(found[1]?.title).toBe('B again');
  });
});

describe('the release state of a repository', () => {
  test('the latest release, the commits since its tag and the merged PRs among them', async () => {
    const w = world();
    serve(w.github, 'demo', {
      release: RELEASE,
      commits: ['First (#10)', 'direct push', 'Second (#11)'],
      ahead: 3,
    });
    const [entry] = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(entry).toEqual({
      state: 'read',
      repo: repoOf('demo'),
      latest: {
        tag: 'v1.2.0',
        name: 'Spring release',
        publishedAt: '2026-02-01T10:00:00Z',
        url: 'https://github.com/octo/demo/releases/tag/v1.2.0',
      },
      ready: {
        branch: 'main',
        commits: 3,
        pulls: [
          { number: 11, title: 'Second' },
          { number: 10, title: 'First' },
        ],
        morePulls: 0,
        capped: false,
      },
      checkedAt: NOW_ISO,
    });
    const answer = ReleasesAnswerSchema.parse({ project: P1, repos: [entry] });
    expect(JSON.stringify(answer)).not.toMatch(NO_SECRET_FIELDS);
  });

  test('the tag is encoded into the compare path and the default branch is the one GitHub names', async () => {
    const w = world();
    w.github.set('/repos/octo/slashes', { default_branch: 'trunk/main' });
    w.github.set('/repos/octo/slashes/releases/latest', { ...RELEASE, tag_name: 'rel/1.0', name: null });
    w.github.setCompare('/repos/octo/slashes/compare/rel%2F1%2E0%2E%2E%2Etrunk%2Fmain', []);
    const [entry] = await readReleases(w.client, [scopeOf('slashes')], () => NOW_MS);
    expect(entry).toMatchObject({
      state: 'read',
      latest: { tag: 'rel/1.0' },
      ready: { branch: 'trunk/main', commits: 0, pulls: [] },
    });
    expect(entry?.state === 'read' && entry.latest !== undefined && 'name' in entry.latest).toBe(false);
  });

  test('a tag with a slash is one encoded segment of the compare path GitHub is asked for', async () => {
    const w = world();
    w.github.set('/repos/octo/demo', { default_branch: 'main' });
    w.github.set('/repos/octo/demo/releases/latest', { ...RELEASE, tag_name: 'release/1.2' });
    w.github.setCompare('/repos/octo/demo/compare/release%2F1%2E2%2E%2E%2Emain', ['Add it (#5)'].map(commit));
    const [entry] = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(entry).toMatchObject({ state: 'read', latest: { tag: 'release/1.2' }, ready: { commits: 1 } });
    expect(w.github.seen.map(call => call.path)).toContain('/repos/octo/demo/compare/release%2F1%2E2%2E%2E%2Emain');
  });

  test('a release with no published time falls back to its creation time', async () => {
    const w = world();
    serve(w.github, 'demo', { release: { ...RELEASE, published_at: null, created_at: '2026-01-30T08:00:00Z' } });
    const [entry] = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(entry).toMatchObject({ state: 'read', latest: { publishedAt: '2026-01-30T08:00:00Z' } });
  });

  test('no release is an answer: "read" with no latest and no waiting count', async () => {
    const w = world();
    w.github.set('/repos/octo/fresh', { default_branch: 'main' });
    const [entry] = await readReleases(w.client, [scopeOf('fresh')], () => NOW_MS);
    expect(entry).toEqual({ state: 'read', repo: repoOf('fresh'), checkedAt: NOW_ISO });
  });

  test('a long wait is capped with a stated count: GitHub’s whole number, only the newest PRs listed, and the rest counted', async () => {
    const w = world();
    const messages = Array.from({ length: 40 }, (_, at) => `Change ${at + 1} (#${at + 1})`);
    serve(w.github, 'busy', { release: RELEASE, commits: messages, ahead: 612 });
    const [entry] = await readReleases(w.client, [scopeOf('busy')], () => NOW_MS);
    const ready = entry?.state === 'read' ? entry.ready : undefined;
    expect(ready?.commits).toBe(612);
    expect(ready?.capped).toBe(true);
    expect(ready?.pulls).toHaveLength(MAX_READY_PULLS);
    expect(ready?.pulls[0]?.number).toBe(40);
    expect(ready?.morePulls).toBe(40 - MAX_READY_PULLS);
  });

  test('past the most GitHub lists, the newest commits are the ones read, not the oldest', async () => {
    const w = world();
    const all = Array.from({ length: 300 }, (_, at) => `Change ${at + 1} (#${at + 1})`);
    serve(w.github, 'huge', { release: RELEASE, commits: all, ahead: 300 });
    const [entry] = await readReleases(w.client, [scopeOf('huge')], () => NOW_MS);
    const ready = entry?.state === 'read' ? entry.ready : undefined;
    expect(ready?.commits).toBe(300);
    expect(ready?.capped).toBe(true);
    // Newest first: #300 down. The oldest 50 (#1-#50) are the ones that fell off, not the newest.
    expect(ready?.pulls[0]?.number).toBe(300);
    expect((ready?.pulls.length ?? 0) + (ready?.morePulls ?? 0)).toBe(MAX_COMPARE_COMMITS);
    expect(w.github.seen.every(call => !call.path.includes('per_page'))).toBe(true);
  });

  test('a compare that cannot be read keeps the release and says why the count is missing', async () => {
    const w = world();
    w.github.set('/repos/octo/demo', { default_branch: 'main' });
    w.github.set('/repos/octo/demo/releases/latest', RELEASE);
    // The tag was deleted: GitHub has nothing to compare from.
    const [entry] = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(entry).toMatchObject({ state: 'read', latest: { tag: 'v1.2.0' }, readyCode: PULLS_CODES.notFound });
    expect(entry?.state === 'read' && entry.ready).toBeUndefined();
  });

  test('a compare answer of an odd shape is a GitHub error for the count, not a crash', async () => {
    const w = world();
    w.github.set('/repos/octo/demo', { default_branch: 'main' });
    w.github.set('/repos/octo/demo/releases/latest', RELEASE);
    w.github.set('/repos/octo/demo/compare/v1%2E2%2E0%2E%2E%2Emain', { surprise: true });
    const [entry] = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(entry).toMatchObject({ state: 'read', readyCode: PULLS_CODES.github });
  });
});

describe('a miss is `unread`, never "no releases"', () => {
  test('a repository GitHub cannot show is unread (not found)', async () => {
    const w = world();
    const [entry] = await readReleases(w.client, [scopeOf('ghost')], () => NOW_MS);
    expect(entry).toEqual({ state: 'unread', repo: repoOf('ghost'), code: PULLS_CODES.notFound });
  });

  test('a refused release read is unread with its reason; a repository facts answer of an odd shape is a GitHub error', async () => {
    const w = world();
    w.github.set('/repos/octo/denied', { default_branch: 'main' });
    w.github.fail('/repos/octo/denied/releases/latest', 403);
    w.github.set('/repos/octo/odd', { nothing: true });
    w.github.set('/repos/octo/odd/releases/latest', RELEASE);
    w.github.set('/repos/octo/badrelease', { default_branch: 'main' });
    w.github.set('/repos/octo/badrelease/releases/latest', { tag_name: 'v1' });
    w.github.set('/repos/octo/nodate', { default_branch: 'main' });
    w.github.set('/repos/octo/nodate/releases/latest', { ...RELEASE, published_at: null });
    const entries = await readReleases(w.client, ['denied', 'odd', 'badrelease', 'nodate'].map(scopeOf), () => NOW_MS);
    expect(entries.map(entry => entry.state === 'unread' && entry.code)).toEqual([
      PULLS_CODES.denied,
      PULLS_CODES.github,
      PULLS_CODES.github,
      PULLS_CODES.github,
    ]);
  });

  test('a repository whose read throws is unread, and the others are still read', async () => {
    const w = world();
    serve(w.github, 'demo', { release: RELEASE });
    const throwing = {
      get: async (reading: Parameters<GithubClient['get']>[0]) => {
        if (reading.path.startsWith('/repos/octo/boom')) throw new Error('socket closed');
        return await w.client.get(reading);
      },
    };
    const entries = await readReleases(throwing, [scopeOf('boom'), scopeOf('demo')], () => NOW_MS);
    expect(entries[0]).toEqual({ state: 'unread', repo: repoOf('boom'), code: PULLS_CODES.github });
    expect(entries[1]?.state).toBe('read');
  });

  test('once the account is paused no further repository is asked and the rest are unread (paused)', async () => {
    const w = world();
    const names = Array.from({ length: 9 }, (_, at) => `r${at}`);
    for (const name of names) serve(w.github, name, { release: RELEASE });
    // 100 left of 5000: the first answers tip the budget under 10 %, so every later read is paused.
    w.github.rate(100, NOW_SEC + 1200);
    const entries = await readReleases(w.client, names.map(scopeOf), () => NOW_MS);
    expect(entries).toHaveLength(9);
    const unread = entries.filter(
      (entry): entry is Extract<ReleaseEntry, { state: 'unread' }> => entry.state === 'unread',
    );
    expect(unread.length).toBeGreaterThan(0);
    expect(unread.every(entry => entry.code === PULLS_CODES.paused)).toBe(true);
    // The last batch is never asked of GitHub.
    expect(w.github.seen.filter(seen => seen.path.startsWith('/repos/octo/r8'))).toHaveLength(0);
  });

  test('a repeat of an unchanged answer sends If-None-Match and is served from the cache', async () => {
    const w = world();
    serve(w.github, 'demo', { release: RELEASE, commits: ['A (#1)'] });
    await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    const again = await readReleases(w.client, [scopeOf('demo')], () => NOW_MS);
    expect(again[0]).toMatchObject({ state: 'read', latest: { tag: 'v1.2.0' }, ready: { commits: 1 } });
    const repeats = w.github.seen.slice(3);
    expect(repeats).toHaveLength(3);
    expect(repeats.every(seen => seen.ifNoneMatch !== undefined)).toBe(true);
  });
});

const project = (over: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: P1,
    name: 'Widgets',
    path: '/work/widgets',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }],
    ...over,
  }) as ProjectInfo;

async function boot(github: FakeGithub, found: ProjectInfo | null = project()) {
  return await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => (found === null ? [] : [found]), find: async () => found ?? undefined },
    },
  });
}

describe('GET /v1/pulls/:project/releases', () => {
  test('one entry per GitHub repository of the project, in the project’s order, read as its account', async () => {
    const github = new FakeGithub();
    serve(github, 'demo', { release: RELEASE, commits: ['Ship it (#5)'] });
    github.set('/repos/octo/other', { default_branch: 'main' });
    const host = await boot(
      github,
      project({
        repos: [
          { path: 'a', remote: 'https://github.com/octo/demo.git', provider: 'github' },
          { path: 'b', remote: 'https://github.com/octo/other', provider: 'github' },
          { path: 'c', remote: 'https://gitlab.com/octo/elsewhere', provider: 'gitlab' },
        ] as ProjectInfo['repos'],
      }),
    );
    const response = await host.request('GET', `/v1/pulls/${P1}/releases`);
    expect(response.status).toBe(200);
    const answer = ReleasesAnswerSchema.parse(response.json());
    expect(answer.project).toBe(P1);
    expect(answer.repos.map(entry => entry.repo.name)).toEqual(['demo', 'other']);
    expect(answer.repos[0]).toMatchObject({ state: 'read', latest: { tag: 'v1.2.0' }, ready: { commits: 1 } });
    expect(answer.repos[1]).toMatchObject({ state: 'read' });
    expect(github.seen.every(seen => seen.account === FAKE_ACCOUNT)).toBe(true);
  });

  test('a repository with no account to read it as is unread (no account) and nothing is asked of GitHub for it', async () => {
    const github = new FakeGithub();
    const host = await boot(
      github,
      project({
        accounts: [],
        repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }] as ProjectInfo['repos'],
      }),
    );
    const response = await host.request('GET', `/v1/pulls/${P1}/releases`);
    expect(response.status).toBe(200);
    expect(ReleasesAnswerSchema.parse(response.json()).repos).toEqual([
      { state: 'unread', repo: repoOf('demo'), code: PULLS_CODES.noAccount },
    ]);
    expect(github.seen).toHaveLength(0);
  });

  test('a project with no GitHub repository answers an empty list', async () => {
    const host = await boot(new FakeGithub(), project({ repos: [] }));
    const response = await host.request('GET', `/v1/pulls/${P1}/releases`);
    expect(ReleasesAnswerSchema.parse(response.json()).repos).toEqual([]);
  });

  test('an unknown project is 404, a bad project id is 400, a query is refused', async () => {
    const github = new FakeGithub();
    const missing = await boot(github, null);
    expect((await missing.request('GET', `/v1/pulls/${P1}/releases`)).status).toBe(404);
    const host = await boot(github);
    expect((await host.request('GET', '/v1/pulls/not%20a%20project/releases')).status).toBe(400);
    expect((await host.request('GET', `/v1/pulls/${P1}/releases`, { query: { extra: '1' } })).status).toBe(400);
  });
});
