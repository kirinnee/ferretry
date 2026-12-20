import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { accountForFolder } from '../../daemon/lib/account-for-folder.ts';

const AT = '2026-12-19T00:00:00.000Z' as ProjectInfo['createdAt'];
const HOME = '/home/me';

const project = (id: string, path: string, rest: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectInfo['id'],
  path,
  name: id,
  source: 'existing-folder',
  createdAt: AT,
  ...rest,
});
/** The confirmed home project: its own repository is the home folder's, and its scan lists `x`. */
const home = (rest: Partial<ProjectInfo> = {}) =>
  project('home', HOME, {
    accounts: ['github-1'],
    git: { commonDirectory: `${HOME}/.git` },
    repos: [{ path: 'x' }],
    ...rest,
  });
const extra = { path: `${HOME}/x`, commonDirectory: `${HOME}/x/.git`, addedAt: AT };
/** Every folder asked about is a checkout of the repository `${HOME}/x`. */
const ofX = async () => `${HOME}/x/.git`;
const ask = (projects: readonly ProjectInfo[]) => accountForFolder(`${HOME}/x`, projects, () => true, ofX);

describe('a project that holds the repository beats a project whose scan merely lists it', () => {
  test('ADD: the project that was given the repository gets ITS account, not ambiguity with the home scan', async () => {
    const recipient = project('recipient', '/srv/mover', { accounts: ['github-2'], extraRepos: [extra] });
    expect(await ask([home(), recipient])).toMatchObject({ project: 'recipient', account: 'github-2' });
    // Even when both projects name the same account, the answer is the holder's.
    expect(await ask([home(), { ...recipient, accounts: ['github-1'] }])).toMatchObject({ project: 'recipient' });
  });

  test('MOVE: the project whose own repository it is gets ITS account', async () => {
    const mover = project('mover', `${HOME}/x`, { accounts: ['github-2'], git: { commonDirectory: `${HOME}/x/.git` } });
    expect(await ask([home(), mover])).toMatchObject({ project: 'mover', account: 'github-2' });
  });

  test('a holder with NO account leaves the folder without one: the enclosing project is never its answer', async () => {
    const bare = project('bare', '/srv/mover', { extraRepos: [extra] });
    expect(await ask([home(), bare])).toBeUndefined();
    const moved = project('bare', `${HOME}/x`, { git: { commonDirectory: `${HOME}/x/.git` } });
    expect(await ask([home(), moved])).toBeUndefined();
  });

  test('a repository only the home project’s scan knows still gets the home project’s account', async () => {
    expect(await ask([home(), project('other', '/srv/other', { accounts: ['github-2'] })])).toMatchObject({
      project: 'home',
      account: 'github-1',
    });
  });

  test('real ambiguity still answers no account: two holders, or scan rows of two projects', async () => {
    const one = project('one', '/srv/one', { accounts: ['github-2'], extraRepos: [extra] });
    const two = project('two', '/srv/two', { accounts: ['github-3'], extraRepos: [extra] });
    expect(await ask([home(), one, two])).toBeUndefined();
    const listed = (id: string, account: string) =>
      project(id, `${HOME}/${id}`, {
        accounts: [account],
        repos: [{ path: 'x', commonDirectories: [`${HOME}/x/.git`] }],
      });
    expect(await ask([listed('a', 'github-2'), listed('b', 'github-3')])).toBeUndefined();
  });
});
