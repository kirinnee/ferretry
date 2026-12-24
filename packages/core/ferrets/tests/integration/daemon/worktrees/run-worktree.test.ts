import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { type ProjectRepository, RunWorktreeRequestSchema } from '../../../../contract/index.ts';
import { WorktreeError } from '../../../../daemon/lib/worktrees/index.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit, tempRepository } from '../support/repository.ts';

/** A checkout for a task's rounds: asked for by PROJECT, over the real roots and real Git. */

afterAll(cleanupTempDirectories);

async function fixture(label: string) {
  const projects = new Map<string, ProjectRepository>();
  const options = { ferret: true, projects };
  const world = await worktreeRouteWorld(label, async () => [], undefined, options);
  const root = world.repository.root;
  const record = { folder: root, commonDirectory: path.join(root, '.git'), worktreeGroup: 'group-a' };
  projects.set('project-a', record);
  const make = async (request: Record<string, unknown>) =>
    await world.built.createForProject(RunWorktreeRequestSchema.parse({ branch: 'fy/f2-v1', ...request }));
  const refusal = async (request: Record<string, unknown>) =>
    await make(request).then(
      () => undefined,
      (error: unknown) => (error instanceof WorktreeError ? error : Promise.reject(error)),
    );
  /** Nothing was declared and nothing was made: no row, no intent, no folder. */
  const untouched = async () => {
    expect((await world.built.service.list()).worktrees).toEqual([]);
    expect(await readdir(world.io.managedRoot)).toEqual([]);
  };
  return { ...world, projects, record, root, options, make, refusal, untouched };
}

describe('a worktree made for a project’s rounds', () => {
  test('comes from the folder and goes into the group the project’s record names', async () => {
    const world = await fixture('run-made');

    const made = await world.make({ project: 'project-a' });

    expect(made.worktree.path.startsWith(path.join(world.io.managedRoot, 'group-a') + path.sep)).toBe(true);
    expect(made.worktree.branch).toBe('fy/f2-v1');
    expect((await world.built.service.list()).worktrees.map(row => row.path)).toEqual([made.worktree.path]);
  });

  test('keeps the place inside the repository when the project is a folder of it', async () => {
    const world = await fixture('run-below');
    const below = path.join(world.root, 'apps');
    await mkdir(below);
    await Bun.write(path.join(below, 'one.txt'), 'one\n');
    await setupGit(world.root, 'add', '.');
    await setupGit(world.root, 'commit', '-m', 'apps');
    world.projects.set('project-a', { ...world.record, folder: below });

    const made = await world.make({ project: 'project-a' });

    expect(made.cwd).toBe(path.join(made.worktree.path, 'apps'));
  });

  test('refuses a project nobody registered', async () => {
    const world = await fixture('run-unknown');

    expect((await world.refusal({ project: 'project-x' }))?.code).toBe('invalid_common_directory');
    await world.untouched();
  });

  test('refuses a swapped pair: one project with another project’s repository', async () => {
    const world = await fixture('run-swapped');
    const other = await tempRepository('run-swapped-b');
    const common = path.join(other.root, '.git');
    world.projects.set('project-b', { folder: other.root, commonDirectory: common, worktreeGroup: 'group-b' });

    // The request cannot name a repository at all: one a project lists may be the own repository of a project inside it.
    const asked = { project: 'project-a', branch: 'fy/f2-v1', commonDirectory: common };
    expect(RunWorktreeRequestSchema.safeParse(asked).success).toBe(false);
    // Written into the record itself: the folder on the disk belongs to another repository.
    world.projects.set('project-b', { ...world.record, commonDirectory: common, worktreeGroup: 'group-b' });
    expect((await world.refusal({ project: 'project-b' }))?.code).toBe('invalid_common_directory');
    await world.untouched();
  });

  test('refuses a folder that became another repository after it was registered', async () => {
    const world = await fixture('run-replaced');
    const other = await tempRepository('run-replaced-b');
    await rename(world.root, `${world.root}-old`);
    await rename(other.root, world.root);
    await rename(path.join(world.root, '.git'), path.join(world.root, 'elsewhere'));
    await Bun.write(path.join(world.root, '.git'), `gitdir: ${path.join(world.root, 'elsewhere')}\n`);

    expect((await world.refusal({ project: 'project-a' }))?.code).toBe('invalid_common_directory');
    await world.untouched();
  });

  test('refuses a project without a folder for its worktrees', async () => {
    const world = await fixture('run-ungrouped');
    const { worktreeGroup: _none, ...ungrouped } = world.record;
    world.projects.set('project-a', ungrouped);

    expect((await world.refusal({ project: 'project-a' }))?.code).toBe('invalid_group');
    await world.untouched();
  });

  test('says in words that no ferret on record works in the project, and leaves nothing behind', async () => {
    const world = await fixture('run-quiet');
    world.options.ferret = false;

    const refused = await world.refusal({ project: 'project-a' });

    expect(refused?.code).toBe('project_unreachable');
    expect(refused?.message).toContain('no ferret on record works in');
    world.options.ferret = true;
    await world.untouched();
    expect((await world.make({ project: 'project-a' })).worktree.branch).toBe('fy/f2-v1');
  });

  test('looks the project up inside the lock: a second request waits, and is refused for the branch the first one took', async () => {
    const world = await fixture('run-twice');

    const [first, second] = await Promise.allSettled([
      world.make({ project: 'project-a' }),
      world.make({ project: 'project-a' }),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second.status === 'rejected' && (second.reason as WorktreeError).code).toBe('branch_in_use');
    expect((await world.built.service.list()).worktrees).toHaveLength(1);
  });
});
