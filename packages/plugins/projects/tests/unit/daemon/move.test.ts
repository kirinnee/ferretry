import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { type ProjectId, ProjectInfoSchema } from '../../../contract/index.ts';
import { moveRoute } from '../../../daemon/features/repos/move.ts';
import { PLAIN_SCAN_MS } from '../../../daemon/features/repos/routes.ts';
import { folderRoute } from '../../../daemon/lib/routes.ts';
import { fakeMachine, listingBrowser, registryOver } from './support.ts';

const HOME = '/home/me';
/** A machine with no linked worktrees: `git worktree repair` has nothing to fix. */
const nobody = { repairWorktrees: async () => ({ repaired: 0, left: 0 }) };
const ACCOUNT = 'work';

/** `old` is the project that moves; `/home/me/work/other` is another project; `/srv/lib` is a repository from elsewhere of `other`. */
const machine = () =>
  fakeMachine(
    [
      HOME,
      `${HOME}/work`,
      `${HOME}/work/old`,
      `${HOME}/work/new`,
      `${HOME}/work/new/inner`,
      `${HOME}/work/other`,
      `${HOME}/work/other/deep`,
      `${HOME}/work/gitnew`,
      `${HOME}/work/wt`,
      `${HOME}/work/free`,
      `${HOME}/work/over`,
      `${HOME}/work/secret`,
      '/srv',
      '/srv/lib',
      '/srv/mine',
      '/srv/mine/sub',
    ],
    {
      [`${HOME}/work/old`]: `${HOME}/work/old/.git`,
      [`${HOME}/work/gitnew`]: `${HOME}/work/gitnew/.git`,
      [`${HOME}/work/other`]: `${HOME}/work/other/.git`,
      // A linked work tree of `other`'s repository: one repository, one owner.
      [`${HOME}/work/wt`]: `${HOME}/work/other/.git`,
      '/srv/lib': '/srv/lib/.git',
      '/srv/mine': '/srv/mine/.git',
    },
    [`${HOME}/work/secret`],
    { home: HOME },
  );

const setup = async () => {
  const over = registryOver(machine());
  const old = await over.registry.register({ kind: 'existing-folder', path: `${HOME}/work/old`, name: 'Old' });
  const other = await over.registry.register({ kind: 'existing-folder', path: `${HOME}/work/other`, name: 'Other' });
  if (!old.ok || !other.ok) throw new Error('setup');
  const lib = await over.registry.addExtraRepo(other.value.id, '/srv/lib');
  const mine = await over.registry.addExtraRepo(old.value.id, '/srv/mine');
  if (!lib.ok || !mine.ok) throw new Error('setup extras');
  // The old project was scanned and one of its repositories was given an account.
  await over.registry.recordRepos(
    old.value.id,
    [{ path: 'app', remote: 'https://github.com/o/app', provider: 'github' }],
    true,
  );
  await over.registry.setAccounts(old.value.id, [ACCOUNT]);
  over.changes.length = 0;
  over.said.length = 0;
  return { ...over, old: old.value.id, other: other.value.id };
};

/** The project that moves, alone: nothing else is held, so the home folder is a folder it may take. */
const solo = async () => {
  const over = registryOver(machine());
  const old = await over.registry.register({ kind: 'existing-folder', path: `${HOME}/work/old`, name: 'Old' });
  if (!old.ok) throw new Error('setup');
  return { ...over, old: old.value.id };
};

describe('moving a project to another folder', () => {
  test('keeps the id, name, accounts, repositories and repositories from elsewhere; only the folder changes', async () => {
    const { registry, old, store, changes } = await setup();
    const before = store.file.projects.find(project => project.id === old);
    const moved = await registry.move(old, `${HOME}/work/new`);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const { git: _gone, path: _was, ...kept } = before as NonNullable<typeof before>;
    expect(moved.value).toEqual({ ...kept, path: `${HOME}/work/new` });
    expect(moved.value.git).toBeUndefined();
    expect(ProjectInfoSchema.safeParse(store.file.projects.find(project => project.id === old)).success).toBe(true);
    expect(changes).toEqual([old]);
  });

  test('the git attachment follows the new folder', async () => {
    const { registry, old } = await setup();
    const moved = await registry.move(old, `${HOME}/work/gitnew`);
    expect(moved.ok && moved.value.git).toEqual({ commonDirectory: `${HOME}/work/gitnew/.git` });
  });

  test('says it was moved, once, after the write', async () => {
    const said: string[] = [];
    const world = await solo();
    const { ProjectRegistry } = await import('../../../daemon/lib/registry.ts');
    const registry = new ProjectRegistry({
      store: world.store,
      folders: world.machine,
      clock: { now: () => '2026-11-07T09:00:00.000Z' as Instant },
      newId: () => '00000000-0000-4000-8000-0000000000aa',
      registered: () => undefined,
      removed: () => undefined,
      moved: (id, from, to) => void said.push(id, from, to),
    });
    await registry.move(world.old, `${HOME}/work/new`);
    await registry.move(world.old, `${HOME}/work/new`);
    // Once, with the folder it left and the one it is in now (what follows the folder rewrites its paths by them).
    expect(said).toEqual([world.old, `${HOME}/work/old`, `${HOME}/work/new`]);
  });

  test('the route says how the move was confirmed before the folder moves, and leaves nothing noted after', async () => {
    const world = await solo();
    const { MoveConfirmations } = await import('../../../daemon/features/folders/moved.ts');
    const hows: unknown[] = [];
    const { ProjectRegistry } = await import('../../../daemon/lib/registry.ts');
    const confirmations = new MoveConfirmations();
    const registry = new ProjectRegistry({
      store: world.store,
      folders: world.machine,
      clock: { now: () => '2026-11-07T09:00:00.000Z' as Instant },
      newId: () => '00000000-0000-4000-8000-0000000000aa',
      registered: () => undefined,
      removed: () => undefined,
      moved: id => void hows.push(confirmations.take(id)),
    });
    const scan = { browser: listingBrowser(`${HOME}/work/new`, () => ['app']) } as never;
    await moveRoute(
      registry,
      scan,
      nobody,
      undefined,
      undefined,
      confirmations,
    )(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: world.old }));
    // A move the check refuses writes nothing, and what the route noted for it is taken back.
    await moveRoute(
      registry,
      { browser: listingBrowser(`${HOME}/work/free`, () => ['other']) } as never,
      nobody,
      undefined,
      undefined,
      confirmations,
    )(callWith({ folder: `${HOME}/work/free` }, { id: world.old })).catch(() => undefined);
    expect(hows).toEqual([{ confirmedDifferent: true }]);
    expect(confirmations.take(world.old)).toEqual({ confirmedDifferent: false });
  });

  test('the same folder answers the project as it is and writes nothing', async () => {
    const { registry, old, store, changes } = await setup();
    const before = structuredClone(store.file);
    const again = await registry.move(old, `${HOME}/work/old/`);
    expect(again.ok && again.value.path).toBe(`${HOME}/work/old`);
    expect(store.file).toEqual(before);
    expect(changes).toEqual([]);
  });

  test('a project nobody holds is not found', async () => {
    const { registry } = await setup();
    const refused = await registry.move('00000000-0000-4000-8000-0000000000ff' as ProjectId, `${HOME}/work/new`);
    expect(refused).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  test('a relative path, a missing folder and a folder Ferretry keeps for itself are refused in a sentence', async () => {
    const { registry, old } = await setup();
    const results = await Promise.all(
      ['work/new', `${HOME}/work/nowhere`, `${HOME}/work/secret`].map(folder => registry.move(old, folder)),
    );
    expect(results.map(each => !each.ok && each.error.code)).toEqual([
      'registration_failed',
      'registration_failed',
      'registration_failed',
    ]);
    expect(results.map(each => !each.ok && each.error.message)).toEqual([
      expect.stringContaining('absolute'),
      'That folder does not exist.',
      'That folder is one Ferretry keeps for itself.',
    ]);
  });

  test('a machine that cannot read the folder refuses with its own sentence', async () => {
    const world = await setup();
    const broken = { ...world.machine, canonical: async () => Promise.reject(new Error('the disk said no')) };
    const { ProjectRegistry } = await import('../../../daemon/lib/registry.ts');
    const registry = new ProjectRegistry({
      store: world.store,
      folders: broken,
      clock: { now: () => '2026-11-07T09:00:00.000Z' as Instant },
      newId: () => '00000000-0000-4000-8000-0000000000aa',
      registered: () => undefined,
      removed: () => undefined,
    });
    expect(await registry.move(world.old, `${HOME}/work/new`)).toMatchObject({
      ok: false,
      error: { code: 'registration_failed', message: 'the disk said no' },
    });
  });

  test('the home folder is asked about, and moved to only on a person’s yes', async () => {
    const { registry, old } = await setup();
    const asked = await registry.move(old, HOME);
    expect(asked).toMatchObject({ ok: false, error: { code: 'home_folder' } });
    const above = await registry.move(old, '/home');
    expect(above).toMatchObject({ ok: false, error: { code: 'home_folder' } });
  });

  test('a folder that resolves to the home folder is asked about too', async () => {
    const world = await solo();
    const linked = { ...world.machine, canonical: async (path: string) => (path.endsWith('/work/free') ? HOME : path) };
    const { ProjectRegistry } = await import('../../../daemon/lib/registry.ts');
    const registry = new ProjectRegistry({
      store: world.store,
      folders: linked,
      clock: { now: () => '2026-11-07T09:00:00.000Z' as Instant },
      newId: () => '00000000-0000-4000-8000-0000000000aa',
      registered: () => undefined,
      removed: () => undefined,
    });
    expect(await registry.move(world.old, `${HOME}/work/free`)).toMatchObject({
      ok: false,
      error: { code: 'home_folder' },
    });
    expect(await registry.move(world.old, `${HOME}/work/free`, { confirmedHome: true })).toMatchObject({ ok: true });
  });

  test('another project’s folder is refused, naming that project', async () => {
    const { registry, old, other } = await setup();
    const refused = await registry.move(old, `${HOME}/work/other`);
    expect(refused).toMatchObject({ ok: false, error: { code: 'repo_clash', project: { id: other, name: 'Other' } } });
  });

  test('a folder inside another project is refused as inside that project', async () => {
    const { registry, old, other } = await setup();
    const refused = await registry.move(old, `${HOME}/work/other/deep`);
    expect(refused).toMatchObject({ ok: false, error: { code: 'inside_project', project: { id: other } } });
  });

  test('a folder that holds another project is refused, naming it', async () => {
    const { registry, old, other } = await setup();
    const refused = await registry.move(old, `${HOME}/work`);
    expect(refused).toMatchObject({ ok: false, error: { code: 'repo_clash', project: { id: other } } });
    expect(!refused.ok && refused.error.message).toContain('holds the project Other');
  });

  test('a work tree of a repository another project owns is refused, and so is a folder over its repository from elsewhere', async () => {
    const { registry, old, other } = await setup();
    const tree = await registry.move(old, `${HOME}/work/wt`);
    expect(tree).toMatchObject({ ok: false, error: { code: 'repo_clash', project: { id: other } } });
    const over = await registry.move(old, '/srv');
    expect(over).toMatchObject({ ok: false, error: { code: 'repo_clash', project: { id: other } } });
  });

  test('a folder that overlaps a repository from elsewhere the project holds itself is refused', async () => {
    const { registry, old } = await setup();
    const inside = await registry.move(old, '/srv/mine/sub');
    expect(inside).toMatchObject({ ok: false, error: { code: 'registration_failed' } });
    expect(!inside.ok && inside.error.message).toContain('Take that repository off the project first');
  });

  test('a refused move writes nothing and says nothing', async () => {
    const { registry, old, store, changes } = await setup();
    const before = structuredClone(store.file);
    await registry.move(old, `${HOME}/work/other`);
    expect(store.file).toEqual(before);
    expect(changes).toEqual([]);
  });
});

// ---- the routes ---------------------------------------------------------------------------------------------------------

const callWith = (body: unknown, params: Record<string, string> = {}): CallContext =>
  ({
    request: { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) },
    params: new Map(Object.entries(params)),
  }) as unknown as CallContext;
const answer = (response: { readonly status: number; readonly body: unknown }) => ({
  status: response.status,
  json: JSON.parse(String(response.body)) as Record<string, unknown>,
});
const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string; extra?: unknown };
  }
  throw new Error('the route answered');
};

describe('POST /v1/projects/:id/move', () => {
  const scan = { browser: listingBrowser(`${HOME}/work/new`, () => ['app']) };

  test('moves the project, looks through the new folder for repositories, and answers the record the daemon holds', async () => {
    const { registry, old, store } = await setup();
    // what the old folder was known to hold differs from what the new one holds, so the list really changes
    await registry.recordRepos(old, [{ path: 'gone' }], true);
    const heard: string[] = [];
    const got = answer(
      await moveRoute(
        registry,
        scan,
        nobody,
        id => void heard.push(id),
      )(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: old })),
    );
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ id: old, name: 'Old', path: `${HOME}/work/new`, accounts: [ACCOUNT] });
    // the scan of the new folder replaced what the old folder had
    expect(store.file.projects.find(project => project.id === old)?.repos?.map(repo => repo.path)).toEqual(['app']);
    expect((got.json.repos as { path: string }[]).map(repo => repo.path)).toEqual(['app']);
    expect(heard).toEqual([old]);
  });

  test('a repository found again in the new folder keeps its account', async () => {
    const { registry, old, store } = await setup();
    await registry.recordRepos(old, [{ path: 'app', remote: 'https://github.com/o/app' }, { path: 'gone' }], true);
    await store.update(file => ({
      ...file,
      projects: file.projects.map(project =>
        project.id === old
          ? { ...project, repos: project.repos?.map(repo => ({ ...repo, account: ACCOUNT })) }
          : project,
      ),
    }));
    await moveRoute(
      registry,
      scan,
      nobody,
    )(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: old }));
    expect(store.file.projects.find(project => project.id === old)?.repos?.[0]?.account).toBe(ACCOUNT);
  });

  test('the same folder is not scanned again', async () => {
    const { registry, old } = await setup();
    let looked = false;
    const watching = {
      browser: {
        ...scan.browser,
        open: async () => {
          looked = true;
          return { ok: false as const, reason: 'refused' as const };
        },
      },
    };
    const got = answer(
      await moveRoute(registry, watching, nobody)(callWith({ folder: `${HOME}/work/old` }, { id: old })),
    );
    expect(got.status).toBe(200);
    expect(looked).toBe(false);
  });

  test('a scan that cannot run leaves the move done', async () => {
    const { registry, old, store } = await setup();
    const unreadable = { browser: { ...scan.browser, home: async () => Promise.reject(new Error('no disk')) } };
    const got = answer(
      await moveRoute(
        registry,
        unreadable,
        nobody,
      )(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: old })),
    );
    expect(got.status).toBe(200);
    expect(store.file.projects.find(project => project.id === old)?.path).toBe(`${HOME}/work/new`);
  });

  test('a project moved outside the home folder is looked through only when the call may (no standing: left as it was)', async () => {
    const { registry, old } = await solo();
    const got = answer(
      await moveRoute(registry, scan, nobody)(callWith({ folder: '/srv/lib', confirmDifferent: true }, { id: old })),
    );
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ id: old, path: '/srv/lib' });
  });

  test('the walk stops after the plain scan’s time', async () => {
    const { registry, old } = await setup();
    let clock = 0;
    const slow = moveRoute(registry, scan, nobody, undefined, () => {
      const now = clock;
      clock += PLAIN_SCAN_MS;
      return now;
    });
    expect(
      answer(await slow(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: old }))).status,
    ).toBe(200);
  });

  test('each refusal is the daemon’s sentence with its own code, and the project it names', async () => {
    const { registry, old, other } = await setup();
    const route = moveRoute(registry, scan, nobody);
    const refuse = (folder: string, id: string = old) => failure(() => route(callWith({ folder }, { id })));
    expect(await refuse(`${HOME}/work/new`, '00000000-0000-4000-8000-0000000000ff')).toMatchObject({
      status: 404,
      code: 'not-found',
    });
    expect(await refuse(HOME)).toMatchObject({ status: 422, code: 'home_folder' });
    expect(await refuse(`${HOME}/work/other/deep`)).toMatchObject({
      status: 422,
      code: 'inside_project',
      extra: { project: { id: other } },
    });
    expect(await refuse(`${HOME}/work/other`)).toMatchObject({
      status: 422,
      code: 'repo_clash',
      extra: { project: { id: other } },
    });
    expect(await refuse(`${HOME}/work/nowhere`)).toMatchObject({ status: 422, code: 'project_move_refused' });
  });

  test('the home folder is moved to when the person confirms it', async () => {
    const { registry, old } = await solo();
    const got = answer(
      await moveRoute(
        registry,
        scan,
        nobody,
      )(callWith({ folder: HOME, confirmHome: true, confirmDifferent: true }, { id: old })),
    );
    expect(got.json).toMatchObject({ id: old, path: HOME });
  });

  test('a bad id, a relative folder and an extra field are 400 and nothing moves', async () => {
    const { registry, old, store } = await setup();
    const route = moveRoute(registry, scan, nobody);
    expect(await failure(() => route(callWith({ folder: '/x' }, { id: 'nope' })))).toMatchObject({
      status: 400,
      code: 'invalid_project_id',
    });
    for (const body of [{ folder: 'relative' }, {}, { folder: '/x', name: 'y' }])
      expect(await failure(() => route(callWith(body, { id: old })))).toMatchObject({ status: 400 });
    expect(store.file.projects.find(project => project.id === old)?.path).toBe(`${HOME}/work/old`);
  });
});

describe('POST /v1/projects/:id/move — the same repository?', () => {
  const rootCheckout = (root: string, remote: string) => {
    const browser = listingBrowser(root, () => ['app']);
    return {
      browser: {
        ...browser,
        open: async (...args: Parameters<typeof browser.open>) => {
          const opened = await browser.open(...args);
          if (!opened.ok || args[0] !== root) return opened;
          return {
            ...opened,
            folder: {
              ...opened.folder,
              lookup: async (path: string) => (path === '.git' ? ('present' as const) : opened.folder.lookup(path)),
              readText: async (path: string, limit: number) =>
                path === '.git/config' ? `[remote "origin"]\nurl = ${remote}\n` : opened.folder.readText(path, limit),
            },
          };
        },
      },
    };
  };

  test('a matching saved child cannot hide a different root checkout that the registry will attach', async () => {
    const over = await setup();
    const root = `${HOME}/work/new`;
    over.machine.repositories.set(root, root + '/.git');
    const scan = rootCheckout(root, 'https://github.com/o/other');
    await over.store.update(file => ({
      ...file,
      projects: file.projects.map(project =>
        project.id === over.old
          ? { ...project, repos: project.repos?.map(repo => ({ ...repo, account: ACCOUNT })) }
          : project,
      ),
    }));
    const before = structuredClone(over.store.file);
    expect(
      await failure(() => moveRoute(over.registry, scan, nobody)(callWith({ folder: root }, { id: over.old }))),
    ).toMatchObject({ status: 422, code: 'different_repo', message: expect.stringContaining('repository at .') });
    expect(over.store.file).toEqual(before);
    const moved = answer(
      await moveRoute(
        over.registry,
        scan,
        nobody,
      )(callWith({ folder: root, confirmDifferent: true }, { id: over.old })),
    );
    expect(moved.json).toMatchObject({ path: root, git: { commonDirectory: root + '/.git' }, accounts: [ACCOUNT] });
    expect(moved.json.repos).toMatchObject([{ path: '.', remote: 'https://github.com/o/other' }]);
  });

  test('a root checkout recorded at the same path and identity needs no confirmation', async () => {
    const over = await setup();
    const root = `${HOME}/work/new`;
    await over.registry.recordRepos(over.old, [{ path: '.', remote: 'https://github.com/o/app' }], true);
    const got = answer(
      await moveRoute(
        over.registry,
        rootCheckout(root, 'https://github.com/o/app'),
        nobody,
      )(callWith({ folder: root }, { id: over.old })),
    );
    expect(got.status).toBe(200);
  });

  test('the Git attachment the registry will write must be visible in the effective scan', async () => {
    const over = await setup();
    const root = `${HOME}/work/new`;
    over.machine.repositories.set(root, '/unverified/parent/.git');
    const scan = { browser: listingBrowser(root, () => ['app']) };
    expect(
      await failure(() => moveRoute(over.registry, scan, nobody)(callWith({ folder: root }, { id: over.old }))),
    ).toMatchObject({ code: 'different_repo' });
    expect((await over.registry.find(over.old))?.path).toBe(`${HOME}/work/old`);
  });

  test('the effective root identity is compared to the snapshot reached on the serial write chain', async () => {
    const over = await setup();
    const root = `${HOME}/work/new`;
    over.machine.repositories.set(root, root + '/.git');
    const queued = over.registry.recordRepos(over.old, [{ path: '.', remote: 'https://github.com/o/app' }], true);
    const moving = moveRoute(
      over.registry,
      rootCheckout(root, 'https://github.com/o/app'),
      nobody,
    )(callWith({ folder: root }, { id: over.old }));
    await queued;
    expect(answer(await moving).status).toBe(200);
  });

  test('an additional repository in the effective destination set needs confirmation', async () => {
    const over = await setup();
    const scan = { browser: listingBrowser(`${HOME}/work/new`, () => ['app', 'other']) };
    expect(
      await failure(() =>
        moveRoute(over.registry, scan, nobody)(callWith({ folder: `${HOME}/work/new` }, { id: over.old })),
      ),
    ).toMatchObject({ code: 'different_repo', message: expect.stringContaining('repository at other') });
  });

  test('a plain folder may move to a plain folder, but adopting a repository needs confirmation', async () => {
    const old = `${HOME}/work/old`;
    const root = `${HOME}/work/new`;
    const over = registryOver(fakeMachine([old, root], {}, [], { home: HOME }));
    const made = await over.registry.register({ kind: 'existing-folder', path: old });
    if (!made.ok) throw new Error('setup');
    expect(
      await failure(() =>
        moveRoute(
          over.registry,
          rootCheckout(root, 'https://github.com/o/app'),
          nobody,
        )(callWith({ folder: root }, { id: made.value.id })),
      ),
    ).toMatchObject({ code: 'different_repo' });
    expect(
      answer(
        await moveRoute(
          over.registry,
          { browser: listingBrowser(root, () => []) },
          nobody,
        )(callWith({ folder: root }, { id: made.value.id })),
      ).status,
    ).toBe(200);
  });

  test('one unchanged repository cannot hide a replacement at another saved path', async () => {
    const over = await setup();
    await over.registry.recordRepos(
      over.old,
      [
        { path: 'app', remote: 'https://github.com/o/app' },
        { path: 'lib', remote: 'https://github.com/o/lib' },
      ],
      true,
    );
    const browser = listingBrowser(`${HOME}/work/new`, () => ['app', 'lib']);
    const scan = {
      browser: {
        ...browser,
        open: async (...args: Parameters<typeof browser.open>) => {
          const opened = await browser.open(...args);
          return opened.ok
            ? {
                ...opened,
                folder: {
                  ...opened.folder,
                  readText: async (path: string, limit: number) =>
                    (await opened.folder.readText(path, limit))?.replace('/o/lib', '/o/replacement'),
                },
              }
            : opened;
        },
      },
    };
    expect(
      await failure(() =>
        moveRoute(over.registry, scan, nobody)(callWith({ folder: `${HOME}/work/new` }, { id: over.old })),
      ),
    ).toMatchObject({ code: 'different_repo' });
    expect((await over.registry.find(over.old))?.path).toBe(`${HOME}/work/old`);
  });

  test('local-only repositories compare their recorded root commits', async () => {
    const over = await setup();
    const original = 'a'.repeat(40);
    await over.registry.recordRepos(over.old, [{ path: 'app', rootCommits: [original] }], true);
    const browser = listingBrowser(`${HOME}/work/new`, () => ['app']);
    const local = {
      ...browser,
      open: async (...args: Parameters<typeof browser.open>) => {
        const opened = await browser.open(...args);
        return opened.ok ? { ...opened, folder: { ...opened.folder, readText: async () => undefined } } : opened;
      },
    };
    const call = () => callWith({ folder: `${HOME}/work/new` }, { id: over.old });
    expect(
      await failure(() =>
        moveRoute(over.registry, { browser: local, rootCommits: async () => ['b'.repeat(40)] }, nobody)(call()),
      ),
    ).toMatchObject({ code: 'different_repo' });
    expect(
      answer(await moveRoute(over.registry, { browser: local, rootCommits: async () => [original] }, nobody)(call()))
        .status,
    ).toBe(200);
  });

  test('the identity vet sees the snapshot on the write serialization chain', async () => {
    const over = await setup();
    const pending = over.registry.recordRepos(
      over.old,
      [{ path: 'app', remote: 'https://github.com/o/replaced' }],
      true,
    );
    let seen: unknown;
    const move = over.registry.move(over.old, `${HOME}/work/new`, {
      vet: async project => {
        seen = project.repos?.[0]?.remote;
        return { code: 'different_repo', message: 'Stop' };
      },
    });
    await pending;
    expect(await move).toMatchObject({ ok: false });
    expect(seen).toBe('https://github.com/o/replaced');
  });

  // The old project recorded `https://github.com/o/app`; the new folder holds `app` (read as github.com/o/app) unless a test says otherwise.
  const same = { browser: listingBrowser(`${HOME}/work/new`, () => ['app']) };
  const other = { browser: listingBrowser(`${HOME}/work/new`, () => ['lib']) };
  const empty = { browser: listingBrowser(`${HOME}/work/new`, () => []) };
  const move = (over: Awaited<ReturnType<typeof setup>>, scan: typeof same, body: Record<string, unknown> = {}) =>
    moveRoute(over.registry, scan, over.machine)(callWith({ folder: `${HOME}/work/new`, ...body }, { id: over.old }));

  test('the same repository in the new folder moves without a question', async () => {
    const over = await setup();
    expect(answer(await move(over, same)).status).toBe(200);
    expect(over.store.file.projects.find(project => project.id === over.old)?.path).toBe(`${HOME}/work/new`);
  });

  test('another repository is refused in a sentence naming both, and nothing moves', async () => {
    const over = await setup();
    const refused = await failure(() => move(over, other));
    expect(refused).toMatchObject({ status: 422, code: 'different_repo' });
    expect((refused as { message?: string }).message).toBe(
      "This folder has no verified repository at app; the project's was github.com/o/app. Move anyway?",
    );
    expect(over.store.file.projects.find(project => project.id === over.old)?.path).toBe(`${HOME}/work/old`);
    expect(over.changes).toEqual([]);
  });

  test('a folder with no repository is refused too, saying so', async () => {
    const over = await setup();
    const refused = await failure(() => move(over, empty));
    expect(refused).toMatchObject({ status: 422, code: 'different_repo' });
    expect((refused as { message?: string }).message).toBe(
      "This folder has no verified repository at app; the project's was github.com/o/app. Move anyway?",
    );
  });

  test('the person’s yes moves it anyway, and the accounts follow the id', async () => {
    const over = await setup();
    const got = answer(await move(over, other, { confirmDifferent: true }));
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ id: over.old, path: `${HOME}/work/new`, accounts: [ACCOUNT] });
  });

  test('a project without a known remote or root commit requires confirmation', async () => {
    const over = await setup();
    await over.registry.recordRepos(over.old, [{ path: 'app' }], true);
    expect(await failure(() => move(over, other))).toMatchObject({ code: 'different_repo' });
  });

  test('an incomplete scan needs confirmation', async () => {
    const over = await setup();
    const unseen = { browser: { ...empty.browser, leaf: async () => 'missing' as const } };
    expect(await failure(() => move(over, unseen as typeof same))).toMatchObject({ code: 'different_repo' });
  });

  test('a failed scan needs confirmation', async () => {
    const over = await setup();
    const broken = { browser: { ...same.browser, home: async () => Promise.reject(new Error('no disk')) } };
    expect(await failure(() => move(over, broken as typeof same))).toMatchObject({ code: 'different_repo' });
  });

  test('a folder outside the home that the daemon cannot decide on is refused with the gate’s own words, and nothing moves', async () => {
    const over = await solo();
    await over.registry.recordRepos(over.old, [{ path: 'app', remote: 'https://github.com/o/app' }], true);
    const refused = await failure(() =>
      moveRoute(over.registry, same, over.machine)(callWith({ folder: '/srv/lib' }, { id: over.old })),
    );
    expect((refused as { message?: string }).message).toContain('cannot decide filesystem.configure');
    expect(over.store.file.projects.find(project => project.id === over.old)?.path).toBe(`${HOME}/work/old`);
  });

  test('a folder another project owns is refused as that, before anyone is asked about its repository', async () => {
    const over = await setup();
    const refused = await failure(() => move(over, other, { folder: `${HOME}/work/other` }));
    expect(refused).toMatchObject({ status: 422, code: 'repo_clash' });
  });
});

describe('POST /v1/projects/:id/move — linked worktrees', () => {
  const scan = { browser: listingBrowser(`${HOME}/work/new`, () => ['app']) };

  test('collects worktrees from every discovered clone even when the scan groups their remote', async () => {
    const over = await setup();
    const browser = listingBrowser(`${HOME}/work/new`, () => ['app', 'second']);
    const sameClones = {
      ...browser,
      open: async (...args: Parameters<typeof browser.open>) => {
        const opened = await browser.open(...args);
        return opened.ok
          ? {
              ...opened,
              folder: {
                ...opened.folder,
                readText: async (path: string, limit: number) =>
                  (await opened.folder.readText(path, limit))?.replace('/o/second', '/o/app'),
              },
            }
          : opened;
      },
    };
    const reports = [
      { path: '/linked/second', command: 'git --git-dir /new/second/.git worktree repair /linked/second' },
    ];
    const calls: string[] = [];
    const folders = {
      repairWorktrees: async (root: string) => {
        calls.push(root);
        return root.endsWith('/second') ? { repaired: 0, left: 1, reports } : { repaired: 0, left: 0 };
      },
    };
    const got = answer(
      await moveRoute(
        over.registry,
        { browser: sameClones },
        folders,
      )(callWith({ folder: `${HOME}/work/new` }, { id: over.old })),
    );
    expect((got.json.repos as unknown[]).length).toBe(1);
    expect(calls).toEqual([`${HOME}/work/new/app`, `${HOME}/work/new/second`, `${HOME}/work/new`]);
    expect(got.json.worktrees).toEqual({ repaired: 0, left: 1, reports });
  });

  test('a warning cannot be replaced with a command when multiple inspections report the same path', async () => {
    const over = await setup();
    const path = '/linked/uncertain';
    for (const warningFirst of [true, false]) {
      await over.registry.move(over.old, `${HOME}/work/old`);
      const got = answer(
        await moveRoute(over.registry, scan, {
          repairWorktrees: async root => ({
            repaired: 0,
            left: 1,
            reports: [
              root.endsWith('/app') === warningFirst
                ? { path, reason: 'Cannot verify ownership.' }
                : { path, command: 'git worktree repair' },
            ],
          }),
        })(callWith({ folder: `${HOME}/work/new` }, { id: over.old })),
      );
      expect(got.json.worktrees).toEqual({
        repaired: 0,
        left: 1,
        reports: [{ path, reason: 'Cannot verify ownership.' }],
      });
    }
  });

  test('git worktree repair runs for each repository of the moved project, and the answer counts them', async () => {
    const over = await setup();
    const spoken = fakeMachine([], {}, [], { repairs: { [`${HOME}/work/new/app`]: { repaired: 2, left: 1 } } });
    const got = answer(
      await moveRoute(over.registry, scan, spoken)(callWith({ folder: `${HOME}/work/new` }, { id: over.old })),
    );
    expect(got.json.worktrees).toEqual({ repaired: 2, left: 1 });
    expect(spoken.calls).toEqual([`repairWorktrees ${HOME}/work/new/app`, `repairWorktrees ${HOME}/work/new`]);
  });

  test('a project that is itself the repository repairs at its own folder', async () => {
    const over = await setup();
    await over.registry.recordRepos(over.old, [{ path: '.', remote: 'https://github.com/o/app' }], true);
    const spoken = fakeMachine();
    const itself = { browser: listingBrowser(`${HOME}/work/new`, () => []) };
    const got = answer(
      await moveRoute(
        over.registry,
        { browser: { ...itself.browser, leaf: async () => 'missing' as const } },
        spoken,
        undefined,
      )(callWith({ folder: `${HOME}/work/new`, confirmDifferent: true }, { id: over.old })),
    );
    expect(got.json.worktrees).toEqual({ repaired: 0, left: 0 });
    expect(spoken.calls.length).toBeGreaterThan(0);
  });

  test('the same folder repairs nothing and says nothing of worktrees', async () => {
    const over = await setup();
    const spoken = fakeMachine();
    const got = answer(
      await moveRoute(over.registry, scan, spoken)(callWith({ folder: `${HOME}/work/old` }, { id: over.old })),
    );
    expect(got.json.worktrees).toBeUndefined();
    expect(spoken.calls).toEqual([]);
  });
});

describe('GET /v1/projects/:id/folder', () => {
  test('says whether the registered folder is still a folder', async () => {
    const { registry, old, machine: disk } = await setup();
    const route = folderRoute(registry, disk);
    expect(answer(await route(callWith(undefined, { id: old }))).json).toEqual({ present: true });
    disk.directories.delete(`${HOME}/work/old`);
    expect(answer(await route(callWith(undefined, { id: old }))).json).toEqual({ present: false });
  });

  test('a bad id is 400 and a project nobody holds is 404', async () => {
    const { registry, machine: disk } = await setup();
    const route = folderRoute(registry, disk);
    expect(await failure(() => route(callWith(undefined, { id: 'nope' })))).toMatchObject({ status: 400 });
    expect(
      await failure(() => route(callWith(undefined, { id: '00000000-0000-4000-8000-0000000000ff' }))),
    ).toMatchObject({ status: 404, code: 'not-found' });
  });
});
