import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  MAX_TOMBSTONES,
  type ProjectId,
  type ProjectInfo,
  type ProjectTombstone,
  type RegisterProjectRequest,
} from '../../../contract/index.ts';
import {
  archivedStartDecision,
  archivedStartMessage,
  DAMAGED_PROJECTS_START_MESSAGE,
  startDecision,
} from '../../../daemon/features/archive/start.ts';
import { archiveRoute, goneGuard, registerRoute } from '../../../daemon/lib/routes.ts';
import { fakeMachine, registryOver, testJobs } from './support.ts';

const callWith = (body: unknown, params: Record<string, string> = {}, credential?: unknown): CallContext =>
  ({
    request: { text: async () => JSON.stringify(body) },
    params: new Map(Object.entries(params)),
    ...(credential === undefined ? {} : { credential }),
  }) as unknown as CallContext;

const json = (response: { readonly body: unknown }) => JSON.parse(String(response.body)) as Record<string, unknown>;

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('the route answered');
};

const NOW = '2026-11-07T09:00:00.000Z' as Instant;
const UNKNOWN = '00000000-0000-4000-8000-0000000000ff' as ProjectId;
const existing = (path: string): RegisterProjectRequest => ({ kind: 'existing-folder', path });

/** A registry with one project registered at `/work/alpha`, then deleted. */
const withDeleted = async (remotes: Record<string, string> = {}, folder = '/work/alpha') => {
  const over = registryOver(fakeMachine([folder, '/work/other'], {}, [], { remotes }));
  const added = await over.registry.register(existing(folder));
  if (!added.ok) throw new Error('not registered');
  await over.registry.recordRepos(added.value.id, [{ path: '.', remote: 'https://github.com/AcmeHarbor/zinc' }], true);
  await over.registry.remove(added.value.id);
  return { ...over, id: added.value.id };
};

describe('archive and unarchive', () => {
  test('archiving stamps the record, repeats keep the first stamp, unarchiving takes it away', async () => {
    const { registry } = registryOver(fakeMachine(['/work/alpha']));
    const added = await registry.register(existing('/work/alpha'));
    if (!added.ok) throw new Error('not registered');
    const archived = await registry.archive(added.value.id);
    expect(archived.ok && archived.value.archivedAt).toBe(NOW);
    const again = await registry.archive(added.value.id);
    expect(again.ok && again.value.archivedAt).toBe(NOW);
    const back = await registry.unarchive(added.value.id);
    expect(back.ok && back.value.archivedAt).toBeUndefined();
    const never = await registry.unarchive(added.value.id);
    expect(never.ok && never.value.archivedAt).toBeUndefined();
  });

  test('an unknown project is not found', async () => {
    const { registry } = registryOver();
    expect((await registry.archive(UNKNOWN)).ok).toBe(false);
    expect((await registry.unarchive(UNKNOWN)).ok).toBe(false);
  });

  test('the routes answer the record and write one audit line per real change, by id only', async () => {
    const { registry } = registryOver(fakeMachine(['/work/alpha']));
    const added = await registry.register(existing('/work/alpha'));
    if (!added.ok) throw new Error('not registered');
    const lines: AuditDraft[] = [];
    const deps = { record: () => async (draft: AuditDraft) => void lines.push(draft), log: { error: () => undefined } };
    const params = { id: added.value.id };
    const archived = json(await archiveRoute(registry, deps, true)(callWith(undefined, params)));
    expect(archived.archivedAt).toBe('2026-11-07T09:00:00.000Z');
    await archiveRoute(registry, deps, true)(callWith(undefined, params));
    const unarchived = json(await archiveRoute(registry, deps, false)(callWith(undefined, params)));
    expect(unarchived.archivedAt).toBeUndefined();
    await archiveRoute(registry, deps, false)(callWith(undefined, params));
    expect(lines.map(line => String(line.event))).toEqual([
      expect.stringContaining('archived'),
      expect.stringContaining('unarchived'),
    ]);
    expect(lines.every(line => line.subject === added.value.id && line.detail === undefined)).toBe(true);
  });

  test('a missing audit door writes nothing, and a line that cannot be written never undoes the change', async () => {
    const { registry } = registryOver(fakeMachine(['/work/alpha']));
    const added = await registry.register(existing('/work/alpha'));
    if (!added.ok) throw new Error('not registered');
    const params = { id: added.value.id };
    const quiet = { record: () => undefined, log: { error: () => undefined } };
    expect(json(await archiveRoute(registry, quiet, true)(callWith(undefined, params))).archivedAt).toBeDefined();
    const broken: string[] = [];
    const failing = {
      record: () => async () => {
        throw new Error('disk');
      },
      log: { error: (message: string) => void broken.push(message) },
    };
    expect(json(await archiveRoute(registry, failing, false)(callWith(undefined, params))).archivedAt).toBeUndefined();
    expect(broken).toHaveLength(1);
  });

  test('a bad or unknown id is refused', async () => {
    const { registry } = registryOver();
    const deps = { record: () => undefined, log: { error: () => undefined } };
    const route = archiveRoute(registry, deps, true);
    expect(await failure(() => route(callWith(undefined, { id: 'nope' })))).toMatchObject({
      status: 400,
      code: 'invalid_project_id',
    });
    expect(await failure(() => route(callWith(undefined, { id: UNKNOWN })))).toMatchObject({
      status: 404,
      code: 'not-found',
    });
  });
});

describe('a deleted project leaves a tombstone', () => {
  test('its id, name, folder, repository addresses and the time', async () => {
    const { registry, store, id } = await withDeleted();
    expect(store.file.projects).toEqual([]);
    expect(store.file.tombstones).toEqual([
      {
        id,
        name: 'alpha',
        handle: 'alpha',
        folder: '/work/alpha',
        repos: ['https://github.com/AcmeHarbor/zinc'],
        deletedAt: NOW,
      },
    ]);
    expect((await registry.tombstone(id))?.name).toBe('alpha');
    expect(await registry.tombstone(UNKNOWN)).toBeUndefined();
  });

  test('a project with no repository address leaves none, and only the newest tombstones are kept', async () => {
    const over = registryOver(fakeMachine(['/work/alpha']));
    const added = await over.registry.register(existing('/work/alpha'));
    if (!added.ok) throw new Error('not registered');
    const old: ProjectTombstone[] = Array.from({ length: MAX_TOMBSTONES }, (_, at) => ({
      id: `10000000-0000-4000-8000-${at.toString(16).padStart(12, '0')}` as ProjectId,
      name: `old-${at}`,
      folder: `/old/${at}`,
      repos: [],
      deletedAt: '2026-01-01T00:00:00.000Z' as Instant,
    }));
    over.store.file = { ...over.store.file, tombstones: old };
    await over.registry.remove(added.value.id);
    const kept = over.store.file.tombstones ?? [];
    expect(kept).toHaveLength(MAX_TOMBSTONES);
    expect(kept.at(-1)).toMatchObject({ id: added.value.id, repos: [] });
    expect(kept[0]?.name).toBe('old-1');
  });
});

describe('every project route answers "gone" for a deleted id', () => {
  test('a 404 for a deleted id becomes a 410 naming it; any other answer is untouched', async () => {
    const { registry, id } = await withDeleted();
    const missing = async (): Promise<never> => {
      throw new ApiError(404, 'no project', 'not-found');
    };
    const gone = await failure(() => goneGuard(registry, missing)(callWith(undefined, { id })));
    expect(gone).toMatchObject({ status: 410, code: 'gone' });
    expect(gone.message).toContain('alpha');
    const neverKnown = await failure(() => goneGuard(registry, missing)(callWith(undefined, { id: UNKNOWN })));
    expect(neverKnown).toMatchObject({ status: 404, code: 'not-found' });
    const notAProject = await failure(() => goneGuard(registry, missing)(callWith(undefined, { id: 'a-job' })));
    expect(notAProject).toMatchObject({ status: 404 });
    const refused = async (): Promise<never> => {
      throw new ApiError(422, 'no', 'x');
    };
    expect(await failure(() => goneGuard(registry, refused)(callWith(undefined, { id })))).toMatchObject({
      status: 422,
    });
    const broken = async (): Promise<never> => {
      throw new Error('disk');
    };
    expect((await failure(() => goneGuard(registry, broken)(callWith(undefined, { id })))).message).toBe('disk');
    const fine = async () => ({ status: 200, body: '{}' }) as never;
    expect((await goneGuard(registry, fine)(callWith(undefined, { id }))).status).toBe(200);
  });
});

describe('adding what a deleted project had', () => {
  test('the same folder matches; a folder that is already a project, or never was one, matches nothing', async () => {
    const { registry } = await withDeleted();
    expect(await registry.restoreOffer(existing('/work/alpha'))).toMatchObject({ name: 'alpha' });
    expect(
      await registry.restoreOffer({ kind: 'new-folder', path: '/work/alpha', initializeGit: false }),
    ).toMatchObject({
      name: 'alpha',
    });
    expect(await registry.restoreOffer(existing('/work/other'))).toBeUndefined();
    expect(await registry.restoreOffer(existing('relative'))).toBeUndefined();
    const other = await registry.register(existing('/work/other'));
    expect(other.ok).toBe(true);
    expect(await registry.restoreOffer(existing('/work/other'))).toBeUndefined();
  });

  test('a clone address or the remote of the folder matches the repositories it knew, however it is spelled', async () => {
    const { registry } = await withDeleted({ '/work/other': 'git@GitHub.com:acmeharbor/zinc.git' });
    expect(
      await registry.restoreOffer({
        kind: 'clone',
        url: 'https://github.com/acmeharbor/zinc.git',
        path: '/work/fresh',
      }),
    ).toMatchObject({ name: 'alpha' });
    expect(await registry.restoreOffer(existing('/work/other'))).toMatchObject({ name: 'alpha' });
    expect(
      await registry.restoreOffer({ kind: 'clone', url: 'https://github.com/acmeharbor/argon', path: '/work/fresh' }),
    ).toBeUndefined();
  });

  test('a registry with no deleted project offers nothing without reading folders', async () => {
    const { registry, machine } = registryOver(fakeMachine(['/work/alpha']));
    expect(await registry.restoreOffer(existing('/work/alpha'))).toBeUndefined();
    expect(machine.calls).toEqual([]);
  });

  test('bringing a board back reuses its id and name and spends the tombstone', async () => {
    const { registry, store, id, said } = await withDeleted();
    const back = await registry.register({ ...existing('/work/alpha'), restore: id });
    expect(back.ok && back.value).toMatchObject({ id, name: 'alpha', path: '/work/alpha' });
    expect(store.file.tombstones).toBeUndefined();
    expect(said.filter(line => line === `registered ${id}`)).toHaveLength(2);
    expect(await registry.tombstone(id)).toBeUndefined();
  });

  test('a name typed by the person wins over the deleted one', async () => {
    const { registry, id } = await withDeleted();
    const back = await registry.register({ ...existing('/work/alpha'), name: 'Alpha II', restore: id });
    expect(back.ok && back.value.name).toBe('Alpha II');
  });

  test('starting fresh makes a new id and keeps the tombstone, so the old id stays gone', async () => {
    const { registry, store, id } = await withDeleted();
    const fresh = await registry.register({ ...existing('/work/alpha'), restore: 'fresh' });
    expect(fresh.ok && fresh.value.id).not.toBe(id);
    expect(store.file.tombstones?.map(tombstone => tombstone.id)).toEqual([id]);
  });

  test('a board that is no longer remembered cannot come back', async () => {
    const { registry, store } = await withDeleted();
    const refused = await registry.register({ ...existing('/work/alpha'), restore: UNKNOWN });
    expect(!refused.ok && refused.error.message).toContain('no longer remembered');
    expect(store.file.projects).toEqual([]);
  });

  test('a restore for a folder that is already a project answers that project and spends nothing', async () => {
    const { registry, store, id } = await withDeleted();
    const first = await registry.register({ ...existing('/work/alpha'), restore: 'fresh' });
    const again = await registry.register({ ...existing('/work/alpha'), restore: id });
    expect(again.ok && first.ok && again.value.id === first.value.id).toBe(true);
    expect(store.file.tombstones).toHaveLength(1);
  });
});

describe('POST /v1/projects offers a deleted board back', () => {
  const person = { tokenClass: 'host' };
  const ferret = { tokenClass: 'ferret', principal: { holder: 'ferret-1' } };

  test('a person who adds the old folder is asked, and nothing is made', async () => {
    const { registry, store } = await withDeleted();
    const refusal = await failure(() =>
      registerRoute(registry, testJobs())(callWith(existing('/work/alpha'), {}, person)),
    );
    expect(refusal).toMatchObject({ status: 409, code: 'tombstone_match' });
    expect(refusal.extra).toMatchObject({ tombstone: { name: 'alpha' } });
    expect(store.file.projects).toEqual([]);
  });

  test('bringing it back registers under the old id and audits it by id', async () => {
    const { registry, id } = await withDeleted();
    const lines: AuditDraft[] = [];
    const deps = {
      home: async () => '/home/owner',
      record: () => async (draft: AuditDraft) => void lines.push(draft),
      log: { error: () => undefined },
    };
    const answered = await registerRoute(
      registry,
      testJobs(),
      deps,
    )(callWith({ ...existing('/work/alpha'), restore: id }, {}, person));
    expect(json(answered).id).toBe(id);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ subject: id });
    expect(String(lines[0]?.event)).toContain('restored');
  });

  test('a person naming a deleted id for a folder it was not offered for is refused, and nothing is made', async () => {
    const { registry, id, store } = await withDeleted();
    const refused = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ ...existing('/work/other'), restore: id }, {}, person)),
    );
    expect(refused).toMatchObject({ status: 422, code: 'project_registration_failed' });
    expect(refused.message).toContain('Start fresh instead');
    expect(store.file.projects).toEqual([]);
    expect(await registry.tombstone(id)).toBeDefined();
    const unknown = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ ...existing('/work/alpha'), restore: UNKNOWN }, {}, person)),
    );
    expect(unknown).toMatchObject({ status: 422 });
  });

  test('starting fresh registers a new project and writes no restore line', async () => {
    const { registry, id } = await withDeleted();
    const lines: AuditDraft[] = [];
    const deps = {
      home: async () => '/home/owner',
      record: () => async (draft: AuditDraft) => void lines.push(draft),
      log: { error: () => undefined },
    };
    const answered = await registerRoute(
      registry,
      testJobs(),
      deps,
    )(callWith({ ...existing('/work/alpha'), restore: 'fresh' }, {}, person));
    expect(json(answered).id).not.toBe(id);
    expect(lines).toEqual([]);
  });

  test('a ferret registering the old folder starts fresh without being asked, and cannot bring a board back', async () => {
    const { registry, id } = await withDeleted();
    const quietly = await registerRoute(registry, testJobs())(callWith(existing('/work/alpha'), {}, ferret));
    expect(json(quietly).id).not.toBe(id);
    const refused = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ ...existing('/work/other'), restore: id }, {}, ferret)),
    );
    expect(refused).toMatchObject({ status: 403, code: 'restore_person_only' });
  });

  test('a clone of a deleted project is asked about before its job starts', async () => {
    const { registry } = await withDeleted();
    const refusal = await failure(() =>
      registerRoute(
        registry,
        testJobs(),
      )(callWith({ kind: 'clone', url: 'https://github.com/AcmeHarbor/zinc', path: '/work/zinc' }, {}, person)),
    );
    expect(refusal).toMatchObject({ status: 409, code: 'tombstone_match' });
  });

  test('a clone brought back keeps the old id once its job is done', async () => {
    const { registry, id } = await withDeleted();
    const lines: AuditDraft[] = [];
    const deps = {
      home: async () => '/home/owner',
      record: () => async (draft: AuditDraft) => void lines.push(draft),
      log: { error: () => undefined },
    };
    const started = await registerRoute(
      registry,
      testJobs(),
      deps,
    )(
      callWith(
        { kind: 'clone', url: 'https://github.com/AcmeHarbor/zinc', path: '/work/zinc', restore: id },
        {},
        person,
      ),
    );
    expect(started.status).toBe(202);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await registry.find(id))?.path).toBe('/work/zinc');
    expect(lines).toHaveLength(1);
  });
});

const project = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: id as ProjectId,
    name: path.split('/').pop() ?? path,
    path,
    source: 'existing-folder',
    createdAt: '2026-11-07T09:00:00.000Z' as Instant,
    ...extra,
  }) as ProjectInfo;

describe('a new ferret in an archived project', () => {
  const archivedAt = '2026-11-07T10:00:00.000Z' as Instant;
  const live = project('11111111-1111-4111-8111-111111111111', '/work/live');
  const old = project('22222222-2222-4222-8222-222222222222', '/work/old', {
    archivedAt,
    git: { commonDirectory: '/work/old/.git' },
    repos: [
      {
        path: 'api',
        checkouts: 2,
        checkoutPaths: ['api', 'api-2'],
        commonDirectories: ['/main/api/.git'],
      },
    ],
    extraRepos: [{ path: '/elsewhere/tool', commonDirectory: '/elsewhere/tool/.git', addedAt: archivedAt }],
  });
  const projects = [live, old];
  /** No repository anywhere: the only disk question the check asks. */
  const nowhere = async (): Promise<string | undefined> => undefined;
  const decide = async (input: Parameters<typeof archivedStartDecision>[1], commonOf = nowhere) =>
    await archivedStartDecision(projects, input, commonOf);

  test('is refused, with the way to unarchive', async () => {
    const decision = await decide({ folder: '/work/old/sub', by: 'owner' });
    expect(decision).toEqual({ allow: false, reason: archivedStartMessage(old) });
    expect(archivedStartMessage(old)).toContain('fy project unarchive "old"');
  });

  test('is refused in a repository from elsewhere and where the real folder is the archived one', async () => {
    expect((await decide({ folder: '/elsewhere/tool', by: 'ferret' })).allow).toBe(false);
    expect((await decide({ folder: '/tmp/link', realFolder: '/work/old', by: 'owner' })).allow).toBe(false);
  });

  test('is refused in a checkout filed under the project’s worktree folder', async () => {
    const group = '22222222-2222-4222-8222-222222222222';
    const filed = `/work/old-worktrees/${group}/repo/branch`;
    expect((await decide({ folder: filed, by: 'owner' })).allow).toBe(false);
    expect((await decide({ folder: '/work/other-worktrees/zzz/repo/branch', by: 'owner' })).allow).toBe(true);
  });

  test('is allowed for a resume, in a live project, outside every project, and when the deepest holder is live', async () => {
    expect((await decide({ folder: '/work/old', by: 'resume' })).allow).toBe(true);
    expect((await decide({ folder: '/work/live/x', by: 'owner' })).allow).toBe(true);
    expect((await decide({ folder: '/somewhere', by: 'owner' })).allow).toBe(true);
    const around = project('33333333-3333-4333-8333-333333333333', '/work', { archivedAt });
    expect((await archivedStartDecision([around, live], { folder: '/work/live/x', by: 'owner' }, nowhere)).allow).toBe(
      true,
    );
    expect((await archivedStartDecision([around, live], { folder: '/work/else', by: 'owner' }, nowhere)).allow).toBe(
      false,
    );
  });

  test('is refused in a hand-made worktree of an archived project’s repository, wherever it sits', async () => {
    // `git worktree add ~/scratch/x` of the archived project's own repository, of a clone it holds, of a work tree whose main
    // sits elsewhere, and of a repository from elsewhere: every one shares a common directory the project owns.
    for (const common of ['/work/old/.git', '/work/old/api-2/.git', '/main/api/.git', '/elsewhere/tool/.git']) {
      const decision = await decide({ folder: '/home/owner/scratch/x', by: 'owner' }, async () => common);
      expect(decision).toEqual({ allow: false, reason: archivedStartMessage(old) });
    }
  });

  test('a hand-made worktree of a LIVE repository under an archived broad project is allowed; of an archived one under a live broad project is refused', async () => {
    const wideLive = project('44444444-4444-4444-8444-444444444444', '/home/k');
    const wideArchived = project('55555555-5555-4555-8555-555555555555', '/home/k', { archivedAt });
    const liveRepo = project('66666666-6666-4666-8666-666666666666', '/work/repo', {
      git: { commonDirectory: '/work/repo/.git' },
    });
    const oldRepo = project('77777777-7777-4777-8777-777777777777', '/work/oldrepo', {
      archivedAt,
      git: { commonDirectory: '/work/oldrepo/.git' },
    });
    const at = (list: readonly ProjectInfo[], common: string) =>
      archivedStartDecision(list, { folder: '/home/k/scratch/wt', by: 'owner' }, async () => common);
    expect((await at([wideArchived, liveRepo], '/work/repo/.git')).allow).toBe(true);
    expect(await at([wideLive, oldRepo], '/work/oldrepo/.git')).toEqual({
      allow: false,
      reason: archivedStartMessage(oldRepo),
    });
  });

  test('is allowed in a worktree of a live repository or of none, and asks Git only when a project is archived', async () => {
    expect((await decide({ folder: '/home/owner/scratch/x', by: 'owner' }, async () => '/other/.git')).allow).toBe(
      true,
    );
    const asked: string[] = [];
    const allLive = async (folder: string) =>
      await archivedStartDecision([live], { folder, by: 'owner' }, async each => {
        asked.push(each);
        return '/other/.git';
      });
    expect((await allLive('/home/owner/scratch/x')).allow).toBe(true);
    expect(asked).toEqual([]);
    // A folder Git cannot read is just a folder nobody holds.
    expect(
      (
        await decide({ folder: '/home/owner/scratch/y', by: 'owner' }, async () => {
          throw new Error('git is gone');
        })
      ).allow,
    ).toBe(true);
  });
});

describe('a start when the projects file cannot be read', () => {
  const nowhere = async (): Promise<string | undefined> => undefined;
  const damaged = async (): Promise<readonly ProjectInfo[]> => {
    throw new Error('the project registry is damaged and cannot be read');
  };

  test('is refused with a sentence that names the file and the way out, not "failed while deciding"', async () => {
    const decision = await startDecision(damaged, { folder: '/work/any', by: 'owner' }, nowhere);
    expect(decision).toEqual({ allow: false, reason: DAMAGED_PROJECTS_START_MESSAGE });
    expect(DAMAGED_PROJECTS_START_MESSAGE).toContain('state/projects/projects.json');
    expect(DAMAGED_PROJECTS_START_MESSAGE).toContain('move the file aside');
  });

  test('lets a resume through without reading the file, and judges a readable one as before', async () => {
    expect(await startDecision(damaged, { folder: '/work/any', by: 'resume' }, nowhere)).toEqual({ allow: true });
    const old = project('22222222-2222-4222-8222-222222222222', '/work/old', {
      archivedAt: '2026-11-07T10:00:00.000Z' as Instant,
    });
    expect((await startDecision(async () => [old], { folder: '/work/old', by: 'owner' }, nowhere)).allow).toBe(false);
    expect((await startDecision(async () => [old], { folder: '/work/else', by: 'owner' }, nowhere)).allow).toBe(true);
  });
});
