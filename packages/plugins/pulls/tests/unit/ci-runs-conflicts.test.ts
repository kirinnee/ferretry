/**
 * What a pull request's own answer says of its base, said by `ciRuns` for Warden's CI waits (case 11): the same pull request
 * answer that names the head carries it, so nothing more is asked of GitHub.
 */
import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { PullsPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { SHA, T0, ghCheck, ghJob, ghRun, seedCi } from '../fixtures/fake-github/ci.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPO = { owner: 'octo', name: 'hello' } as const;
const BASE = '/repos/octo/hello';

const info = (): ProjectInfo =>
  ({
    id: PROJECT,
    name: 'hello',
    path: '/work/hello',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/hello.git', provider: 'github' }],
  }) as ProjectInfo;

async function boot(github: FakeGithub) {
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    clock: fixedClock(new Date(T0 + 300_000).toISOString()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [], find: async (id: string) => (id === PROJECT ? info() : undefined) },
    },
  });
  return host.provided(PullsPort);
}

/** A head with one run that ran, whose pull request answer says `state` and a base branch. */
function seeded(state: string | undefined, over: Partial<Parameters<typeof seedCi>[1]> = {}) {
  const github = new FakeGithub();
  seedCi(github, { pr: 7, branch: 'main', runs: [ghRun({ id: 1, created: 0, started: 1, updated: 30 })], ...over });
  github.set(`${BASE}/pulls/7`, {
    number: 7,
    head: { sha: SHA },
    base: { ref: 'release/1' },
    ...(state === undefined ? {} : { mergeable_state: state }),
  });
  return github;
}

describe('ciRuns says what a pull request’s own answer holds about its base', () => {
  test('a pull request GitHub calls dirty is dirty, with the base branch from that answer', async () => {
    const read = await (await boot(seeded('dirty'))).ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read).toMatchObject({ kind: 'read', sha: SHA, pull: { mergeState: 'dirty', base: 'release/1' } });
  });

  test('a state that names no conflict is clean; none, or "unknown", is unknown (never read as clean)', async () => {
    for (const [state, expected] of [
      ['clean', 'clean'],
      ['blocked', 'clean'],
      ['behind', 'clean'],
      ['unknown', 'unknown'],
      ['', 'unknown'],
      [undefined, 'unknown'],
    ] as const) {
      const read = await (await boot(seeded(state))).ciRuns(PROJECT, REPO, { pr: 7 });
      expect(read).toMatchObject({ kind: 'read', pull: { mergeState: expected } });
    }
  });

  test('whether GitHub calls it open: open is true, closed or merged is false, no state is left out (r17)', async () => {
    for (const [state, expected] of [
      ['open', true],
      ['closed', false],
    ] as const) {
      const github = seeded('clean');
      github.set(`${BASE}/pulls/7`, {
        number: 7,
        state,
        head: { sha: SHA },
        base: { ref: 'main' },
        mergeable_state: 'clean',
      });
      expect(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { open: expected } });
    }
    expect(await (await boot(seeded('clean'))).ciRuns(PROJECT, REPO, { pr: 7 })).not.toHaveProperty('pull.open');
  });

  test('the repository id the answer gives (a rename keeps it); none, or not a positive integer, is left out (r19)', async () => {
    const github = seeded('clean');
    github.set(`${BASE}/pulls/7`, {
      number: 7,
      head: { sha: SHA },
      base: { ref: 'main', repo: { id: 42 } },
      mergeable_state: 'clean',
    });
    expect(await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { repoId: 42 } });
    for (const repo of [undefined, { id: 'x' }, { id: 0 }]) {
      const odd = seeded('clean');
      odd.set(`${BASE}/pulls/7`, {
        number: 7,
        head: { sha: SHA },
        base: { ref: 'main', repo },
        mergeable_state: 'clean',
      });
      expect(await (await boot(odd)).ciRuns(PROJECT, REPO, { pr: 7 })).not.toHaveProperty('pull.repoId');
    }
  });

  test('a base the answer does not name is left out', async () => {
    const github = seeded('dirty');
    github.set(`${BASE}/pulls/7`, { number: 7, head: { sha: SHA }, mergeable_state: 'dirty', base: {} });
    const read = await (await boot(github)).ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read).toMatchObject({ pull: { mergeState: 'dirty' } });
    expect(read).not.toHaveProperty('pull.base');
  });

  test('a branch head and a commit id carry no pull facts at all', async () => {
    const port = await boot(seeded('dirty'));
    expect(await port.ciRuns(PROJECT, REPO, { branch: 'main' })).not.toHaveProperty('pull');
    expect(await port.ciRuns(PROJECT, REPO, { sha: SHA })).not.toHaveProperty('pull');
  });

  test('seen counts a run in ANY state: a queued workflow run is seen, an older run hidden by a newer one is too', async () => {
    const queued = seeded('dirty', {
      runs: [ghRun({ id: 2, created: 100, started: null })],
      jobs: { 2: [ghJob({ id: 20, name: 'unit', status: 'queued', conclusion: null })] },
    });
    expect(await (await boot(queued)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
    const noJobs = seeded('dirty', { runs: [ghRun({ id: 3, created: 100, started: null })] });
    expect(await (await boot(noJobs)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
    const hidden = seeded('dirty', {
      runs: [ghRun({ id: 1, created: 0, started: 1, updated: 30 }), ghRun({ id: 2, created: 100, started: null })],
      jobs: {
        1: [ghJob({ id: 10, name: 'unit', start: 10, end: 20 })],
        2: [ghJob({ id: 20, name: 'unit', status: 'queued', conclusion: null })],
      },
    });
    const read = await (await boot(hidden)).ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read).toMatchObject({ pull: { seen: true } });
    expect(read.kind === 'read' && read.checks.map(check => [check.name, check.status])).toEqual([['unit', 'queued']]);
  });

  test('seen is false only for a complete read that found no run of any kind on the head', async () => {
    expect(await (await boot(seeded('dirty', { runs: [] }))).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({
      pull: { seen: false },
    });
  });

  test('a GitHub Actions check run is seen too, even when the workflow run list names nothing', async () => {
    const actions = seeded('dirty', {
      runs: [],
      checks: [ghCheck({ id: 5, name: 'unit', app: 'github-actions', status: 'queued', conclusion: null })],
    });
    expect(await (await boot(actions)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
    const onlyListed = seeded('dirty', { runs: [ghRun({ id: 3, created: 100, started: null })], checks: [] });
    expect(await (await boot(onlyListed)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
  });

  test('a check run of another CI is seen whether it began or is still waiting', async () => {
    const began = seeded('dirty', { runs: [], checks: [ghCheck({ id: 5, name: 'ext', start: 3, end: 9 })] });
    const waiting = seeded('dirty', {
      runs: [],
      checks: [ghCheck({ id: 5, name: 'ext', status: 'queued', conclusion: null })],
    });
    expect(await (await boot(began)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
    expect(await (await boot(waiting)).ciRuns(PROJECT, REPO, { pr: 7 })).toMatchObject({ pull: { seen: true } });
  });
});
