import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientProjectGateway } from '../../../cli/lib/gateway.ts';

const RECORD = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'nitroso',
  path: '/work/nitroso',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
};

const gatewayAnswering = (answer: unknown) =>
  new ClientProjectGateway({ call: () => Promise.resolve(answer) } as unknown as PluginClient);

describe('fy project add (the CLI gateway)', () => {
  it('accepts the registration answer that names the projects the folder contains (B5-19 S2)', async () => {
    const contains = [{ id: '22222222-2222-4222-8222-222222222222', name: 'zinc' }];
    const answer = await gatewayAnswering({ ...RECORD, contains }).register({
      kind: 'existing-folder',
      path: '/work/nitroso',
    });
    expect(String(answer.id)).toBe(RECORD.id);
    expect((answer as { contains?: unknown }).contains).toEqual(contains);
  });

  it('still accepts a registration answer without `contains`', async () => {
    const answer = await gatewayAnswering(RECORD).register({ kind: 'existing-folder', path: '/work/nitroso' });
    expect(answer.name).toBe('nitroso');
  });
});

describe('fy project move (the CLI gateway)', () => {
  it('posts the folder to the project and answers the record', async () => {
    const calls: { route: string; init?: unknown }[] = [];
    const gateway = new ClientProjectGateway({
      call: (route: string, init?: unknown) => {
        calls.push({ route, init });
        return Promise.resolve({ ...RECORD, path: '/moved/nitroso' });
      },
    } as unknown as PluginClient);
    const answer = await gateway.move(RECORD.id, { folder: '/moved/nitroso' });
    expect(answer.path).toBe('/moved/nitroso');
    expect(calls).toEqual([
      { route: 'POST /v1/projects/:id/move', init: { params: { id: RECORD.id }, body: { folder: '/moved/nitroso' } } },
    ]);
  });

  it('answers how the linked worktrees fared, and sends the person’s yes to a different repository', async () => {
    const calls: { route: string; init?: unknown }[] = [];
    const gateway = new ClientProjectGateway({
      call: (route: string, init?: unknown) => {
        calls.push({ route, init });
        return Promise.resolve({ ...RECORD, path: '/moved/nitroso', worktrees: { repaired: 2, left: 1 } });
      },
    } as unknown as PluginClient);
    const answer = await gateway.move(RECORD.id, { folder: '/moved/nitroso', confirmDifferent: true });
    expect(answer.worktrees).toEqual({ repaired: 2, left: 1 });
    expect(calls[0]?.init).toEqual({
      params: { id: RECORD.id },
      body: { folder: '/moved/nitroso', confirmDifferent: true },
    });
  });

  it('refuses a relative folder before calling the daemon', async () => {
    const gateway = gatewayAnswering(RECORD);
    await expect(gateway.move(RECORD.id, { folder: 'moved' })).rejects.toThrow();
  });
});

describe('the other project routes (the CLI gateway)', () => {
  const recording = (answer: unknown) => {
    const calls: { route: string; init?: unknown }[] = [];
    const gateway = new ClientProjectGateway({
      call: (route: string, init?: unknown) => {
        calls.push({ route, init });
        return Promise.resolve(answer);
      },
    } as unknown as PluginClient);
    return { calls, gateway };
  };
  const ARCHIVED = { ...RECORD, archivedAt: '2026-12-17T10:00:00.000Z' };

  it('lists the projects', async () => {
    const { calls, gateway } = recording([RECORD]);
    const answer = await gateway.projects();
    expect(answer.map(project => project.name)).toEqual(['nitroso']);
    expect(calls).toEqual([{ route: 'GET /v1/projects', init: undefined }]);
  });

  it('archives a project and answers the record', async () => {
    const { calls, gateway } = recording(ARCHIVED);
    const answer = await gateway.archive(RECORD.id);
    expect(String(answer.archivedAt)).toBe(ARCHIVED.archivedAt);
    expect(calls).toEqual([{ route: 'POST /v1/projects/:id/archive', init: { params: { id: RECORD.id } } }]);
  });

  it('brings an archived project back', async () => {
    const { calls, gateway } = recording(RECORD);
    const answer = await gateway.unarchive(RECORD.id);
    expect(answer.archivedAt).toBeUndefined();
    expect(calls).toEqual([{ route: 'POST /v1/projects/:id/unarchive', init: { params: { id: RECORD.id } } }]);
  });

  it('refuses an archive answer that is not a project record', async () => {
    const { gateway } = recording({ nope: true });
    await expect(gateway.archive(RECORD.id)).rejects.toThrow();
    await expect(gateway.unarchive(RECORD.id)).rejects.toThrow();
  });
});
