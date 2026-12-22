import { describe, expect, test } from 'bun:test';
import { fakeMachine, registryOver as registry } from './support.ts';

const add = async (projects: ReturnType<typeof registry>['registry'], path: string, name?: string) => {
  const added = await projects.register({ kind: 'existing-folder', path, ...(name === undefined ? {} : { name }) });
  if (!added.ok) throw new Error(`setup: ${added.error.message}`);
  return added.value;
};

describe('a project’s handle (+ferretry), kept by the daemon', () => {
  test('a new project is given a handle made from its name, and the answer carries it', async () => {
    const { registry: projects, store } = registry(fakeMachine(['/work/My Project']));
    const made = await add(projects, '/work/My Project', 'My Project!');
    expect(made.handle).toBe('my-project');
    expect(store.file.projects[0]?.handle).toBe('my-project');
  });

  test('two projects with one name get -2: a handle is unique on the machine', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/a/api', '/work/b/api']));
    const first = await add(projects, '/work/a/api');
    const second = await add(projects, '/work/b/api');
    expect([first.handle, second.handle]).toEqual(['api', 'api-2']);
  });

  test('two projects of one name made AT THE SAME TIME still get two different handles', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/a/api', '/work/b/api']));
    const [first, second] = await Promise.all([add(projects, '/work/a/api'), add(projects, '/work/b/api')]);
    expect([first.handle, second.handle].sort()).toEqual(['api', 'api-2']);
  });

  test('a rename gives a new handle and keeps the old one as an alias (newest first)', async () => {
    const { registry: projects, changes } = registry(fakeMachine(['/work/alpha']));
    const made = await add(projects, '/work/alpha');
    const once = await projects.rename(made.id, 'Beta Site');
    const twice = await projects.rename(made.id, 'Gamma');
    expect(once.ok && [once.value.handle, once.value.aliases]).toEqual(['beta-site', ['alpha']]);
    expect(twice.ok && [twice.value.handle, twice.value.aliases]).toEqual(['gamma', ['beta-site', 'alpha']]);
    expect(changes).toHaveLength(2);
  });

  test('a rename that spells the same handle changes the name and keeps the handle', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/alpha']));
    const made = await add(projects, '/work/alpha');
    const renamed = await projects.rename(made.id, 'ALPHA!');
    expect(renamed.ok && [renamed.value.name, renamed.value.handle, renamed.value.aliases]).toEqual([
      'ALPHA!',
      'alpha',
      undefined,
    ]);
  });

  test('a handle or alias in use is never given to another project', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/alpha', '/work/beta']));
    const alpha = await add(projects, '/work/alpha');
    await projects.rename(alpha.id, 'Renamed');
    // `alpha` is now an alias of the first project: the second one asking for it gets -2.
    const beta = await add(projects, '/work/beta', 'Alpha');
    expect(beta.handle).toBe('alpha-2');
    const back = await projects.rename(beta.id, 'Renamed');
    expect(back.ok && back.value.handle).toBe('renamed-2');
  });

  test('a project renamed back to its own old name takes the old handle back', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/alpha']));
    const made = await add(projects, '/work/alpha');
    await projects.rename(made.id, 'Other');
    const back = await projects.rename(made.id, 'alpha');
    expect(back.ok && [back.value.handle, back.value.aliases]).toEqual(['alpha', ['other']]);
  });

  test('a deleted project keeps its handle and aliases taken while the tombstone is kept', async () => {
    const { registry: projects, store } = registry(fakeMachine(['/work/alpha', '/work/other']));
    const alpha = await add(projects, '/work/alpha');
    await projects.rename(alpha.id, 'Renamed');
    await projects.remove(alpha.id);
    expect(store.file.tombstones?.[0]).toMatchObject({ handle: 'renamed', aliases: ['alpha'] });
    const taker = await add(projects, '/work/other', 'Alpha');
    expect(taker.handle).toBe('alpha-2');
    const second = await add(projects, '/work/other-2', 'Renamed').catch(() => undefined);
    expect(second).toBeUndefined();
  });

  test('bringing a deleted board back keeps the handles it had', async () => {
    const { registry: projects } = registry(fakeMachine(['/work/alpha']));
    const alpha = await add(projects, '/work/alpha');
    await projects.rename(alpha.id, 'Renamed');
    await projects.remove(alpha.id);
    const back = await projects.register({ kind: 'existing-folder', path: '/work/alpha', restore: alpha.id });
    expect(back.ok && [back.value.id, back.value.handle, back.value.aliases]).toEqual([alpha.id, 'renamed', ['alpha']]);
  });

  test('a record written before handles has none, and is given one at the next read: the migration is that and nothing more', async () => {
    const { registry: projects, store } = registry(fakeMachine());
    store.file = {
      format: 1,
      projects: [
        {
          id: '00000000-0000-4000-8000-0000000000a1',
          name: 'Old One',
          path: '/old/one',
          source: 'existing-folder',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: '00000000-0000-4000-8000-0000000000a2',
          name: 'Old One',
          path: '/old/two',
          source: 'existing-folder',
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    } as never;
    const read = await projects.list();
    expect(read.map(project => project.handle)).toEqual(['old-one', 'old-one-2']);
    expect(store.file.projects.map(project => project.handle)).toEqual(['old-one', 'old-one-2']);
    const again = await projects.list();
    expect(again.map(project => project.handle)).toEqual(['old-one', 'old-one-2']);
  });

  test('a write to an old record (a rename) makes its handle first, then the new one', async () => {
    const { registry: projects, store } = registry(fakeMachine());
    store.file = {
      format: 1,
      projects: [
        {
          id: '00000000-0000-4000-8000-0000000000a1',
          name: 'Old One',
          path: '/old/one',
          source: 'existing-folder',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    } as never;
    const renamed = await projects.rename('00000000-0000-4000-8000-0000000000a1' as never, 'Fresh');
    expect(renamed.ok && [renamed.value.handle, renamed.value.aliases]).toEqual(['fresh', ['old-one']]);
  });
});
