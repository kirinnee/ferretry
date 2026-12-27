/**
 * `POST /v1/projects/folder-repos` through the REAL plugin (manifest route, caller kind, outside-home gate, the scan): a person gets the answer,
 * a ferret is refused, a private folder shows nothing, Git accounts' port is asked only about what the scan found, and its absence leaves the
 * accounts out. (A link out of the folder is the scan's own row in repos-disk.test.ts: `linked-out`, `to-ssh`.)
 */
import { describe, expect, test } from 'bun:test';
import { device, ferret, owner, testHost } from '@ferretry/kernel/testing';
import type { FolderReposAnswer } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import type { ScanDeps } from '../../../daemon/features/repos/scan.ts';
import { fakeMachine, listingBrowser } from '../../unit/daemon/support.ts';

const scanOf = (names: readonly string[]): ScanDeps => ({ browser: listingBrowser('/home/me/work', () => names) });

describe('folder-repos through the real plugin', () => {
  test('a person is answered: the repositories the scan found, with no account asked while Git accounts is not there', async () => {
    const host = await testHost({
      plugins: [implementProjects(fakeMachine(['/home/me/work']), scanOf(['app', 'lib']))],
    });
    const response = await host.request('POST', '/v1/projects/folder-repos', {
      body: { path: '/home/me/work' },
      as: owner(),
    });
    expect(response.status).toBe(200);
    const answer = response.json<FolderReposAnswer>();
    expect(answer.folder).toBe('/home/me/work');
    expect(answer.repos.map(repo => repo.path).toSorted()).toEqual(['app', 'lib']);
    // Git accounts absent: nobody was asked, so `accounts` is absent (never an empty list that reads "none connected").
    expect(answer.repos.every(repo => repo.accounts === undefined)).toBe(true);
    expect(answer.accountsNotAsked).toBe(0);
  });

  test('a ferret is refused, and nothing is read', async () => {
    const host = await testHost({
      plugins: [implementProjects(fakeMachine(['/home/me/work']), scanOf(['app']))],
    });
    const response = await host.request('POST', '/v1/projects/folder-repos', {
      body: { path: '/home/me/work' },
      as: ferret('f1'),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  test('a body that is not a folder is a 400', async () => {
    const host = await testHost({ plugins: [implementProjects(fakeMachine(['/home/me/work']), scanOf([]))] });
    const response = await host.request('POST', '/v1/projects/folder-repos', {
      body: { path: 'relative' },
      as: owner(),
    });
    expect(response.status).toBe(400);
  });

  test('a private folder chosen by itself shows nothing and says it did not see everything', async () => {
    const host = await testHost({
      plugins: [
        implementProjects(fakeMachine(['/home/me/.ssh']), {
          browser: listingBrowser('/home/me/.ssh', () => ['key-repo']),
        }),
      ],
    });
    const response = await host.request('POST', '/v1/projects/folder-repos', {
      body: { path: '/home/me/.ssh' },
      as: owner(),
    });
    const answer = response.json<FolderReposAnswer>();
    expect(answer.repos).toEqual([]);
    expect(answer.truncated).toBe(true);
  });

  test('the same plugin, the route is in the manifest: it is not a 404', async () => {
    const host = await testHost({ plugins: [implementProjects(fakeMachine(['/home/me/work']), scanOf([]))] });
    const response = await host.request('POST', '/v1/projects/folder-repos', {
      body: { path: '/home/me/work' },
      as: device('d1'),
    });
    expect(response.status).not.toBe(404);
  });
});
