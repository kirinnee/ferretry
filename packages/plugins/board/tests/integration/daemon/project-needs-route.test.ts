import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { PROJECTS_KNOWN_MS } from '../../../daemon/project-needs-wiring.ts';
import { as, boot } from './harness.ts';

/**
 * `GET /v1/board/projects/:projectId/needs` through the real route (the grant it asks is proved against Gate's own
 * admission in `core/gate/tests/unit/daemon/board-needs-fleet-use.test.ts`): which project it answers for, what a ferret
 * is given, and what it does when it cannot count in full.
 */
const bound = (value: unknown, self: object): unknown => (typeof value === 'function' ? value.bind(self) : value);
const FOLDER = '/work/badge';

const newProject = async (options: Parameters<typeof boot>[0] = {}) => {
  const projects = fakeProjects({ folders: [FOLDER] } as never);
  const world = await boot({ ...options, uses: { projects } });
  const registered = await projects.register({ kind: 'existing-folder', path: FOLDER });
  if (!registered.ok) throw new Error(registered.error.message);
  return { ...world, projects, id: registered.value.id, needs: `/v1/board/projects/${registered.value.id}/needs` };
};

describe('GET …/needs', () => {
  test('answers a known project to the owner: its asks and tasks, kept apart', async () => {
    const { host, needs } = await newProject();

    const owner = await host.request('GET', needs, { headers: as('owner') });

    expect(owner.status).toBe(200);
    expect(owner.json()).toMatchObject({ tasks: { count: 0 }, asks: { count: 0 } });
  });

  test('counts the asks of ferrets at work in the project, which nothing ever stamped onto it', async () => {
    const { host, asks, ferrets, needs } = await newProject();
    ferrets.add({ id: ferretId('inside'), folder: `${FOLDER}/packages` });
    ferrets.add({ id: ferretId('helper'), folder: '/tmp/try', parent: ferretId('inside') });
    ferrets.add({ id: ferretId('outside'), folder: '/work/other' });
    for (const from of ['inside', 'helper', 'outside'])
      await asks
        .view(from)
        .raise(
          { kind: 'task', title: `From ${from}`, why: 'It needs a word.', raisedBy: 'agent', from },
          { requestId: from },
        );

    const owner = await host.request('GET', needs, { headers: as('owner') });

    expect(owner.json()).toMatchObject({ tasks: { count: 0 }, asks: { count: 2 } });
  });

  test('finds an ask again after its project moved, from a work tree that stayed at the same folder', async () => {
    // The work tree stands outside the project; Git names the repository it belongs to, which moves with the project.
    let common = '/work/old/.git';
    let tree: string | undefined;
    const known = fakeProjects({ folders: [FOLDER] } as never);
    const projects = {
      ...known,
      list: async () => (await known.list()).map(project => ({ ...project, git: { commonDirectory: common } })),
    };
    const registered = await projects.register({ kind: 'existing-folder', path: FOLDER });
    if (!registered.ok) throw new Error(registered.error.message);

    const { host, asks, ferrets } = await boot({
      uses: { projects },
      spawn: async (_program, args) => {
        const asked = args.includes('/trees/badge-x');
        return { exitCode: asked ? 0 : 128, stdout: asked ? `${tree ?? common}\n` : '', stderr: '' } as never;
      },
    });
    const needs = `/v1/board/projects/${registered.value.id}/needs`;
    ferrets.add({ id: ferretId('tree'), folder: '/trees/badge-x' });
    await asks
      .view('tree')
      .raise(
        { kind: 'task', title: 'From the tree', why: 'It needs a word.', raisedBy: 'agent', from: 'tree' },
        { requestId: 'tree' },
      );
    expect((await host.request('GET', needs, { headers: as('owner') })).json()).toMatchObject({ asks: { count: 1 } });

    common = '/work/new/.git';
    const moved = await host.request('GET', needs, { headers: as('owner') });

    expect(moved.json()).toMatchObject({ asks: { count: 1 } });

    // Then the work tree alone is pointed elsewhere, and back, by hand: nothing says so, and the count follows in time.
    tree = '/work/elsewhere/.git';
    await host.clock.advance(PROJECTS_KNOWN_MS);
    const away = await host.request('GET', needs, { headers: as('owner') });
    expect(away.json()).toMatchObject({ asks: { count: 0 } });
    tree = undefined;
    await host.clock.advance(PROJECTS_KNOWN_MS);
    const back = await host.request('GET', needs, { headers: as('owner') });
    expect(back.json()).toMatchObject({ asks: { count: 1 } });
  });

  test('gives a ferret the tasks alone: the asks are left out, which is not zero asks', async () => {
    const { host, needs } = await newProject();

    const ferret = await host.request('GET', needs, { headers: as('ferret:f1') });

    expect(ferret.status).toBe(200);
    expect(ferret.json<{ asks: unknown }>().asks).toBeNull();
  });

  test('answers 404 for a project the registry does not know, before anything is read', async () => {
    const { host } = await newProject();

    const unknown = await host.request('GET', '/v1/board/projects/99999999-9999-4999-8999-999999999999/needs', {
      headers: as('owner'),
    });

    expect(unknown.status).toBe(404);
  });

  test('answers 404 for a project the registry has forgotten', async () => {
    const { host, projects, id, needs } = await newProject();
    expect((await host.request('GET', needs, { headers: as('owner') })).status).toBe(200);

    await projects.remove(id);
    const forgotten = await host.request('GET', needs, { headers: as('owner') });

    expect(forgotten.status).toBe(404);
  });

  test('answers 503 with a sentence, never a partial total, when the owner’s asks cannot be read', async () => {
    const { host, needs } = await newProject({
      through: view =>
        new Proxy(view, {
          get: (target, key) =>
            key === 'find'
              ? async (query: Parameters<AsksApiV2['find']>[0]) => {
                  if (query.in === 'me') throw new Error('asks are down');
                  return await target.find(query);
                }
              : bound(Reflect.get(target, key), target),
        }),
    });

    const answer = await host.request('GET', needs, { headers: as('owner') });

    expect(answer.status).toBe(503);
    expect(answer.json<{ error?: string; message?: string }>()).toMatchObject({ code: 'needs-incomplete' });
  });
});
