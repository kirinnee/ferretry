import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { addExtraRoute } from '../../../daemon/features/repos/routes.ts';
import { moveRoute } from '../../../daemon/features/repos/move.ts';
import { fakeMachine, listingBrowser, registryOver } from './support.ts';

const HOME = '/home/me';
const nobody = { repairWorktrees: async () => ({ repaired: 0, left: 0 }) };

const call = (body: unknown, id: string): CallContext =>
  ({ request: { text: async () => JSON.stringify(body) }, params: new Map([['id', id]]) }) as unknown as CallContext;
const refused = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string };
  }
  return undefined;
};

/**
 * The confirmed home project's scan lists `x` (a repository whose own `.git` is `/home/me/x/.git`); `mover` lives elsewhere.
 * `tool` is an ordinary project whose scan lists `y`, and `/srv/wt-y` is a linked work tree of that repository.
 */
const world = async () => {
  const machine = fakeMachine(
    [HOME, '/srv/wt-home', `${HOME}/x`, `${HOME}/tool`, `${HOME}/tool/y`, '/srv/mover', '/srv/wt-y'],
    {
      // The home folder is itself a checkout: that repository is the project's own, not a scan's.
      [HOME]: `${HOME}/.git`,
      '/srv/wt-home': `${HOME}/.git`,
      [`${HOME}/x`]: `${HOME}/x/.git`,
      [`${HOME}/tool/y`]: `${HOME}/tool/y/.git`,
      '/srv/wt-y': `${HOME}/tool/y/.git`,
    },
    [],
    { home: HOME },
  );
  const over = registryOver(machine);
  const mover = await over.registry.register({ kind: 'existing-folder', path: '/srv/mover', name: 'Mover' });
  const home = await over.registry.register({ kind: 'existing-folder', path: HOME, name: 'Home' }, undefined, {
    confirmedHome: true,
  });
  const tool = await over.registry.register({ kind: 'existing-folder', path: `${HOME}/tool`, name: 'Tool' });
  if (!mover.ok || !home.ok || !tool.ok) throw new Error(`setup ${JSON.stringify([mover, home, tool])}`);
  await over.registry.recordRepos(home.value.id, [{ path: 'x' }], true);
  await over.registry.recordRepos(tool.value.id, [{ path: 'y' }], true);
  return { ...over, mover: mover.value.id, home: home.value.id, tool: tool.value.id };
};

describe('a repository a confirmed home project merely lists is nobody’s', () => {
  const scan = { browser: listingBrowser(`${HOME}/x`, () => []) };

  test('MOVE: a project may move onto it', async () => {
    const { registry, mover } = await world();
    const route = moveRoute(registry, scan, nobody);
    expect(await refused(() => route(call({ folder: `${HOME}/x`, confirmDifferent: true }, mover)))).toBeUndefined();
    expect((await registry.find(mover))?.path).toBe(`${HOME}/x`);
  });

  test('ADD: a project may take it as a repository from elsewhere', async () => {
    const { registry, mover, machine } = await world();
    const route = addExtraRoute(registry, undefined, machine);
    expect(await refused(() => route(call({ path: `${HOME}/x` }, mover)))).toBeUndefined();
    expect((await registry.find(mover))?.extraRepos?.map(extra => extra.path)).toEqual([`${HOME}/x`]);
  });

  test('REGISTRY: both writes judge it the same way, without the routes', async () => {
    const one = await world();
    expect((await one.registry.move(one.mover, `${HOME}/x`)).ok).toBe(true);
    const two = await world();
    expect((await two.registry.addExtraRepo(two.mover, `${HOME}/x`)).ok).toBe(true);
  });

  test('the home project’s OWN repository is still its own: a work tree of it is refused', async () => {
    const { registry, mover } = await world();
    const refusal = await refused(() =>
      moveRoute(registry, scan, nobody)(call({ folder: '/srv/wt-home', confirmDifferent: true }, mover)),
    );
    expect(refusal).toMatchObject({ status: 422, code: 'repo_clash' });
  });

  test('an ordinary project that owns the repository still refuses a move and an add', async () => {
    const { registry, mover, tool, machine } = await world();
    const moved = await refused(() =>
      moveRoute(registry, scan, nobody)(call({ folder: '/srv/wt-y', confirmDifferent: true }, mover)),
    );
    expect(moved).toMatchObject({ status: 422, code: 'repo_clash' });
    const added = await refused(() => addExtraRoute(registry, undefined, machine)(call({ path: '/srv/wt-y' }, mover)));
    expect(added).toMatchObject({ status: 422, code: 'repo_clash' });
    expect(tool).toBeDefined();
    expect((await registry.find(mover))?.path).toBe('/srv/mover');
  });
});
