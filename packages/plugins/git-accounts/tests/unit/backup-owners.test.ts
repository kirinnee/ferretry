/**
 * Owner Q6: ONE backup per account/org, and nothing of another owner's lands in it. A project that spans owners is written
 * into each owner's backup as a view holding only the repositories (and the account link) that belong there.
 */
import { describe, expect, test } from 'bun:test';
import { backupDocument, backupYaml } from '../../daemon/features/backup/files.ts';
import { projectViews } from '../../daemon/features/backup/owners.ts';
import { account, HOME, PROJECT_A, PROJECT_B, project, world } from '../support/backup-world.ts';

const PERSONAL = 'github-4242' as never;
const WORK = account('work-login', 'github-9');
const HELLO = 'projects/hello-world-11111111.yaml';

/** `~/code`: repo a is personal (the default account), repo b is the company's, acted for by the work account. */
const mixed = () =>
  project({
    accounts: ['github-4242', 'github-9'],
    repos: [
      { path: 'a', remote: 'https://github.com/octo-fake/a', provider: 'github' },
      { path: 'b', remote: 'https://github.com/acme/b', provider: 'github', account: 'github-9' },
    ],
  });

describe('a project that spans owners is cut down per owner', () => {
  test('the personal account’s backup holds the personal repo and its own account link, never the work repo or account', async () => {
    const w = world({ projects: [mixed()], accounts: [account(), WORK] });
    await w.service.setEnabled(PERSONAL, 'octo-fake', true);
    const text = w.github.file('octo-fake', HELLO) ?? '';
    expect(text).toContain('octo-fake/a');
    expect(text).not.toContain('acme');
    expect(text).not.toContain('github-9');
    expect(text).not.toContain('work-login');
    expect(text).toContain('github-4242');
  });

  test('the work account’s backup holds only the work repo and the work account link', async () => {
    const w = world({ projects: [mixed()], accounts: [account(), WORK] });
    await w.service.setEnabled('github-9' as never, 'acme', true);
    const text = w.github.file('acme', HELLO) ?? '';
    expect(text).toContain('acme/b');
    expect(text).not.toContain('octo-fake');
    expect(text).not.toContain('github-4242');
    expect(text).toContain('github-9');
    // The personal login's repository is never made for the work account.
    expect(w.github.paths('octo-fake')).toEqual([]);
  });

  test('when the org refuses its repository, nothing of its repos sits in the personal one (the org stays off)', async () => {
    const w = world({ projects: [mixed()], accounts: [account(), WORK] });
    w.github.creation.set('acme', 403);
    const refused = await w.service.setEnabled('github-9' as never, 'acme', true);
    expect(refused.target.enabled).toBe(false);
    await w.service.setEnabled(PERSONAL, 'octo-fake', true);
    expect(w.github.file('octo-fake', HELLO)).not.toContain('acme/b');
  });

  test('ONE account whose project has a personal repo and an org repo: each owner’s file holds only its own repo', async () => {
    const one = project({
      accounts: ['github-4242'],
      repos: [
        { path: 'a', remote: 'https://github.com/octo-fake/a', provider: 'github' },
        { path: 'b', remote: 'https://github.com/acme/b', provider: 'github' },
      ],
    });
    const w = world({ projects: [one] });
    await w.service.setEnabled(PERSONAL, 'octo-fake', true);
    await w.service.setEnabled(PERSONAL, 'acme', true);
    const personal = w.github.file('octo-fake', HELLO) ?? '';
    const org = w.github.file('acme', HELLO) ?? '';
    expect(personal).toContain('octo-fake/a');
    expect(personal).not.toContain('acme/b');
    expect(org).toContain('acme/b');
    expect(org).not.toContain('octo-fake/a');
  });
});

describe('what goes under which owner', () => {
  const views = (p: ReturnType<typeof project>) =>
    [...projectViews(p, account())].map(([key, view]) => [key, view.project.repos?.map(r => r.path) ?? []]);

  test('a repo with no GitHub owner follows the project’s only owner', () => {
    const p = project({
      repos: [
        { path: 'a', remote: 'https://github.com/acme/a', provider: 'github' },
        { path: 'local', provider: 'github' },
      ],
    });
    expect(views(p)).toEqual([['acme', ['a', 'local']]]);
  });

  test('with several owners a repo that has none is ambiguous and is kept under none of them', () => {
    const p = project({
      repos: [
        { path: 'a', remote: 'https://github.com/acme/a', provider: 'github' },
        { path: 'b', remote: 'https://github.com/octo-fake/b', provider: 'github' },
        { path: 'local', provider: 'github' },
      ],
    });
    expect(views(p)).toEqual([
      ['acme', ['a']],
      ['octo-fake', ['b']],
    ]);
  });

  test('a repo acted for by another account is not this account’s', () => {
    const p = project({
      repos: [{ path: 'b', remote: 'https://github.com/acme/b', provider: 'github', account: 'github-9' }],
    });
    // Linked to the account by `accounts`, but its only repo is the other account’s: it sits under the login with no repo.
    expect(views(p)).toEqual([['octo-fake', []]]);
  });

  test('extra repositories (no owner) are kept only when the project sits under one owner', () => {
    const extra = [
      { path: `${HOME}/elsewhere`, commonDirectory: `${HOME}/elsewhere/.git`, addedAt: '2026-11-02T10:00:00.000Z' },
    ] as never;
    const one = project({ extraRepos: extra });
    expect([...projectViews(one, account())][0]?.[1].project.extraRepos).toEqual(extra);
    const two = project({
      extraRepos: extra,
      repos: [
        { path: 'a', remote: 'https://github.com/acme/a', provider: 'github' },
        { path: 'b', remote: 'https://github.com/octo-fake/b', provider: 'github' },
      ],
    });
    for (const [, view] of projectViews(two, account())) expect(view.project.extraRepos).toBeUndefined();
  });

  test('the document an owner’s view becomes carries only that owner’s repo remote', () => {
    const view = projectViews(mixed(), account()).get('octo-fake')?.project;
    expect(view).toBeDefined();
    const text = backupYaml(backupDocument(view as never, undefined, HOME));
    expect(text).not.toContain('acme');
  });
});

describe('a switch does not drop another owner’s pending write', () => {
  test('turning on a second owner leaves the first owner’s debounced change scheduled', async () => {
    const two = project({
      repos: [
        { path: 'a', remote: 'https://github.com/octo-fake/a', provider: 'github' },
        { path: 'b', remote: 'https://github.com/acme/b', provider: 'github' },
      ],
    });
    const w = world({ projects: [two] });
    await w.service.setEnabled(PERSONAL, 'octo-fake', true);
    w.projects[0] = { ...two, name: 'Renamed' };
    w.service.changed();
    expect(w.pending()).toBe(1);
    await w.service.setEnabled(PERSONAL, 'acme', true);
    expect(w.pending()).toBeGreaterThanOrEqual(1);
    await w.advance(60_000);
    expect(w.github.file('octo-fake', 'projects/renamed-11111111.yaml')).toContain('Renamed');
  });
});

describe('creating the repository', () => {
  test('a server error or an expired token is tried again later and the switch stays on', async () => {
    for (const status of [500, 502, 401]) {
      const w = world();
      w.github.creation.set('@user', status);
      const answer = await w.service.setEnabled(PERSONAL, 'octo-fake', true);
      expect(answer.target.enabled).toBe(true);
      expect(answer.target.refused).toBeUndefined();
      expect(w.pending()).toBe(1);
    }
  });
});

describe('restoring never rewrites a project that is already here', () => {
  test('a project on this machine is skipped, its accounts untouched', async () => {
    const w = world({ projects: [project({ path: `${HOME}/work/hello` })], folders: [`${HOME}/work/hello`] });
    w.github.seed('octo-fake', {
      '.ferretry-backup': 'x',
      [`projects/hello-${PROJECT_A.slice(0, 8)}.yaml`]: backupYaml(
        backupDocument(project({ id: PROJECT_B, name: 'Hello', path: `${HOME}/work/hello` }), undefined, HOME),
      ),
    });
    const answer = await w.service.restore(PERSONAL, 'octo-fake', [PROJECT_B]);
    expect(answer.restored).toEqual([]);
    expect(answer.skipped.map(each => each.reason)).toEqual(['already on this machine']);
    expect(w.registered).toEqual([]);
    expect(w.linked.size).toBe(0);
  });

  test('says each registration and account link as it happens, by the id the project has here', async () => {
    const w = world({ projects: [], folders: [`${HOME}/work/hello`] });
    w.github.seed('octo-fake', {
      '.ferretry-backup': 'x',
      [`projects/hello-${PROJECT_A.slice(0, 8)}.yaml`]: backupYaml(backupDocument(project(), undefined, HOME)),
    });
    const said: string[] = [];
    await w.service.restore(PERSONAL, 'octo-fake', [PROJECT_A], {
      registered: async id => void said.push(`registered ${id}`),
      accountsChanged: async id => void said.push(`accounts ${id}`),
    });
    const here = w.projects[0]?.id;
    expect(said).toEqual([`registered ${here}`, `accounts ${here}`]);
  });
});
