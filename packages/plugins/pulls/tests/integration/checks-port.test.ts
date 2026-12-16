/**
 * E8 at the daemon tier: the REAL `pulls` port (`checksOn`, `requiredChecks`) booted in the test host over the fake
 * GitHub's recorded `gh api` answers. What the judge reads comes out of the port exactly as the round engine will ask it.
 */
import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { PullsPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const REPO = { owner: 'octo', name: 'widgets' } as const;
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

const project = {
  id: P1,
  name: 'widgets',
  path: '/work/widgets',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/octo/widgets' }],
};

async function boot() {
  const github = new FakeGithub();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [], find: async (id: string) => (id === P1 ? project : undefined) },
    },
  });
  return { github, port: host.provided(PullsPort) };
}

const check = (id: number, name: string, status: string, conclusion: string | null) => ({
  id,
  name,
  status,
  conclusion,
  app: { slug: 'github-actions' },
});

describe('the `pulls` port: checksOn and requiredChecks', () => {
  test('checksOn answers one latest result per name on the commit, and the head sha is lower-cased', async () => {
    const { github, port } = await boot();
    github.set(`/repos/octo/widgets/commits/${SHA}/check-runs?per_page=100`, {
      check_runs: [check(1, 'unit', 'completed', 'failure'), check(2, 'unit', 'completed', 'success')],
    });
    github.set(`/repos/octo/widgets/commits/${SHA}/status?per_page=100`, { statuses: [] });
    github.set(`/repos/octo/widgets/commits/${SHA}/check-suites?per_page=100`, {
      check_suites: [{ id: 1, status: 'completed', conclusion: 'success' }],
    });
    expect(await port.checksOn(P1, REPO, SHA.toUpperCase())).toEqual({
      kind: 'read',
      checks: [{ name: 'unit', sha: SHA, status: 'pass' }],
    });
  });

  test('requiredChecks reads branch protection through the git-accounts seam', async () => {
    const { github, port } = await boot();
    github.set('/repos/octo/widgets/branches/main/protection/required_status_checks', {
      contexts: ['unit', 'lint'],
    });
    expect(await port.requiredChecks(P1, REPO, 'main')).toEqual({ kind: 'required', names: ['lint', 'unit'] });
    expect(github.seen.at(-1)).toMatchObject({
      method: 'GET',
      path: '/repos/octo/widgets/branches/main/protection/required_status_checks',
    });
    // GitHub's own "not protected" is unprotected; a plain 404 (a branch this account cannot see) is unreadable.
    github.fail('/repos/octo/widgets/branches/free/protection/required_status_checks', 404, {}, 'Branch not protected');
    expect(await port.requiredChecks(P1, REPO, 'free')).toEqual({ kind: 'unprotected' });
    expect((await port.requiredChecks(P1, REPO, 'other')).kind).toBe('unreadable');
    // A server error is unknown, not unprotected.
    github.fail('/repos/octo/widgets/branches/blip/protection/required_status_checks', 502);
    expect((await port.requiredChecks(P1, REPO, 'blip')).kind).toBe('unknown');
  });

  test('a project that cannot be resolved, a repository it does not hold or an unusable commit is unknown and asks GitHub nothing', async () => {
    const { github, port } = await boot();
    expect((await port.checksOn('22222222-2222-4222-8222-222222222222', REPO, SHA)).kind).toBe('unknown');
    expect((await port.requiredChecks('22222222-2222-4222-8222-222222222222', REPO, 'main')).kind).toBe('unknown');
    expect((await port.checksOn(P1, { owner: 'octo', name: 'other' }, SHA)).kind).toBe('unknown');
    expect((await port.requiredChecks(P1, { owner: 'octo', name: 'other' }, 'main')).kind).toBe('unknown');
    expect((await port.checksOn(P1, REPO, 'not a sha')).kind).toBe('unknown');
    // A short sha is not the head the judge reads.
    expect((await port.checksOn(P1, REPO, SHA.slice(0, 7))).kind).toBe('unknown');
    expect(github.seen).toEqual([]);
  });

  test('a read that does not answer is unknown for the judge, never a throw or a partial read', async () => {
    const { github, port } = await boot();
    github.set(`/repos/octo/widgets/commits/${SHA}/check-runs?per_page=100`, { check_runs: [] });
    github.fail(`/repos/octo/widgets/commits/${SHA}/status?per_page=100`, 500);
    expect((await port.checksOn(P1, REPO, SHA)).kind).toBe('unknown');
  });

  test('a protection body with neither list is unknown through the port too', async () => {
    const { github, port } = await boot();
    github.set('/repos/octo/widgets/branches/main/protection/required_status_checks', { strict: true });
    expect((await port.requiredChecks(P1, REPO, 'main')).kind).toBe('unknown');
  });
});
