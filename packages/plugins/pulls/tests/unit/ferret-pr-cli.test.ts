import { describe, expect, test } from 'bun:test';
import type { FerretPull } from '../../contract/index.ts';
import { branchOfFolder } from '../../cli/branch.ts';
import { prVerbs } from '../../cli/index.ts';
import { statusLines } from '../../cli/render.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const where = {
  project: PROJECT,
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
  branch: 'feat/x',
} as const;
const SHA = 'a'.repeat(40);

const red: FerretPull = {
  outcome: 'pull',
  ...where,
  number: 9,
  url: 'https://github.com/octo/demo/pull/9',
  state: 'open',
  review: 'approved',
  ci: 'failing',
  headSha: SHA,
  checks: { total: 3, passed: 1, failed: 1, running: 1, queued: 0 },
  failedJobs: [{ id: '502', name: 'lint' }],
  fetchedAt: '2026-12-14T10:00:00.000Z',
};

/** A tiny file system: path → text. */
function world(answer: FerretPull, files: Record<string, string>, env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { route: string; init: unknown }[] = [];
  const context = {
    client: {
      call: async (route: string, init: unknown) => {
        calls.push({ route, init });
        return answer;
      },
    },
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text), isTty: false },
    env,
    exists: async (path: string) => path in files,
    readText: async (path: string) => files[path] ?? '',
  };
  return { verbs: prVerbs(context as never), out, err, calls, context };
}

const ENV = { FY_SESSION_ID: 'f1', PWD: '/work/demo/src' };
const GIT = { '/work/demo/.git/HEAD': 'ref: refs/heads/feat/x\n' };

describe('fy pr status', () => {
  test('prints the PR, review, CI, check counts and the red jobs, and asks for THIS ferret and branch', async () => {
    const w = world(red, GIT, ENV);
    expect(await w.verbs['pr status']({ args: [], options: {} })).toBe(0);
    const text = w.out.join('');
    expect(text).toContain('PR #9 (open) · review: approved · CI: failing');
    expect(text).toContain('https://github.com/octo/demo/pull/9');
    expect(text).toContain('1 passed, 1 failed, 1 running, 0 queued (3 total)');
    expect(text).toContain('502  lint');
    expect(text).toContain('fy pr logs');
    expect(w.calls).toEqual([
      {
        route: 'GET /v1/pulls/for-ferret/:ferret',
        init: { params: { ferret: 'f1' }, query: { folder: '/work/demo/src', branch: 'feat/x' } },
      },
    ]);
  });

  test('--json prints the answer as it came', async () => {
    const w = world(red, GIT, ENV);
    expect(await w.verbs['pr status']({ args: [], options: { json: true } })).toBe(0);
    expect(JSON.parse(w.out.join(''))).toMatchObject({ outcome: 'pull', number: 9 });
  });

  test('outside a ferret, or with no folder, it says so and asks nothing', async () => {
    const none = world(red, GIT, { PWD: '/work/demo' });
    expect(await none.verbs['pr status']({ args: [], options: {} })).toBe(1);
    expect(none.err.join('')).toContain('inside a ferret');
    expect(none.calls).toEqual([]);
    const nofolder = world(red, GIT, { FY_SESSION_ID: 'f1' });
    expect(await nofolder.verbs['pr status']({ args: [], options: {} })).toBe(1);
    expect(nofolder.calls).toEqual([]);
  });

  test('a branch that cannot be read is left to the daemon (no `branch` sent); an answer with no way to look fails', async () => {
    const w = world({ outcome: 'unavailable', why: 'no-account', message: 'Link an account.' }, {}, ENV);
    expect(await w.verbs['pr status']({ args: [], options: {} })).toBe(1);
    expect(w.out.join('')).toContain('Link an account.');
    expect(w.calls[0]?.init).toEqual({ params: { ferret: 'f1' }, query: { folder: '/work/demo/src' } });
  });

  test('no PR yet tells how to open one; a paused GitHub says to wait', () => {
    expect(statusLines({ outcome: 'none', ...where, fetchedAt: red.fetchedAt }).join('\n')).toContain(
      'gh pr create --head feat/x',
    );
    expect(statusLines({ outcome: 'none', ...where, branch: 'x;id', fetchedAt: red.fetchedAt }).join('\n')).toContain(
      'gh pr create --head <branch>',
    );
    expect(
      statusLines({ outcome: 'unknown', ...where, code: 'pulls_paused', fetchedAt: red.fetchedAt }).join(' '),
    ).toContain('paused');
  });
});

describe('fy pr logs', () => {
  test('names the exact gh command for the first red job, or the job asked for', async () => {
    const first = world(red, GIT, ENV);
    expect(await first.verbs['pr logs']({ args: [], options: {} })).toBe(0);
    expect(first.out.join('')).toContain('gh run view --job 502 --log-failed');
    const named = world(red, GIT, ENV);
    expect(await named.verbs['pr logs']({ args: [], options: { job: '777' } })).toBe(0);
    expect(named.out.join('')).toContain('gh run view --job 777 --log-failed');
  });

  test('a job that is not a number is a usage error; with nothing red it says so', async () => {
    const bad = world(red, GIT, ENV);
    expect(await bad.verbs['pr logs']({ args: [], options: { job: 'x; rm' } })).toBe(2);
    const green = world({ ...red, ci: 'passing', failedJobs: [] } as FerretPull, GIT, ENV);
    expect(await green.verbs['pr logs']({ args: [], options: {} })).toBe(0);
    expect(green.out.join('')).toContain('No failed job');
  });
});

describe('the branch of a folder', () => {
  test('is read from .git/HEAD text, climbing from a sub folder, and from a linked worktree’s gitdir file', async () => {
    const w = world(red, GIT, ENV);
    expect(await branchOfFolder('/work/demo/src/deep', w.context as never)).toBe('feat/x');
    const linked = world(
      red,
      {
        '/wt/x/.git': 'gitdir: /work/demo/.git/worktrees/x\n',
        '/work/demo/.git/worktrees/x/HEAD': 'ref: refs/heads/wt-branch\n',
      },
      ENV,
    );
    expect(await branchOfFolder('/wt/x', linked.context as never)).toBe('wt-branch');
    const deep = world(red, { '/w/.git/HEAD': 'ref: refs/heads/feat/x\n' }, ENV);
    expect(await branchOfFolder('/w/src/main/java/com/acme/shop/apples/sorted/by/size/big', deep.context as never)).toBe(
      'feat/x',
    );
    // Git allows more in a name than letters: what a call may carry is sent as it is.
    for (const [name, sent] of [
      ['fix#12', 'fix#12'],
      ['feat/ü', 'feat/ü'],
      ['a b', undefined],
      ['x'.repeat(300), undefined],
    ] as const)
      expect(
        await branchOfFolder('/w', world(red, { '/w/.git/HEAD': `ref: refs/heads/${name}\n` }, ENV).context as never),
        name,
      ).toBe(sent as never);
  });

  test('a detached head or no repository answers nothing', async () => {
    const detached = world(red, { '/r/.git/HEAD': 'a1b2c3d4\n' }, ENV);
    expect(await branchOfFolder('/r', detached.context as never)).toBeUndefined();
    const none = world(red, {}, ENV);
    expect(await branchOfFolder('/nowhere', none.context as never)).toBeUndefined();
  });
});
