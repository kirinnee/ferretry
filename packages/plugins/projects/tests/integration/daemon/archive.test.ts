import { describe, expect, test } from 'bun:test';
import { device, ferret, owner, testHost } from '@ferretry/kernel/testing';
import { PROJECTS_STATE, type ProjectInfo } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const start = async () => await testHost({ plugins: [implementProjects(fakeMachine(['/work/alpha', '/work/beta']))] });

const register = async (host: Awaited<ReturnType<typeof start>>, path = '/work/alpha') =>
  (
    await host.request('POST', '/v1/projects', { body: { kind: 'existing-folder', path }, as: owner() })
  ).json<ProjectInfo>();

describe('archiving a project over the API', () => {
  test('is a person’s act: a ferret is refused, the owner archives and unarchives, and the record carries the stamp', async () => {
    const host = await start();
    const record = await register(host);

    expect((await host.request('POST', `/v1/projects/${record.id}/archive`, { as: ferret('f1') })).status).toBe(403);
    const archived = await host.request('POST', `/v1/projects/${record.id}/archive`, { as: owner() });
    expect(archived.status).toBe(200);
    expect(archived.json<ProjectInfo>().archivedAt).toBeString();
    const listed = (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>();
    expect(listed[0]?.archivedAt).toBe(archived.json<ProjectInfo>().archivedAt);

    const back = await host.request('POST', `/v1/projects/${record.id}/unarchive`, { as: owner() });
    expect(back.status).toBe(200);
    expect(back.json<ProjectInfo>().archivedAt).toBeUndefined();
    expect((await host.request('POST', '/v1/projects/not-an-id/archive', { as: owner() })).status).toBe(400);
    expect(
      (await host.request('POST', '/v1/projects/00000000-0000-4000-8000-0000000000ff/archive', { as: owner() })).status,
    ).toBe(404);
  });
});

describe('a deleted project over the API', () => {
  test('leaves a tombstone, answers "gone" (410) on every route about its id, and an id never held stays 404', async () => {
    const host = await start();
    const record = await register(host);
    await host.request('DELETE', `/v1/projects/${record.id}`, { as: owner() });

    const stored = JSON.parse(host.state('projects').raw(PROJECTS_STATE) as string);
    expect(stored.tombstones).toMatchObject([{ id: record.id, name: 'alpha', folder: '/work/alpha' }]);

    const gone = await host.request('GET', `/v1/projects/${record.id}/folder`, { as: owner() });
    expect(gone.status).toBe(410);
    expect(gone.json<{ code: string; error: string }>()).toMatchObject({ code: 'gone' });
    expect(gone.json<{ error: string }>().error).toContain('alpha');
    for (const [method, suffix, body] of [
      ['PATCH', '', { name: 'x' }],
      ['POST', '/archive', undefined],
      ['POST', '/unarchive', undefined],
      ['GET', '/removal', undefined],
      ['DELETE', '', undefined],
    ] as const)
      expect((await host.request(method, `/v1/projects/${record.id}${suffix}`, { as: owner(), body })).status).toBe(
        410,
      );
    expect(
      (await host.request('GET', '/v1/projects/00000000-0000-4000-8000-0000000000ff/folder', { as: owner() })).status,
    ).toBe(404);
  });

  test('adding the old folder again asks; bringing the board back reuses the id and spends the tombstone', async () => {
    const host = await start();
    const record = await register(host);
    await host.request('DELETE', `/v1/projects/${record.id}`, { as: owner() });
    const body = { kind: 'existing-folder', path: '/work/alpha' };

    const asked = await host.request('POST', '/v1/projects', { body, as: owner() });
    expect(asked.status).toBe(409);
    expect(asked.json<{ code: string; tombstone: { id: string; name: string } }>()).toMatchObject({
      code: 'tombstone_match',
      tombstone: { id: record.id, name: 'alpha' },
    });
    expect((await host.request('GET', '/v1/projects', { as: owner() })).json()).toEqual([]);

    const back = await host.request('POST', '/v1/projects', { body: { ...body, restore: record.id }, as: owner() });
    expect(back.status).toBe(200);
    expect(back.json<ProjectInfo>().id).toBe(record.id);
    expect(JSON.parse(host.state('projects').raw(PROJECTS_STATE) as string).tombstones).toBeUndefined();
    expect((await host.request('GET', `/v1/projects/${record.id}/folder`, { as: owner() })).status).toBe(200);
  });

  test('a deleted id sent for another folder is refused (422) and the board stays where it was', async () => {
    const host = await start();
    const record = await register(host);
    await host.request('DELETE', `/v1/projects/${record.id}`, { as: owner() });
    const refused = await host.request('POST', '/v1/projects', {
      body: { kind: 'existing-folder', path: '/work/beta', restore: record.id },
      as: owner(),
    });
    expect(refused.status).toBe(422);
    expect((await host.request('GET', '/v1/projects', { as: owner() })).json()).toEqual([]);
    expect((await host.request('GET', `/v1/projects/${record.id}/folder`, { as: owner() })).status).toBe(410);
  });

  test('starting fresh makes a new id and the old one stays gone', async () => {
    const host = await start();
    const record = await register(host);
    await host.request('DELETE', `/v1/projects/${record.id}`, { as: owner() });
    const fresh = await host.request('POST', '/v1/projects', {
      body: { kind: 'existing-folder', path: '/work/alpha', restore: 'fresh' },
      as: owner(),
    });
    expect(fresh.json<ProjectInfo>().id).not.toBe(record.id);
    expect((await host.request('GET', `/v1/projects/${record.id}/folder`, { as: device('d1') })).status).toBe(410);
  });
});
