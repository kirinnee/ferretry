import { describe, expect, test } from 'bun:test';
import { ProjectRefusalSchema, ProjectRegistrationSchema } from '../../../contract/index.ts';
import { noteStartedFolder } from '../../../daemon/lib/discover.ts';
import { fakeMachine, registryOver } from './support.ts';

/** `/work/nitroso` is a project; `zinc` and `helium` are repositories inside it; `/work/nitroso-old` only SHARES its name prefix. */
const machine = () =>
  fakeMachine(
    ['/work', '/work/nitroso', '/work/nitroso/zinc', '/work/nitroso/helium', '/work/nitroso-old', '/work/other'],
    {
      '/work/nitroso/zinc': '/work/nitroso/zinc/.git',
      '/work/nitroso/helium': '/work/nitroso/helium/.git',
      '/work/nitroso-old': '/work/nitroso-old/.git',
    },
  );

describe('a folder inside a registered project is not a second project', () => {
  test('is refused as inside_project, naming that project, and nothing is written or announced', async () => {
    const over = registryOver(machine());
    const nitroso = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso', name: 'Nitroso' });
    if (!nitroso.ok) throw new Error('setup');
    const before = structuredClone(over.store.file);
    const said = over.said.length;

    const refused = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso/zinc' });

    expect(refused).toEqual({
      ok: false,
      error: {
        code: 'inside_project',
        message: 'zinc is inside Nitroso, which is already a project.',
        project: { id: nitroso.value.id, name: 'Nitroso' },
      },
    });
    expect(ProjectRefusalSchema.safeParse(refused.ok ? undefined : refused.error).success).toBe(true);
    expect(over.store.file).toEqual(before);
    expect(over.said).toHaveLength(said);
  });
  test('a confirmed discovery is held to the same rule', async () => {
    const over = registryOver(machine());
    await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const refused = await over.registry.register({ kind: 'confirmed-discovery', path: '/work/nitroso/helium' });
    expect(!refused.ok && refused.error.code).toBe('inside_project');
  });
  test('a new folder or a clone inside a project is refused BEFORE anything is made', async () => {
    const over = registryOver(machine());
    await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const made = await over.registry.register({ kind: 'new-folder', path: '/work/nitroso/fresh', initializeGit: true });
    const cloned = await over.registry.register({
      kind: 'clone',
      url: 'https://github.com/o/r.git',
      path: '/work/nitroso/r',
    });
    expect([!made.ok && made.error.code, !cloned.ok && cloned.error.code]).toEqual([
      'inside_project',
      'inside_project',
    ]);
    expect(over.machine.calls.filter(call => /^(mkdir|git init|git clone)/u.test(call))).toEqual([]);
    expect(over.machine.directories.has('/work/nitroso/fresh')).toBe(false);
  });
  test('the project folder itself, or a sibling that only shares its name prefix, is not "inside"', async () => {
    const over = registryOver(machine());
    const first = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const again = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const sibling = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso-old' });
    expect(first.ok && again.ok && again.value.id === first.value.id).toBe(true);
    expect(sibling.ok).toBe(true);
    expect(over.store.file.projects).toHaveLength(2);
  });
  test('inside two registered projects it names the deepest one', async () => {
    const over = registryOver(fakeMachine(['/work', '/work/a', '/work/a/b', '/work/a/b/c'], {}, []), undefined);
    await over.registry.register({ kind: 'existing-folder', path: '/work/a' });
    // An older nested record, written before this rule, sits inside `a`.
    over.store.file = {
      ...over.store.file,
      projects: [
        ...over.store.file.projects,
        {
          id: '00000000-0000-4000-8000-0000000000bb' as never,
          name: 'b',
          path: '/work/a/b',
          source: 'existing-folder',
          createdAt: '2026-11-07T09:00:00.000Z' as never,
        },
      ],
    };
    const refused = await over.registry.register({ kind: 'existing-folder', path: '/work/a/b/c' });
    expect(!refused.ok && refused.error.project?.name).toBe('b');
  });
  test('a worktree of the project that sits inside its folder still answers the project it belongs to', async () => {
    const over = registryOver(
      fakeMachine(['/work/app', '/work/app/.worktrees/x'], {
        '/work/app': '/work/app/.git',
        '/work/app/.worktrees/x': '/work/app/.git',
      }),
    );
    const app = await over.registry.register({ kind: 'existing-folder', path: '/work/app' });
    const wt = await over.registry.register({ kind: 'existing-folder', path: '/work/app/.worktrees/x' });
    expect(app.ok && wt.ok && wt.value.id === app.value.id).toBe(true);
  });
});

describe('a folder that contains registered projects lists them', () => {
  test('registering the parent answers `contains`; the list is not stored', async () => {
    const over = registryOver(machine());
    const zinc = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso/zinc', name: 'zinc' });
    const helium = await over.registry.register({
      kind: 'existing-folder',
      path: '/work/nitroso/helium',
      name: 'helium',
    });
    if (!zinc.ok || !helium.ok) throw new Error('setup');

    const parent = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });

    expect(parent.ok && parent.value.contains).toEqual([
      { id: zinc.value.id, name: 'zinc' },
      { id: helium.value.id, name: 'helium' },
    ]);
    expect(parent.ok && ProjectRegistrationSchema.safeParse(parent.value).success).toBe(true);
    const stored = over.store.file.projects.find(project => project.path === '/work/nitroso');
    expect(stored).not.toHaveProperty('contains');
    expect(JSON.stringify(over.store.file)).not.toContain('contains');
  });
  test('registering it again still answers them; a folder holding none answers no `contains`', async () => {
    const over = registryOver(machine());
    await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso/zinc' });
    await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const again = await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const none = await over.registry.register({ kind: 'existing-folder', path: '/work/other' });
    expect(again.ok && again.value.contains).toHaveLength(1);
    expect(none.ok && 'contains' in none.value).toBe(false);
  });
});

describe('a ferret started inside a project suggests no second one', () => {
  test('a repository inside a registered project is not marked; one outside every project is, and still not registered', async () => {
    const over = registryOver(machine());
    await over.registry.register({ kind: 'existing-folder', path: '/work/nitroso' });
    const before = structuredClone(over.store.file);
    const marked: string[] = [];
    const seen = { markSeen: async (root: string) => void marked.push(root) };

    await noteStartedFolder({ folder: '/work/nitroso/zinc' }, over.machine, over.registry, seen);
    await noteStartedFolder({ folder: '/work/nitroso/helium' }, over.machine, over.registry, seen);
    expect(marked).toEqual([]);

    await noteStartedFolder({ folder: '/work/nitroso-old' }, over.machine, over.registry, seen);
    expect(marked).toEqual(['/work/nitroso-old']);
    expect(over.store.file).toEqual(before);
  });
});

/** The preview's registry: a project at the home folder, written straight into the store (what an older build allowed). */
const HOME_PROJECT = {
  id: '00000000-0000-4000-8000-0000000000aa' as never,
  name: 'owner',
  path: '/home/owner',
  source: 'existing-folder' as const,
  createdAt: '2026-11-07T09:00:00.000Z' as never,
};

describe('the home folder is never a project, and never holds one', () => {
  test('a project already stored at the home folder does not block a folder under it', async () => {
    const over = registryOver(fakeMachine(['/home/owner', '/home/owner/x']));
    over.store.file = { ...over.store.file, projects: [HOME_PROJECT] };
    const added = await over.registry.register({ kind: 'existing-folder', path: '/home/owner/x' });
    const made = await over.registry.register({ kind: 'new-folder', path: '/home/owner/y', initializeGit: false });
    expect([added.ok, made.ok]).toEqual([true, true]);
    expect(over.store.file.projects.map(project => project.path)).toEqual([
      '/home/owner',
      '/home/owner/x',
      '/home/owner/y',
    ]);
  });
  test('registering the home folder, or a folder above it, is refused without a confirmation (the app offers two choices) and nothing is written', async () => {
    const over = registryOver(fakeMachine(['/', '/home', '/home/owner']));
    for (const path of ['/home/owner', '/home', '/']) {
      const refused = await over.registry.register({ kind: 'existing-folder', path });
      expect([path, !refused.ok && refused.error.code]).toEqual([path, 'home_folder']);
      expect(!refused.ok && refused.error.message).toContain('home folder');
    }
    const made = await over.registry.register({ kind: 'new-folder', path: '/home', initializeGit: false });
    expect(made.ok).toBe(false);
    expect(over.store.file.projects).toEqual([]);
    expect(over.machine.calls.filter(call => /^(mkdir|git init|git clone)/u.test(call))).toEqual([]);
  });
  test('a person’s confirmation registers an EXISTING home folder, and does nothing for a new folder or a clone', async () => {
    const over = registryOver(fakeMachine(['/', '/home', '/home/owner']));
    const made = await over.registry.register({ kind: 'existing-folder', path: '/home/owner' }, undefined, {
      confirmedHome: true,
    });
    expect(made.ok && made.value.path).toBe('/home/owner');
    const fresh = registryOver(fakeMachine(['/home/owner']));
    const created = await fresh.registry.register(
      { kind: 'new-folder', path: '/home/owner', initializeGit: false },
      undefined,
      {
        confirmedHome: true,
      },
    );
    expect(!created.ok && created.error.code).toBe('home_folder');
    expect(fresh.store.file.projects).toEqual([]);
  });
  test('a real nested project is still refused: $HOME/a, then $HOME/a/b', async () => {
    const over = registryOver(fakeMachine(['/home/owner/a', '/home/owner/a/b']));
    over.store.file = { ...over.store.file, projects: [HOME_PROJECT] };
    const a = await over.registry.register({ kind: 'existing-folder', path: '/home/owner/a', name: 'A' });
    const b = await over.registry.register({ kind: 'existing-folder', path: '/home/owner/a/b' });
    expect(a.ok).toBe(true);
    expect(!b.ok && b.error.code).toBe('inside_project');
    expect(!b.ok && b.error.project?.name).toBe('A');
  });
});
