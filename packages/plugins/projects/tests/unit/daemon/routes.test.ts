import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { MAX_PROJECT_JOBS, type ProjectInfo, ProjectPathMustBeAbsoluteMessage } from '../../../contract/index.ts';
import { moveRoute } from '../../../daemon/features/repos/move.ts';
import { listRoute, registerRoute, renameRoute } from '../../../daemon/lib/routes.ts';
import { fakeMachine, registryOver, testJobs } from './support.ts';

const callWith = (body: unknown, params: Record<string, string> = {}): CallContext =>
  ({
    request: { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) },
    params: new Map(Object.entries(params)),
  }) as unknown as CallContext;

const answer = (response: { readonly status: number; readonly body: unknown }) => ({
  status: response.status,
  json: JSON.parse(String(response.body)) as unknown,
});

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string; message: string };
  }
  throw new Error('the route answered');
};

const over = (directories: readonly string[] = ['/work/alpha']) => registryOver(fakeMachine(directories));

describe('GET /v1/projects', () => {
  test('answers the registered folders, oldest first', async () => {
    const { registry } = over(['/work/alpha', '/work/beta']);
    await registry.register({ kind: 'existing-folder', path: '/work/alpha' });
    await registry.register({ kind: 'existing-folder', path: '/work/beta' });
    const listed = answer(await listRoute(registry)(callWith(undefined)));
    expect(listed.status).toBe(200);
    expect((listed.json as ProjectInfo[]).map(project => project.path)).toEqual(['/work/alpha', '/work/beta']);
  });
});

describe('POST /v1/projects', () => {
  test('registers the folder and answers its record', async () => {
    const { registry, said } = over();
    const registered = answer(
      await registerRoute(registry, testJobs())(callWith({ kind: 'existing-folder', path: '/work/alpha' })),
    );
    expect(registered.status).toBe(200);
    expect(registered.json).toMatchObject({ name: 'alpha', path: '/work/alpha', source: 'existing-folder' });
    expect(said).toHaveLength(1);
  });

  test('a sole relative-path failure is a request the daemon refuses: 422 with the registration code', async () => {
    const { registry, machine } = over();
    const refusal = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ kind: 'existing-folder', path: 'alpha' })),
    );
    expect(refusal).toMatchObject({
      status: 422,
      code: 'project_registration_failed',
    });
    expect(refusal.message).toContain(ProjectPathMustBeAbsoluteMessage);
    expect(machine.calls).toEqual([]);
  });

  test('any other malformed body stays a 400, even with a relative path in it', async () => {
    const { registry } = over();
    const route = registerRoute(registry, testJobs());
    expect(await failure(() => route(callWith({ kind: 'nonsense' })))).toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(await failure(() => route(callWith({ kind: 'nonsense', path: 'alpha' })))).toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(await failure(() => route(callWith({ kind: 'existing-folder', path: 7 })))).toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(await failure(() => route(callWith('{not json')))).toMatchObject({ status: 400, code: 'invalid_json' });
  });

  test('a registration the daemon refuses (no such directory) is a 422 with its own sentence', async () => {
    const { registry, store } = over();
    const refusal = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ kind: 'existing-folder', path: '/work/absent' })),
    );
    expect(refusal).toMatchObject({
      status: 422,
      code: 'project_registration_failed',
      message: 'project path is not an existing directory',
    });
    expect(store.file.projects).toEqual([]);
  });
});

describe('POST /v1/projects with kind clone', () => {
  const CLONE = { kind: 'clone', url: 'https://github.com/o/lantern.git', path: '/work/lantern' };

  test('answers 202 at once with the job in its first phase, and starts the registration in the background', async () => {
    const { registry } = over(['/work']);
    const jobs = testJobs();
    const response = answer(await registerRoute(registry, jobs)(callWith(CLONE)));
    expect(response.status).toBe(202);
    expect(response.json).toMatchObject({ kind: 'clone', phase: 'connecting' });
    await new Promise(resolve => setTimeout(resolve, 0));
    const id = (response.json as { id: string }).id;
    expect(jobs.get(id)).toMatchObject({ phase: 'done', project: { path: '/work/lantern', source: 'clone' } });
  });
  test('a full table of running jobs is a 429 in the table’s own words, and nothing is started', async () => {
    const { registry, machine } = over(['/work']);
    const jobs = testJobs();
    for (let index = 0; index < MAX_PROJECT_JOBS; index++) jobs.startClone(() => new Promise<never>(() => undefined));
    const refused = await failure(() => registerRoute(registry, jobs)(callWith(CLONE)));
    expect(refused).toMatchObject({ status: 429, code: 'too_many_jobs' });
    expect(machine.calls.some(call => call.startsWith('git clone'))).toBe(false);
  });
});

describe('POST /v1/projects with kind clone, into a folder inside a project (B5-19 S2 + S3)', () => {
  const INSIDE = { kind: 'clone', url: 'https://github.com/o/zinc.git', path: '/work/lantern/zinc' };

  test('is refused BEFORE a job starts: the same 422 inside_project naming the project, no job, no clone, no second project', async () => {
    const { registry, machine, store } = over(['/work', '/work/lantern']);
    const lantern = await registry.register({ kind: 'existing-folder', path: '/work/lantern', name: 'Lantern' });
    if (!lantern.ok) throw new Error('setup');
    const jobs = testJobs();

    const refused = (await failure(() => registerRoute(registry, jobs)(callWith(INSIDE)))) as {
      status: number;
      code: string;
      message: string;
      extra?: unknown;
    };

    expect(refused).toMatchObject({
      status: 422,
      code: 'inside_project',
      message: 'zinc is inside Lantern, which is already a project.',
    });
    expect(refused.extra).toEqual({ project: { id: lantern.value.id, name: 'Lantern' } });
    expect(machine.calls.some(call => call.startsWith('git clone'))).toBe(false);
    expect(store.file.projects.map(project => project.path)).toEqual(['/work/lantern']);
  });
  test('a job that is already running when the project lands ends failed with the same refusal, and registers nothing', async () => {
    const { registry, store } = over(['/work', '/work/lantern']);
    const jobs = testJobs();
    // The clone's own check ran (and passed) before the project existed: only the job's registration can catch it.
    const started = jobs.startClone(async report => {
      await registry.register({ kind: 'existing-folder', path: '/work/lantern', name: 'Lantern' });
      return await registry.register(
        { kind: 'clone', url: 'https://github.com/o/zinc.git', path: '/work/lantern/zinc' },
        report,
      );
    });
    if (!started.ok) throw new Error('setup');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(jobs.get(started.value.id)).toMatchObject({
      phase: 'failed',
      refusal: { code: 'inside_project', project: { name: 'Lantern' } },
    });
    expect(store.file.projects.map(project => project.path)).toEqual(['/work/lantern']);
  });
});

describe('PATCH /v1/projects/:id (B5-19 S11)', () => {
  const setup = async () => {
    const { registry, store, said } = over();
    const added = await registry.register({ kind: 'existing-folder', path: '/work/alpha' });
    if (!added.ok) throw new Error('setup');
    return { registry, store, said, added: added.value, params: { id: encodeURIComponent(added.value.id) } };
  };

  test('renames the project and answers the record: the id, folder, source and time are the same', async () => {
    const { registry, store, added, params } = await setup();
    const renamed = answer(await renameRoute(registry)(callWith({ name: '  Alpha two  ' }, params)));
    expect(renamed.status).toBe(200);
    // A new name is a new handle, and the old one stays as an alias.
    const expected = { ...added, name: 'Alpha two', handle: 'alpha-two', aliases: ['alpha'] };
    expect(renamed.json).toEqual(expected);
    expect(store.file.projects).toEqual([expected]);
  });

  test('announces nothing: a rename is not a new project and not a gone one', async () => {
    const { registry, said, params } = await setup();
    const before = said.length;
    await renameRoute(registry)(callWith({ name: 'Other' }, params));
    expect(said.length).toBe(before);
  });

  test('a blank name, a missing name and an extra field are 400, and nothing is written', async () => {
    const { registry, store, added, params } = await setup();
    const route = renameRoute(registry);
    for (const body of [{ name: '   ' }, { name: '' }, {}, { name: 7 }, { name: 'ok', path: '/elsewhere' }])
      expect(await failure(() => route(callWith(body, params)))).toMatchObject({
        status: 400,
        code: 'invalid_request',
      });
    expect(store.file.projects).toEqual([added]);
  });

  test('an id that is not a project id is 400 before the body is read', async () => {
    const { registry } = over();
    expect(await failure(() => renameRoute(registry)(callWith({ name: 'x' }, { id: 'not-an-id' })))).toMatchObject({
      status: 400,
      code: 'invalid_project_id',
    });
  });

  test('a well-formed id nobody holds is 404 not-found', async () => {
    const { registry } = over();
    expect(
      await failure(() =>
        renameRoute(registry)(callWith({ name: 'x' }, { id: '00000000-0000-4000-8000-0000000000ff' })),
      ),
    ).toMatchObject({ status: 404, code: 'not-found' });
  });
});

describe('POST /v1/projects at the home folder', () => {
  const home = ['/home/owner', '/home/owner/x'];
  test('a folder under a project stored at the home folder is added; the home folder itself is a 422', async () => {
    const { registry, store } = over(home);
    store.file = {
      ...store.file,
      projects: [
        {
          id: '00000000-0000-4000-8000-0000000000aa' as never,
          name: 'owner',
          path: '/home/owner',
          source: 'existing-folder',
          createdAt: '2026-11-07T09:00:00.000Z' as never,
        },
      ],
    };
    const route = registerRoute(registry, testJobs());
    const added = answer(await route(callWith({ kind: 'existing-folder', path: '/home/owner/x' })));
    expect(added.status).toBe(200);
    const refused = await failure(() => route(callWith({ kind: 'existing-folder', path: '/home/owner' })));
    expect([refused.status, refused.code]).toEqual([422, 'home_folder']);
  });

  const asPerson = { credential: { tokenClass: 'device' }, actor: 'device:phone' };
  const asFerret = { credential: { tokenClass: 'ferret', ferret: 'f1' }, actor: 'ferret:f1' };
  const withStanding = (body: unknown, standing: object): CallContext =>
    ({ ...(callWith(body) as object), ...standing }) as unknown as CallContext;
  const audited = () => {
    const lines: AuditDraft[] = [];
    return {
      lines,
      deps: {
        home: async () => '/home/owner',
        record: () => async (draft: AuditDraft) => {
          lines.push(draft);
        },
        log: { error: () => {} },
      },
    };
  };

  test('the home folder is refused without a confirmation, in the owner’s sentence, and nothing is registered', async () => {
    const { registry } = over(home);
    const refused = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ kind: 'existing-folder', path: '/home/owner' })),
    );
    expect([refused.status, refused.code]).toEqual([422, 'home_folder']);
    expect(refused.message).toBe(
      'This is your whole home folder. Ferrets and paired devices could see every file in it. Pick a project folder inside it instead.',
    );
    expect(await registry.list()).toEqual([]);
  });

  test('the folder above the home is the same choice', async () => {
    const { registry } = over([...home, '/home']);
    const refused = await failure(() =>
      registerRoute(registry, testJobs())(callWith({ kind: 'existing-folder', path: '/home' })),
    );
    expect(refused.code).toBe('home_folder');
  });

  test('a person who confirms registers the home folder, and one audit line says so', async () => {
    const { registry } = over(home);
    const { lines, deps } = audited();
    const done = answer(
      await registerRoute(
        registry,
        testJobs(),
        deps,
      )(withStanding({ kind: 'existing-folder', path: '/home/owner', confirmHome: true }, asPerson)),
    );
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ path: '/home/owner' });
    expect(lines).toHaveLength(1);
    expect(String(lines[0]?.event)).toContain('project.home-registered');
    expect(lines[0]?.detail).toEqual({ folder: '/home/owner' });
  });

  test('an audit line that cannot be written is logged, and the registration the person asked for still stands', async () => {
    const { registry } = over(home);
    const logged: string[] = [];
    const done = answer(
      await registerRoute(registry, testJobs(), {
        home: async () => '/home/owner',
        record: () => async () => {
          throw new Error('audit store is full');
        },
        log: { error: message => logged.push(message) },
      })(withStanding({ kind: 'existing-folder', path: '/home/owner', confirmHome: true }, asPerson)),
    );
    expect(done.status).toBe(200);
    expect(logged).toEqual(['a home-folder project was registered and its audit line could not be written']);
    expect(await registry.list()).toHaveLength(1);
  });

  test('with no Gate there is nothing to audit with: the registration still stands', async () => {
    const { registry } = over(home);
    const done = answer(
      await registerRoute(registry, testJobs(), {
        home: async () => '/home/owner',
        record: () => undefined,
        log: { error: () => {} },
      })(withStanding({ kind: 'existing-folder', path: '/home/owner', confirmHome: true }, asPerson)),
    );
    expect(done.status).toBe(200);
  });

  test('a ferret that moves a project and sends the confirmation is refused before anything is looked at', async () => {
    const { registry } = over(home);
    const call = withStanding({ folder: '/home/owner', confirmHome: true }, asFerret);
    const refused = await failure(() =>
      moveRoute(
        registry,
        {} as never,
        {} as never,
      )({ ...call, params: new Map([['id', crypto.randomUUID()]]) } as never),
    );
    expect([refused.status, refused.code]).toEqual([403, 'home_folder_person_only']);
  });

  test('a ferret that sends the confirmation is refused outright, and nothing is registered or audited', async () => {
    const { registry } = over(home);
    const { lines, deps } = audited();
    const refused = await failure(() =>
      registerRoute(
        registry,
        testJobs(),
        deps,
      )(withStanding({ kind: 'existing-folder', path: '/home/owner', confirmHome: true }, asFerret)),
    );
    expect([refused.status, refused.code]).toEqual([403, 'home_folder_person_only']);
    expect(await registry.list()).toEqual([]);
    expect(lines).toEqual([]);
  });

  test('confirming a folder INSIDE the home is allowed and writes no home audit line', async () => {
    const { registry } = over(home);
    const { lines, deps } = audited();
    const done = answer(
      await registerRoute(
        registry,
        testJobs(),
        deps,
      )(withStanding({ kind: 'existing-folder', path: '/home/owner/x', confirmHome: true }, asPerson)),
    );
    expect(done.status).toBe(200);
    expect(lines).toEqual([]);
  });

  test('the port other plugins call never confirms: register(request) alone refuses the home folder', async () => {
    const { registry } = over(home);
    const refused = await registry.register({ kind: 'existing-folder', path: '/home/owner', confirmHome: true });
    expect(refused.ok).toBe(false);
    expect(refused.ok ? undefined : refused.error.code).toBe('home_folder');
  });
});
