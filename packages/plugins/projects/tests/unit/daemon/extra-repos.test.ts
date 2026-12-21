import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  MAX_EXTRA_REPOS,
  ProjectInfoSchema,
  ProjectReposAnswerSchema,
  type ProjectId,
} from '../../../contract/index.ts';
import { addExtraRoute, extraEntries, removeExtraRoute } from '../../../daemon/features/repos/routes.ts';
import { noteStartedFolder } from '../../../daemon/lib/discover.ts';
import { registerRoute } from '../../../daemon/lib/routes.ts';
import { fakeMachine, registryOver, testJobs } from './support.ts';

/** `/work/app` and `/work/other` are projects; `/srv/lib` and `/srv/tools` are repositories from elsewhere; `/srv/plain` is no repository. */
const machine = () =>
  fakeMachine(
    [
      '/work',
      '/work/app',
      '/work/app/inner',
      '/work/other',
      '/srv',
      '/srv/lib',
      '/srv/lib/sub',
      '/srv/tools',
      '/srv/plain',
      '/srv/free',
      '/srv/wt-app',
      '/srv/wt-lib',
      '/srv/wt-inner',
    ],
    {
      '/work/app': '/work/app/.git',
      '/work/app/inner': '/work/app/inner/.git',
      '/work/other': '/work/other/.git',
      '/srv/lib': '/srv/lib/.git',
      '/srv/tools': '/srv/tools/.git',
      '/srv/free': '/srv/free/.git',
      // Linked work trees: their own top, the common directory of the repository they belong to.
      '/srv/wt-app': '/work/app/.git',
      '/srv/wt-lib': '/srv/lib/.git',
      '/srv/wt-inner': '/work/app/inner/.git',
    },
  );

const setup = async () => {
  const over = registryOver(machine());
  const app = await over.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
  const other = await over.registry.register({ kind: 'existing-folder', path: '/work/other', name: 'Other' });
  if (!app.ok || !other.ok) throw new Error('setup');
  return { ...over, app: app.value.id, other: other.value.id };
};

describe('adding a repository from elsewhere', () => {
  test('keeps an absolute, resolved repository on the project, and the record stays valid', async () => {
    const { registry, app, store } = await setup();
    const added = await registry.addExtraRepo(app, '/srv/lib/');
    expect(added.ok && added.value.extraRepos).toEqual([
      { path: '/srv/lib', commonDirectory: '/srv/lib/.git', addedAt: '2026-11-07T09:00:00.000Z' as Instant },
    ]);
    expect(ProjectInfoSchema.safeParse(store.file.projects[0]).success).toBe(true);
  });
  test('keeps what origin names, never the remote as written, so a push from it can be matched to the project', async () => {
    const over = registryOver(
      fakeMachine(
        ['/work', '/work/app', '/srv', '/srv/lib', '/srv/tools', '/srv/plain'],
        {
          '/work/app': '/work/app/.git',
          '/srv/lib': '/srv/lib/.git',
          '/srv/tools': '/srv/tools/.git',
        },
        [],
        {
          remotes: {
            '/srv/lib': 'https://me:ghp_SECRETTOKEN@github.com/acme/lib.git',
            '/srv/tools': 'git@github-work:acme/tools.git',
          },
        },
      ),
      undefined,
      async alias => (alias === 'github-work' ? 'ssh.github.com' : null),
    );
    const made = await over.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    const lib = await over.registry.addExtraRepo(made.value.id, '/srv/lib');
    const tools = await over.registry.addExtraRepo(made.value.id, '/srv/tools');
    expect(lib.ok && lib.value.extraRepos).toEqual([
      {
        path: '/srv/lib',
        commonDirectory: '/srv/lib/.git',
        addedAt: '2026-11-07T09:00:00.000Z' as Instant,
        remote: 'https://github.com/acme/lib',
        provider: 'github',
      },
    ]);
    expect(tools.ok && tools.value.extraRepos?.at(-1)).toMatchObject({
      path: '/srv/tools',
      remote: 'https://github.com/acme/tools',
      provider: 'github',
      via: 'github-work',
    });
    expect(JSON.stringify(over.store.file)).not.toContain('SECRETTOKEN');
    expect(ProjectInfoSchema.safeParse(over.store.file.projects[0]).success).toBe(true);
  });
  test('an alias with no resolver stays as written, and a remote git cannot read leaves none on the record', async () => {
    const over = registryOver(
      fakeMachine(
        ['/work', '/work/app', '/srv', '/srv/lib', '/srv/tools'],
        {
          '/work/app': '/work/app/.git',
          '/srv/lib': '/srv/lib/.git',
          '/srv/tools': '/srv/tools/.git',
        },
        [],
        { remotes: { '/srv/lib': 'git@mystery:acme/lib.git' } },
      ),
    );
    const made = await over.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    const lib = await over.registry.addExtraRepo(made.value.id, '/srv/lib');
    const tools = await over.registry.addExtraRepo(made.value.id, '/srv/tools');
    expect(lib.ok && lib.value.extraRepos?.[0]?.remote).toBe('https://mystery/acme/lib');
    expect(tools.ok && tools.value.extraRepos?.at(-1)).toEqual({
      path: '/srv/tools',
      commonDirectory: '/srv/tools/.git',
      addedAt: '2026-11-07T09:00:00.000Z' as Instant,
    });
    Object.assign(over.machine, {
      gitRemote: async () => {
        throw new Error('git could not be run');
      },
    });
    const again = await over.registry.addExtraRepo(made.value.id, '/srv/lib');
    expect(again.ok).toBe(true);
  });
  test('adding it again changes nothing', async () => {
    const { registry, app, store } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    const before = structuredClone(store.file);
    const again = await registry.addExtraRepo(app, '/srv/lib');
    expect(again.ok).toBe(true);
    expect(store.file).toEqual(before);
  });
  test('refuses a relative path, a missing folder and a folder that is not the top of a repository', async () => {
    const { registry, app } = await setup();
    const relative = await registry.addExtraRepo(app, 'srv/lib');
    const missing = await registry.addExtraRepo(app, '/srv/nowhere');
    const plain = await registry.addExtraRepo(app, '/srv/plain');
    const subfolder = await registry.addExtraRepo(app, '/srv/lib/sub');
    expect([relative, missing, plain, subfolder].map(each => !each.ok && each.error.code)).toEqual([
      'registration_failed',
      'registration_failed',
      'registration_failed',
      'registration_failed',
    ]);
    expect(!relative.ok && relative.error.message).toContain('absolute');
    expect(!plain.ok && plain.error.message).toContain('not the top of a git repository');
  });
  test('refuses the home folder, and a folder Ferretry keeps for itself', async () => {
    const fenced = registryOver(fakeMachine(['/home/owner', '/keep'], { '/keep': '/keep/.git' }, ['/keep']));
    const made = await fenced.registry.register({ kind: 'existing-folder', path: '/work/none' });
    expect(made.ok).toBe(false);
    const project = {
      id: '00000000-0000-4000-8000-0000000000aa' as ProjectId,
      name: 'P',
      path: '/p',
      source: 'existing-folder' as const,
      createdAt: '2026-11-07T09:00:00.000Z' as never,
    };
    fenced.store.file = { ...fenced.store.file, projects: [project] };
    const home = await fenced.registry.addExtraRepo(project.id, '/home/owner');
    const kept = await fenced.registry.addExtraRepo(project.id, '/keep');
    expect(!home.ok && home.error.code).toBe('registration_failed');
    expect(!kept.ok && kept.error.message).toContain('keeps for itself');
  });
  test('refuses a repository already inside the project folder: the scan finds those', async () => {
    const { registry, app, store } = await setup();
    const before = structuredClone(store.file);
    const inside = await registry.addExtraRepo(app, '/work/app/inner');
    expect(!inside.ok && inside.error.message).toContain('already inside App');
    expect(store.file).toEqual(before);
  });
  test('an unknown project is not_found', async () => {
    const { registry } = await setup();
    const added = await registry.addExtraRepo('00000000-0000-4000-8000-0000000000ff' as ProjectId, '/srv/lib');
    expect(!added.ok && added.error.code).toBe('not_found');
  });
  test('another project’s folder is a clash that names that project', async () => {
    const { registry, app, other } = await setup();
    const clash = await registry.addExtraRepo(app, '/work/other');
    expect(clash).toEqual({
      ok: false,
      error: {
        code: 'repo_clash',
        message: 'other already belongs to the project Other. Remove it there first.',
        project: { id: other, name: 'Other' },
      },
    });
  });
  test('a repository another project holds as its own extra is a clash, until it is removed there', async () => {
    const { registry, app, other, store } = await setup();
    await registry.addExtraRepo(other, '/srv/lib');
    const clash = await registry.addExtraRepo(app, '/srv/lib');
    expect(!clash.ok && clash.error.code).toBe('repo_clash');
    expect(!clash.ok && clash.error.project).toEqual({ id: other, name: 'Other' });
    expect(store.file.projects.find(project => project.id === app)?.extraRepos).toBeUndefined();
    await registry.removeExtraRepo(other, '/srv/lib');
    expect((await registry.addExtraRepo(app, '/srv/lib')).ok).toBe(true);
  });
  test('a repository that overlaps one the project already holds is refused', async () => {
    const { registry, app } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    const nested = await registry.addExtraRepo(app, '/srv/lib/sub');
    expect(nested.ok).toBe(false);
  });
  test('a repository nested in one the project already holds is refused as an overlap', async () => {
    const nested = registryOver(
      fakeMachine(['/work/app', '/srv/lib', '/srv/lib/sub'], {
        '/work/app': '/work/app/.git',
        '/srv/lib': '/srv/lib/.git',
        '/srv/lib/sub': '/srv/lib/sub/.git',
      }),
    );
    const made = await nested.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    await nested.registry.addExtraRepo(made.value.id, '/srv/lib');
    const inner = await nested.registry.addExtraRepo(made.value.id, '/srv/lib/sub');
    expect(!inner.ok && inner.error.message).toContain('overlaps a repository this project already holds');
    expect(nested.store.file.projects[0]?.extraRepos?.map(extra => extra.path)).toEqual(['/srv/lib']);
  });
  test('a repository that holds the project’s own folder cannot be added from elsewhere', async () => {
    const outer = registryOver(
      fakeMachine(['/work', '/work/app'], { '/work': '/work/.git', '/work/app': '/work/app/.git' }),
    );
    const made = await outer.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    const added = await outer.registry.addExtraRepo(made.value.id, '/work');
    expect(!added.ok && added.error.message).toContain('folder is inside work');
    expect(outer.store.file.projects[0]?.extraRepos).toBeUndefined();
  });
  test('a project holds at most MAX_EXTRA_REPOS repositories from elsewhere', async () => {
    const names = Array.from({ length: MAX_EXTRA_REPOS + 1 }, (_, index) => `/srv/r${index}`);
    const full = registryOver(
      fakeMachine(
        ['/work/app', ...names],
        Object.fromEntries([['/work/app', '/work/app/.git'], ...names.map(name => [name, `${name}/.git`])]),
      ),
    );
    const made = await full.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    for (const name of names.slice(0, MAX_EXTRA_REPOS))
      expect((await full.registry.addExtraRepo(made.value.id, name)).ok).toBe(true);
    const over = await full.registry.addExtraRepo(made.value.id, names[MAX_EXTRA_REPOS] ?? '');
    expect(!over.ok && over.error.message).toContain(`at most ${MAX_EXTRA_REPOS}`);
    expect(full.store.file.projects[0]?.extraRepos).toHaveLength(MAX_EXTRA_REPOS);
  });
  test('a folder probe that throws is refused as a failure, and nothing is written', async () => {
    const { registry, app, store, machine: folders } = await setup();
    const before = structuredClone(store.file);
    Object.assign(folders, {
      isDirectory: async () => {
        throw new Error('folder could not be read');
      },
    });
    const added = await registry.addExtraRepo(app, '/srv/lib');
    expect(added.ok).toBe(false);
    expect(store.file).toEqual(before);
  });
});

describe('taking one off', () => {
  test('removes it, leaves the others, and the field goes when the last one does', async () => {
    const { registry, app } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    await registry.addExtraRepo(app, '/srv/tools');
    const one = await registry.removeExtraRepo(app, '/srv/lib');
    expect(one.ok && one.value.extraRepos?.map(extra => extra.path)).toEqual(['/srv/tools']);
    const none = await registry.removeExtraRepo(app, '/srv/tools/');
    expect(none.ok && 'extraRepos' in none.value).toBe(false);
  });
  test('one that is not held answers the project as it is; an unknown project is not_found', async () => {
    const { registry, app } = await setup();
    expect((await registry.removeExtraRepo(app, '/srv/lib')).ok).toBe(true);
    const unknown = await registry.removeExtraRepo('00000000-0000-4000-8000-0000000000ff' as ProjectId, '/srv/lib');
    expect(!unknown.ok && unknown.error.code).toBe('not_found');
  });
});

describe('a rescan keeps them', () => {
  test('a complete scan that finds nothing still leaves the extra repositories', async () => {
    const { registry, app } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    await registry.recordRepos(app, [{ path: 'inner' }], true);
    const rescanned = await registry.recordRepos(app, [], true);
    expect(rescanned.ok && rescanned.value.repos).toBeUndefined();
    expect(rescanned.ok && rescanned.value.extraRepos?.map(extra => extra.path)).toEqual(['/srv/lib']);
  });
  test('the repository list answers scanned repos then the extras, marked extra, and the answer parses', async () => {
    const { registry, app } = await setup();
    const kept = await registry.addExtraRepo(app, '/srv/lib');
    if (!kept.ok) throw new Error('setup');
    const answer = {
      repos: [{ path: 'inner' }, ...extraEntries(kept.value)],
      truncated: false,
    };
    expect(answer.repos.at(-1)).toEqual({ path: '/srv/lib', extra: true });
    expect(ProjectReposAnswerSchema.safeParse(answer).success).toBe(true);
  });
});

describe('the routes', () => {
  const call = (id: string, body: unknown): CallContext =>
    ({
      request: { text: async () => JSON.stringify(body) },
      params: new Map([['id', id]]),
    }) as unknown as CallContext;
  const run = async (handler: ReturnType<typeof addExtraRoute>, id: string, body: unknown) => {
    try {
      const response = (await handler(call(id, body))) as { status: number; body: unknown };
      return { status: response.status, json: JSON.parse(String(response.body)) as Record<string, unknown> };
    } catch (error) {
      return error as { status: number; code: string; details?: unknown };
    }
  };
  test('POST adds and DELETE removes, answering the project', async () => {
    const { registry, app } = await setup();
    const changed: string[] = [];
    const add = await run(
      addExtraRoute(registry, id => changed.push(id)),
      app,
      { path: '/srv/lib' },
    );
    expect(add).toMatchObject({ status: 200, json: { id: app, extraRepos: [{ path: '/srv/lib' }] } });
    const remove = await run(
      removeExtraRoute(registry, id => changed.push(id)),
      app,
      { path: '/srv/lib' },
    );
    expect(remove).toMatchObject({ status: 200 });
    expect((remove as { json: Record<string, unknown> }).json.extraRepos).toBeUndefined();
    expect(changed).toEqual([app, app]);
  });
  test('POST stores the repository’s remote on the record it answers', async () => {
    const over = registryOver(
      fakeMachine(
        ['/work', '/work/app', '/srv', '/srv/lib'],
        { '/work/app': '/work/app/.git', '/srv/lib': '/srv/lib/.git' },
        [],
        {
          remotes: { '/srv/lib': 'https://github.com/acme/lib.git' },
        },
      ),
    );
    const made = await over.registry.register({ kind: 'existing-folder', path: '/work/app', name: 'App' });
    if (!made.ok) throw new Error('setup');
    const add = await run(addExtraRoute(over.registry), made.value.id, { path: '/srv/lib' });
    expect(add).toMatchObject({
      status: 200,
      json: { extraRepos: [{ path: '/srv/lib', remote: 'https://github.com/acme/lib', provider: 'github' }] },
    });
  });
  test('a clash is a 422 repo_clash naming the other project; a bad folder is a 422; an unknown project 404', async () => {
    const { registry, app, other } = await setup();
    const clash = (await run(addExtraRoute(registry), app, { path: '/work/other' })) as {
      status: number;
      code: string;
      details?: unknown;
    };
    expect([clash.status, clash.code]).toEqual([422, 'repo_clash']);
    expect(JSON.stringify(clash)).toContain(other);
    const bad = (await run(addExtraRoute(registry), app, { path: '/srv/plain' })) as { status: number; code: string };
    expect([bad.status, bad.code]).toEqual([422, 'project_extra_repo_refused']);
    const missing = (await run(addExtraRoute(registry), '00000000-0000-4000-8000-0000000000ff', {
      path: '/srv/lib',
    })) as { status: number };
    expect(missing.status).toBe(404);
  });
  test('a relative path is a 400 before anything is read', async () => {
    const { registry, app, machine: fake } = await setup();
    const before = fake.calls.length;
    const bad = (await run(addExtraRoute(registry), app, { path: 'srv/lib' })) as { status: number };
    expect(bad.status).toBe(400);
    expect(fake.calls.length).toBe(before);
  });
});

/** A stand-in for the suggestions: it only writes down which folders were marked. */
const marks = () => {
  const marked: string[] = [];
  return { marked, seen: { markSeen: async (root: string) => void marked.push(root) } };
};

describe('a ferret started inside an extra repository belongs to the project', () => {
  test('it is not suggested as a project of its own', async () => {
    const { registry, app, machine: fake } = await setup();
    const into = marks();
    // The fake knows `/srv/tools` is a checkout; without the extra it is marked as a repository to suggest (never registered).
    await noteStartedFolder({ folder: '/srv/tools' }, fake, registry, into.seen);
    expect(into.marked).toEqual(['/srv/tools']);
    await registry.addExtraRepo(app, '/srv/tools');
    await noteStartedFolder({ folder: '/srv/tools' }, fake, registry, into.seen);
    expect(into.marked).toEqual(['/srv/tools']);
  });
});

const clashNaming = (name: string, id: string) => ({ code: 'repo_clash', project: { id, name } });

describe('a repository has one owner: registering a project against repositories from elsewhere', () => {
  test('a folder another project holds as its repository from elsewhere is refused, naming that project, and nothing is written', async () => {
    const { registry, app, store } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    const before = structuredClone(store.file);
    const registered = await registry.register({ kind: 'existing-folder', path: '/srv/lib' });
    expect(!registered.ok && registered.error).toMatchObject(clashNaming('App', app));
    expect(!registered.ok && registered.error.message).toContain('belongs to the project App');
    expect(store.file).toEqual(before);
  });
  test('a folder that holds one is refused too', async () => {
    const { registry, app, store } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    const before = structuredClone(store.file);
    const registered = await registry.register({ kind: 'existing-folder', path: '/srv' });
    expect(!registered.ok && registered.error).toMatchObject(clashNaming('App', app));
    expect(store.file).toEqual(before);
  });
  test('the other order: a project already registered there refuses the add, naming it', async () => {
    const { registry, app, store } = await setup();
    const lib = await registry.register({ kind: 'existing-folder', path: '/srv/lib', name: 'Lib' });
    if (!lib.ok) throw new Error('setup');
    const added = await registry.addExtraRepo(app, '/srv/lib');
    expect(!added.ok && added.error).toMatchObject(clashNaming('Lib', lib.value.id));
    expect(store.file.projects.find(project => project.id === app)?.extraRepos).toBeUndefined();
  });
  test('two requests at once for one repository (add first, or register first) leave exactly one owner', async () => {
    for (const order of ['add-first', 'register-first'] as const) {
      const { registry, app, store } = await setup();
      const add = () => registry.addExtraRepo(app, '/srv/free');
      const register = () => registry.register({ kind: 'existing-folder', path: '/srv/free', name: 'Free' });
      // Both are started in the same tick; the order they are started in is the order the serial store step sees.
      const refusals =
        order === 'add-first'
          ? await Promise.all([add(), register()]).then(([added, registered]) => [added, registered])
          : await Promise.all([register(), add()]).then(([registered, added]) => [added, registered]);
      expect(refusals.filter(each => each.ok)).toHaveLength(1);
      const asExtra = store.file.projects.find(project => project.id === app)?.extraRepos?.length ?? 0;
      const asProject = store.file.projects.filter(project => project.path === '/srv/free').length;
      expect(asExtra + asProject).toBe(1);
      const refused = refusals.find(each => !each.ok);
      expect(refused !== undefined && !refused.ok && refused.error.code).toBe('repo_clash');
    }
  });
  test('the route answers the clash as a 422 repo_clash that carries the owning project', async () => {
    const { registry, app } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    let thrown: unknown;
    try {
      await registerRoute(
        registry,
        testJobs(),
      )({
        request: { text: async () => JSON.stringify({ kind: 'existing-folder', path: '/srv/lib' }) },
        params: new Map(),
      } as unknown as CallContext);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ status: 422, code: 'repo_clash' });
    expect(JSON.stringify(thrown)).toContain(app);
  });
});

describe('a repository has one owner across its linked checkouts', () => {
  test('a linked work tree of another project’s folder is refused, naming that project', async () => {
    const { registry, app, other, store } = await setup();
    const clash = await registry.addExtraRepo(other, '/srv/wt-app');
    expect(!clash.ok && clash.error).toMatchObject(clashNaming('App', app));
    expect(store.file.projects.find(project => project.id === other)?.extraRepos).toBeUndefined();
  });
  test('a linked work tree of a repository the scan found inside another project is refused', async () => {
    const { registry, app, other } = await setup();
    await registry.recordRepos(app, [{ path: 'inner' }], true);
    const clash = await registry.addExtraRepo(other, '/srv/wt-inner');
    expect(!clash.ok && clash.error).toMatchObject(clashNaming('App', app));
  });
  test('the write itself refuses a repository a scan claimed through a directory it recorded, not only its first checkout’s own .git', async () => {
    // A scan that landed between the route's check and the write: App's row lists a clone whose Git directory lives at /srv/lib.
    const { registry, app, other, store } = await setup();
    await registry.recordRepos(app, [{ path: 'inner', commonDirectories: ['/srv/lib/.git'] }], true);
    const clash = await registry.addExtraRepo(other, '/srv/lib');
    expect(!clash.ok && clash.error).toMatchObject(clashNaming('App', app));
    expect(store.file.projects.find(project => project.id === other)?.extraRepos).toBeUndefined();
  });
  test('a linked work tree of another project’s repository from elsewhere is refused, in both orders', async () => {
    const forward = await setup();
    await forward.registry.addExtraRepo(forward.app, '/srv/lib');
    const wt = await forward.registry.addExtraRepo(forward.other, '/srv/wt-lib');
    expect(!wt.ok && wt.error).toMatchObject(clashNaming('App', forward.app));
    const backward = await setup();
    await backward.registry.addExtraRepo(backward.app, '/srv/wt-lib');
    const main = await backward.registry.addExtraRepo(backward.other, '/srv/lib');
    expect(!main.ok && main.error).toMatchObject(clashNaming('App', backward.app));
  });
  test('registering either checkout as a project is refused while another project holds the repository', async () => {
    const { registry, app, store } = await setup();
    await registry.addExtraRepo(app, '/srv/wt-lib');
    const before = structuredClone(store.file);
    const main = await registry.register({ kind: 'existing-folder', path: '/srv/lib' });
    const worktree = await registry.register({ kind: 'existing-folder', path: '/srv/wt-lib' });
    expect(!main.ok && main.error).toMatchObject(clashNaming('App', app));
    expect(!worktree.ok && worktree.error).toMatchObject(clashNaming('App', app));
    expect(store.file).toEqual(before);
  });
  test('one project may hold two checkouts of its own repository: it is one owner', async () => {
    const { registry, app } = await setup();
    await registry.addExtraRepo(app, '/srv/lib');
    const second = await registry.addExtraRepo(app, '/srv/wt-lib');
    expect(second.ok && second.value.extraRepos?.map(extra => extra.commonDirectory)).toEqual([
      '/srv/lib/.git',
      '/srv/lib/.git',
    ]);
  });
  test('a ferret started in a repository whose other checkout is held is not suggested as a project', async () => {
    const { registry, app, machine: fake } = await setup();
    await registry.addExtraRepo(app, '/srv/wt-lib');
    const into = marks();
    await noteStartedFolder({ folder: '/srv/lib' }, fake, registry, into.seen);
    expect(into.marked).toEqual([]);
  });
});
