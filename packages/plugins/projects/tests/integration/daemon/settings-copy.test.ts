import { describe, expect, test } from 'bun:test';
import { owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const ALPHA = '11111111-1111-4111-8111-111111111111';
const project = (id: string, path: string): ProjectInfo => ({
  id: id as ProjectInfo['id'],
  name: path.slice(1),
  path,
  source: 'existing-folder',
  createdAt: '2026-12-12T09:00:00.000Z' as ProjectInfo['createdAt'],
});

const start = async () => {
  const host = await testHost({ plugins: [implementProjects(fakeMachine(['/work/alpha']))] });
  host
    .state('projects')
    .files.set('projects.json', JSON.stringify({ format: 1, projects: [project(ALPHA, '/work/alpha')] }));
  return host;
};

const FILE = { collection: 'projects', text: 'consent:\n  merge: ask\n' };

describe('/v1/projects/:id/settings-proposal', () => {
  test('holds what another machine sent, reads it back, and discards it', async () => {
    const host = await start();
    const url = `/v1/projects/${ALPHA}/settings-proposal`;

    expect((await host.request('GET', url, { as: owner() })).status).toBe(200);
    const put = await host.request('PUT', url, { as: owner(), body: { from: 'laptop', files: [FILE] } });
    expect(put.status).toBe(200);

    const read = await host.request('GET', url, { as: owner() });
    expect((read.json() as { proposal: { from: string; files: unknown[] } }).proposal).toMatchObject({
      from: 'laptop',
    });

    const reviewed = (read.json() as { proposal: { revision: string } }).proposal.revision;
    // The owner reviewed an older revision: it answers the held one and drops nothing.
    const stale = await host.request('DELETE', url, {
      as: owner(),
      query: { revision: '00000000-0000-4000-8000-000000000000' },
    });
    expect(stale.status).toBe(200);
    expect((stale.json() as { proposal: { from: string } | null }).proposal?.from).toBe('laptop');
    expect((await host.request('DELETE', url, { as: owner() })).status).toBe(400);
    expect((await host.request('GET', url, { as: owner() })).json()).toMatchObject({ proposal: { from: 'laptop' } });

    expect((await host.request('DELETE', url, { as: owner(), query: { revision: reviewed } })).status).toBe(200);
    expect((await host.request('GET', url, { as: owner() })).json()).toEqual({ proposal: null });
  });

  test('refuses a file that may hold a credential, and holds nothing', async () => {
    const host = await start();
    const url = `/v1/projects/${ALPHA}/settings-proposal`;
    const leaky = { collection: 'loop-projects', text: 'review:\n  token: ghp_0123456789abcdef0123456789abcdef0123\n' };

    const put = await host.request('PUT', url, { as: owner(), body: { from: 'laptop', files: [leaky] } });

    expect(put.status).toBe(422);
    expect(JSON.stringify(put.json())).not.toContain('ghp_');
    expect((await host.request('GET', url, { as: owner() })).json()).toEqual({ proposal: null });
  });

  test('is a 404 for a project nobody registered, and removing a project drops what was held for it', async () => {
    const host = await start();
    const url = `/v1/projects/${ALPHA}/settings-proposal`;
    expect(
      (
        await host.request('PUT', '/v1/projects/99999999-9999-4999-8999-999999999999/settings-proposal', {
          as: owner(),
          body: { from: 'x', files: [FILE] },
        })
      ).status,
    ).toBe(404);

    await host.request('PUT', url, { as: owner(), body: { from: 'laptop', files: [FILE] } });
    expect((await host.request('DELETE', `/v1/projects/${ALPHA}`, { as: owner() })).status).toBe(200);
    const held = JSON.parse(host.state('projects').files.get('settings-proposals.json') ?? '{"proposals":[]}') as {
      proposals: unknown[];
    };
    expect(held.proposals).toEqual([]);
  });
});
