/**
 * Whether a pull request conflicts with its base, said by `ciRuns` for Warden's CI waits (case 11): the same pull request
 * answer that names the head carries it, so nothing more is asked of GitHub.
 */
import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { PullsPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';
import { SHA, T0, ghRun, seedCi } from '../fixtures/fake-github/ci.ts';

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

/** A head with one run that ran, whose pull request answer says `state`. */
function seeded(state: string | undefined) {
  const github = new FakeGithub();
  seedCi(github, { pr: 7, branch: 'main', runs: [ghRun({ id: 1, created: 0, started: 1, updated: 30 })] });
  github.set(`${BASE}/pulls/7`, {
    number: 7,
    head: { sha: SHA },
    ...(state === undefined ? {} : { mergeable_state: state }),
  });
  return github;
}

describe('ciRuns says when the pull request conflicts with its base', () => {
  test('a pull request GitHub calls dirty reads with conflicts set', async () => {
    const read = await (await boot(seeded('dirty'))).ciRuns(PROJECT, REPO, { pr: 7 });
    expect(read).toMatchObject({ kind: 'read', sha: SHA, conflicts: true });
  });

  test('any other state, or none, leaves it out (never false)', async () => {
    for (const state of ['clean', 'blocked', 'behind', 'unknown', undefined]) {
      const read = await (await boot(seeded(state))).ciRuns(PROJECT, REPO, { pr: 7 });
      expect(read.kind).toBe('read');
      expect(read).not.toHaveProperty('conflicts');
    }
  });

  test('a branch head and a commit id never say it', async () => {
    const port = await boot(seeded('dirty'));
    expect(await port.ciRuns(PROJECT, REPO, { branch: 'main' })).not.toHaveProperty('conflicts');
    expect(await port.ciRuns(PROJECT, REPO, { sha: SHA })).not.toHaveProperty('conflicts');
  });
});
