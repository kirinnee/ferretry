import { describe, expect, test } from 'bun:test';
import { ferret, owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const HOME = '/home/me';

const start = async (relocate?: (from: string, to: string) => Promise<void>) => {
  const machine = fakeMachine(
    [HOME, `${HOME}/work`, `${HOME}/work/old`, `${HOME}/work/new`, `${HOME}/work/other`, `${HOME}/work/other/deep`],
    { [`${HOME}/work/old`]: `${HOME}/work/old/.git`, [`${HOME}/work/new`]: `${HOME}/work/new/.git` },
    [],
    { home: HOME },
  );
  const host = await testHost({
    plugins: [implementProjects(machine)],
    ...(relocate === undefined ? {} : { uses: { ferrets: { relocateWorktrees: relocate } } }),
  });
  const register = async (path: string, name: string) =>
    (
      await host.request('POST', '/v1/projects', {
        body: { kind: 'existing-folder', path, name },
        as: owner(),
      })
    ).json<ProjectInfo>();
  const move = async (id: string, body: unknown, as = owner()) =>
    await host.request('POST', `/v1/projects/${id}/move`, { body, as });
  const listed = async () => (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>();
  return { host, register, move, listed, machine };
};

describe('POST /v1/projects/:id/move', () => {
  test('the project keeps its id and name and points at the new folder; the list says so and the change is announced', async () => {
    const { host, register, move, listed } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');
    const before = host.published.length;

    const moved = await move(old.id, { folder: `${HOME}/work/new`, confirmDifferent: true });

    expect(moved.status).toBe(200);
    expect(moved.json<ProjectInfo>()).toMatchObject({
      id: old.id,
      name: 'Old',
      path: `${HOME}/work/new`,
      git: { commonDirectory: `${HOME}/work/new/.git` },
    });
    expect(await listed()).toMatchObject([{ id: old.id, path: `${HOME}/work/new` }]);
    // Not a new project and not a gone one: a changed one.
    expect(host.published.slice(before).map(event => event.event)).toEqual(['projects.changed']);
  });

  test('Ferretry’s own worktree records follow the folder, and a failure there never undoes the move', async () => {
    const asked: string[][] = [];
    const { register, move, listed, machine } = await start(async (from, to) => void asked.push([from, to]));
    const old = await register(`${HOME}/work/old`, 'Old');
    // The old folder is gone (it was carried to the new place), so its records follow it.
    machine.directories.delete(`${HOME}/work/old`);
    expect((await move(old.id, { folder: `${HOME}/work/new`, confirmDifferent: true })).status).toBe(200);
    expect(asked).toEqual([[`${HOME}/work/old`, `${HOME}/work/new`]]);

    const failing = await start(async () => Promise.reject(new Error('registry unreadable')));
    const other = await failing.register(`${HOME}/work/old`, 'Old');
    expect((await failing.move(other.id, { folder: `${HOME}/work/new`, confirmDifferent: true })).status).toBe(200);
    expect((await failing.listed())[0]?.path).toBe(`${HOME}/work/new`);
    expect((await listed())[0]?.path).toBe(`${HOME}/work/new`);
  });

  test('a move confirmed as a DIFFERENT repository leaves the worktree records on the old folder while it is still there', async () => {
    const asked: string[][] = [];
    const { register, move } = await start(async (from, to) => void asked.push([from, to]));
    const old = await register(`${HOME}/work/old`, 'Old');
    expect((await move(old.id, { folder: `${HOME}/work/new`, confirmDifferent: true })).status).toBe(200);
    expect(asked).toEqual([]);
  });

  test('a refusal names the project involved and moves nothing', async () => {
    const { register, move, listed } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');
    const other = await register(`${HOME}/work/other`, 'Other');

    const taken = await move(old.id, { folder: `${HOME}/work/other` });
    expect([taken.status, taken.json<{ code: string }>().code]).toEqual([422, 'repo_clash']);
    expect(taken.json<{ project: unknown }>().project).toEqual({ id: other.id, name: 'Other' });

    const inside = await move(old.id, { folder: `${HOME}/work/other/deep` });
    expect([inside.status, inside.json<{ code: string }>().code]).toEqual([422, 'inside_project']);

    const missing = await move(old.id, { folder: `${HOME}/work/nowhere` });
    expect([missing.status, missing.json<{ code: string }>().code]).toEqual([422, 'project_move_refused']);

    expect((await listed()).find(project => project.id === old.id)?.path).toBe(`${HOME}/work/old`);
  });

  test('the home folder is asked about, and a ferret can never answer it or move a project at all', async () => {
    const { register, move } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');

    const asked = await move(old.id, { folder: HOME });
    expect([asked.status, asked.json<{ code: string }>().code]).toEqual([422, 'home_folder']);
    expect((await move(old.id, { folder: HOME, confirmHome: true, confirmDifferent: true })).status).toBe(200);
    expect((await move(old.id, { folder: `${HOME}/work/new` }, ferret('f1') as never)).status).toBe(403);
  });

  test('answers how git worktree repair fared, and takes the person’s "move anyway" as a flag, never as anything else', async () => {
    const { register, move } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');
    const moved = await move(old.id, { folder: `${HOME}/work/new`, confirmDifferent: true });
    expect(moved.status).toBe(200);
    expect(moved.json<{ worktrees?: unknown }>().worktrees).toEqual({ repaired: 0, left: 0 });
    expect((await move(old.id, { folder: `${HOME}/work/old`, confirmDifferent: 'yes' })).status).toBe(400);
    const again = await move(old.id, { folder: `${HOME}/work/new` });
    expect(again.json<{ worktrees?: unknown }>().worktrees).toBeUndefined();
  });

  test('a project nobody holds is 404, and a malformed request is 400', async () => {
    const { register, move } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');
    expect((await move('00000000-0000-4000-8000-0000000000ff', { folder: `${HOME}/work/new` })).status).toBe(404);
    expect((await move(old.id, { folder: 'relative' })).status).toBe(400);
  });
});

describe('GET /v1/projects/:id/folder', () => {
  test('says whether the registered folder is still there; a ferret may not ask', async () => {
    const { host, register, machine } = await start();
    const old = await register(`${HOME}/work/old`, 'Old');
    const read = async (as = owner()) => await host.request('GET', `/v1/projects/${old.id}/folder`, { as });
    expect((await read()).json()).toEqual({ present: true });
    machine.directories.delete(`${HOME}/work/old`);
    expect((await read()).json()).toEqual({ present: false });
    expect((await read(ferret('f1') as never)).status).toBe(403);
  });
});
