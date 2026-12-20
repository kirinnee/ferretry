import { describe, expect, test } from 'bun:test';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import {
  alreadyRegistered,
  CLONE_FORGOTTEN,
  CLONE_STOPPED,
  fetchJob,
  fetchProjects,
  insideProjectOf,
  JOB_POLL_MS,
  FOLDER_ROUTE,
  JOB_ROUTE,
  MOVE_ROUTE,
  moveProject,
  readFolderStatus,
  startClone,
  LIST_ROUTE,
  REGISTER_ROUTE,
  REMOVE_ROUTE,
  registerProject,
  removeProject,
  RENAME_ROUTE,
  renameProject,
  SCAN_ROUTE,
  scanProjectRepos,
} from '../../../app/lib/projects-api.ts';
import type { ProjectId, ProjectInfo } from '../../../contract/index.ts';

const record: Record<string, unknown> = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'ferretry',
  path: '/work/ferretry',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  git: { commonDirectory: '/work/ferretry/.git' },
};

/** A clone job as the daemon answers it. */
const JOB: Record<string, unknown> = {
  id: '55555555-5555-4555-8555-555555555555',
  kind: 'clone',
  phase: 'connecting',
  startedAt: '2026-12-12T09:00:00.000Z',
};

/** A client that records every call and answers with `answer(route)`. */
function client(answer: (route: string, init?: unknown) => unknown) {
  const calls: { route: string; init?: unknown }[] = [];
  const fake: ProjectsClient = {
    call: (async (route: string, init?: unknown) => {
      calls.push({ route, init });
      const out = answer(route, init);
      if (out instanceof Error) throw out;
      return out;
    }) as ProjectsClient['call'],
  };
  return { fake, calls };
}

describe('registerProject', () => {
  test('POSTs the parsed request through the guarded client and answers with the record', async () => {
    const { fake, calls } = client(() => record);

    const project = await registerProject(fake, { kind: 'existing-folder', path: '/work/ferretry' });

    expect(calls).toEqual([
      { route: REGISTER_ROUTE, init: { body: { kind: 'existing-folder', path: '/work/ferretry' } } },
    ]);
    expect(project.id as string).toBe(record.id as string);
    expect(project.git?.commonDirectory).toBe('/work/ferretry/.git');
  });

  test('sends the new-folder arm with its git flag, the clone arm with its URL, and the confirmation with a path only', async () => {
    // a clone is a job: the daemon answers the job, here already done
    const { fake, calls } = client((_route, init) =>
      (init as { body?: { kind?: string } } | undefined)?.body?.kind === 'clone'
        ? { ...JOB, phase: 'done', project: { ...record, source: 'clone' } }
        : { ...record, source: 'new-folder' },
    );

    await registerProject(fake, { kind: 'new-folder', path: '/work/fresh', initializeGit: true });
    await registerProject(fake, { kind: 'clone', url: 'https://github.com/you/p.git', path: '/work/p', name: 'p' });
    await registerProject(fake, { kind: 'confirmed-discovery', path: '/work/seen' });

    expect(calls.map(call => (call.init as { body: unknown }).body)).toEqual([
      { kind: 'new-folder', path: '/work/fresh', initializeGit: true },
      { kind: 'clone', url: 'https://github.com/you/p.git', path: '/work/p', name: 'p' },
      { kind: 'confirmed-discovery', path: '/work/seen' },
    ]);
  });

  test('applies the schema default so a new-folder request always states its git intent', async () => {
    const { fake, calls } = client(() => ({ ...record, source: 'new-folder' }));

    await registerProject(fake, { kind: 'new-folder', path: '/work/fresh' } as never);

    expect((calls[0]?.init as { body: { initializeGit: unknown } } | undefined)?.body.initializeGit).toBe(false);
  });

  test('refuses to send a request the contract rejects, without calling the daemon', async () => {
    const { fake, calls } = client(() => record);

    await expect(
      registerProject(fake, { kind: 'clone', url: 'git@github.com:you/p.git', path: '/work/p' }),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test('lets a daemon refusal through with its status, code and the daemon’s own sentence', async () => {
    const refusal = Object.assign(new Error('ENOENT: no such file or directory'), {
      status: 422,
      code: 'project_registration_failed',
    });
    const { fake } = client(() => refusal);

    const failure = await registerProject(fake, { kind: 'new-folder', path: '/a/b/c', initializeGit: false }).then(
      () => new Error('no refusal') as Error & { status: number; code: string },

      (reason: unknown) => reason as Error & { status: number; code: string },
    );

    expect(failure.message).toBe('ENOENT: no such file or directory');
    expect(failure.status).toBe(422);
    expect(failure.code).toBe('project_registration_failed');
  });

  test('rejects an answer that is not a project record rather than returning it', async () => {
    const { fake } = client(() => ({ name: 'ferretry', path: '/work/ferretry' }));

    await expect(registerProject(fake, { kind: 'existing-folder', path: '/work/ferretry' })).rejects.toThrow();
  });
});

describe('the registry reads and the removal', () => {
  test('lists the whole record of each row', async () => {
    const { fake, calls } = client(() => [record]);

    const rows = await fetchProjects(fake);

    expect(calls[0]?.route).toBe(LIST_ROUTE);
    expect(rows[0]).toMatchObject({ source: 'existing-folder', git: { commonDirectory: '/work/ferretry/.git' } });
  });

  test('a removal names the project in the path, sends what to do with the worktrees and answers what went', async () => {
    const { fake, calls } = client(() => ({ project: record, removed: ['/w/one'], left: [] }));

    const gone = await removeProject(fake, record.id as string, {
      worktrees: 'remove',
      accept: { unpushed: ['/w/one'], dirty: [] },
    });

    expect(calls[0]).toEqual({
      route: REMOVE_ROUTE,
      init: {
        params: { id: record.id as string },
        body: { worktrees: 'remove', accept: { unpushed: ['/w/one'], dirty: [] } },
      },
    });
    expect(gone.project.id as string).toBe(record.id as string);
    expect(gone.removed).toEqual(['/w/one']);
  });

  test('a request that is not remove or keep is refused before it is sent', async () => {
    const { fake, calls } = client(() => ({ project: record, removed: [], left: [] }));
    await expect(removeProject(fake, record.id as string, { worktrees: 'all' } as never)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('renameProject (B5-19 S11)', () => {
  test('PATCHes the new name to the project’s own path and answers the record it now holds', async () => {
    const { fake, calls } = client(() => ({ ...record, name: 'Ferretry 5' }));

    const renamed = await renameProject(fake, record.id as string, 'Ferretry 5');

    expect(calls[0]).toEqual({
      route: RENAME_ROUTE,
      init: { params: { id: record.id as string }, body: { name: 'Ferretry 5' } },
    });
    expect(renamed).toMatchObject({ id: record.id, name: 'Ferretry 5', path: '/work/ferretry' });
  });

  test('a blank name never leaves the app, and the daemon’s refusal is thrown as it worded it', async () => {
    const { fake, calls } = client(() => Object.assign(new Error('nope, from the daemon'), { status: 403 }));

    await expect(renameProject(fake, record.id as string, '   ')).rejects.toThrow();
    expect(calls).toEqual([]);
    await expect(renameProject(fake, record.id as string, 'Beta')).rejects.toThrow('nope, from the daemon');
  });
});

describe('moveProject (P2)', () => {
  test('POSTs the new folder to the project’s own path and answers the record it now holds', async () => {
    const { fake, calls } = client(() => ({ ...record, path: '/work/moved' }));
    const moved = await moveProject(fake, record.id as string, '/work/moved');
    expect(calls[0]).toEqual({
      route: MOVE_ROUTE,
      init: { params: { id: record.id as string }, body: { folder: '/work/moved' } },
    });
    expect(moved).toMatchObject({ id: record.id, path: '/work/moved' });
  });

  test('carries the person’s yes to the home folder only when it was given', async () => {
    const { fake, calls } = client(() => ({ ...record, path: '/home/me' }));
    await moveProject(fake, record.id as string, '/home/me', { home: true });
    expect(calls[0]?.init).toEqual({
      params: { id: record.id as string },
      body: { folder: '/home/me', confirmHome: true },
    });
  });

  test('a relative folder never leaves the app, and the daemon’s refusal is thrown as it worded it', async () => {
    const { fake, calls } = client(() => Object.assign(new Error('That folder does not exist.'), { status: 422 }));
    await expect(moveProject(fake, record.id as string, 'moved')).rejects.toThrow();
    expect(calls).toEqual([]);
    await expect(moveProject(fake, record.id as string, '/nowhere')).rejects.toThrow('That folder does not exist.');
  });
});

describe('readFolderStatus (P2)', () => {
  test('reads whether the project’s folder is still there', async () => {
    const { fake, calls } = client(() => ({ present: false }));
    expect(await readFolderStatus(fake, record.id as string)).toEqual({ present: false });
    expect(calls[0]).toEqual({ route: FOLDER_ROUTE, init: { params: { id: record.id as string } } });
  });
});

describe('alreadyRegistered', () => {
  test('is true only when the answered record id was already known', () => {
    const known = [record as unknown as ProjectInfo];

    expect(alreadyRegistered(known, record as unknown as ProjectInfo)).toBe(true);
    expect(alreadyRegistered(known, { ...record, id: '22222222-2222-4222-8222-222222222222' } as never)).toBe(false);
    expect(alreadyRegistered([], record as unknown as ProjectInfo)).toBe(false);
  });

  test('does not treat a matching path under a different record as already registered', () => {
    // A path is not an identity: the same folder can be answered with a NEW record when the previous spelling resolved
    // elsewhere, and calling that "already registered" would hide the dedupe that did not happen.
    const known = [{ ...record, id: '33333333-3333-4333-8333-333333333333' } as unknown as ProjectInfo];

    expect(alreadyRegistered(known, record as unknown as ProjectInfo)).toBe(false);
  });
});

describe('a clone is followed to its end (B5-19 S3)', () => {
  const POST = { kind: 'clone', url: 'https://github.com/you/p.git', path: '/work/p' } as const;
  const PROJECT = { ...record, source: 'clone' };
  const noWait = async () => undefined;

  test('POSTs once, then reads the job until it is done, telling onProgress every reading, and answers the project', async () => {
    const readings = [
      { ...JOB, phase: 'receiving', percent: 20, message: 'Receiving objects' },
      { ...JOB, phase: 'receiving', percent: 80, message: 'Receiving objects' },
      { ...JOB, phase: 'done', project: PROJECT },
    ];
    const { fake, calls } = client(route => (route === REGISTER_ROUTE ? JOB : readings.shift()));
    const heard: unknown[] = [];

    const project = await registerProject(fake, POST, {
      onProgress: job => heard.push([job.phase, job.percent]),
      wait: noWait,
    });

    expect(project.id as string).toBe(record.id as string);
    expect(calls.map(call => call.route)).toEqual([REGISTER_ROUTE, JOB_ROUTE, JOB_ROUTE, JOB_ROUTE]);
    expect(calls[1]?.init).toEqual({ params: { id: JOB.id } });
    expect(heard).toEqual([
      ['connecting', undefined],
      ['receiving', 20],
      ['receiving', 80],
      ['done', undefined],
    ]);
  });
  test('reads about once a second by default', async () => {
    const waits: number[] = [];
    const { fake } = client(route => (route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'done', project: PROJECT }));
    await registerProject(fake, POST, { wait: async ms => void waits.push(ms) });
    expect(waits).toEqual([JOB_POLL_MS]);
    expect(JOB_POLL_MS).toBe(1000);
  });
  test('with no clock of its own it waits for real, and leaving ends the wait at once', async () => {
    const { fake } = client(route => (route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'done', project: PROJECT }));
    expect((await registerProject(fake, POST, { pollMs: 1 })).id as string).toBe(record.id as string);

    // Left while the wait is running: the abort cuts the 60-second wait short.
    const during = new AbortController();
    const { fake: running, calls } = client(route => {
      if (route !== REGISTER_ROUTE) return { ...JOB, phase: 'receiving' };
      setTimeout(() => during.abort(), 5);
      return JOB;
    });
    await expect(registerProject(running, POST, { pollMs: 60_000, signal: during.signal })).rejects.toThrow(
      CLONE_STOPPED,
    );
    expect(calls.map(call => call.route)).toEqual([REGISTER_ROUTE]);

    // Already left before the wait began: it does not wait at all.
    const before = new AbortController();
    const { fake: gone } = client(route => (route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'receiving' }));
    before.abort();
    await expect(registerProject(gone, POST, { pollMs: 60_000, signal: before.signal })).rejects.toThrow(CLONE_STOPPED);
  });
  test('a failed clone throws git’s sentence, as the daemon wrote it', async () => {
    const { fake } = client(route =>
      route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'failed', message: 'fatal: repository not found' },
    );
    await expect(registerProject(fake, POST, { wait: noWait })).rejects.toThrow('fatal: repository not found');
  });
  test('leaving stops the reading and not the clone: an aborted signal ends the loop with no more reads', async () => {
    const controller = new AbortController();
    const { fake, calls } = client(route => (route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'receiving' }));
    const wait = async () => controller.abort();
    await expect(registerProject(fake, POST, { signal: controller.signal, wait })).rejects.toThrow(CLONE_STOPPED);
    expect(calls.map(call => call.route)).toEqual([REGISTER_ROUTE]);
  });
  test('a job the daemon forgot (404) says so; any other failure of a reading goes through as it is', async () => {
    const gone = Object.assign(new Error('no such clone is running'), { status: 404 });
    const { fake } = client(route => (route === REGISTER_ROUTE ? JOB : gone));
    await expect(registerProject(fake, POST, { wait: noWait })).rejects.toThrow(CLONE_FORGOTTEN);
    const down = Object.assign(new Error('carrier down'), { status: 503 });
    const { fake: flaky } = client(route => (route === REGISTER_ROUTE ? JOB : down));
    await expect(registerProject(flaky, POST, { wait: noWait })).rejects.toThrow('carrier down');
  });
  test('startClone and fetchJob are the two halves, for a screen that draws the progress itself', async () => {
    const { fake } = client(route => (route === REGISTER_ROUTE ? JOB : { ...JOB, phase: 'resolving', percent: 5 }));
    expect((await startClone(fake, POST)).phase).toBe('connecting');
    expect(await fetchJob(fake, String(JOB.id))).toMatchObject({ phase: 'resolving', percent: 5 });
  });

  const NITROSO_INSIDE = { id: '44444444-4444-4444-8444-444444444444' as ProjectId, name: 'nitroso' };

  test('a clone into a folder inside a project is refused up front, and insideProjectOf still names that project', async () => {
    const refusal = Object.assign(new Error('zinc is inside nitroso, which is already a project.'), {
      status: 422,
      code: 'inside_project',
      body: { error: 'x', code: 'inside_project', project: NITROSO_INSIDE },
    });
    const { fake, calls } = client(() => refusal);
    const caught = await registerProject(fake, POST, { wait: noWait }).catch((cause: unknown) => cause);
    expect(insideProjectOf(caught)).toEqual(NITROSO_INSIDE);
    expect(calls.map(call => call.route)).toEqual([REGISTER_ROUTE]);
  });
  test('a clone job that failed as inside_project (the race) throws an error insideProjectOf can read', async () => {
    const { fake } = client(route =>
      route === REGISTER_ROUTE
        ? JOB
        : {
            ...JOB,
            phase: 'failed',
            message: 'p is inside nitroso, which is already a project.',
            refusal: {
              code: 'inside_project',
              message: 'p is inside nitroso, which is already a project.',
              project: NITROSO_INSIDE,
            },
          },
    );
    const caught = await registerProject(fake, POST, { wait: noWait }).catch((cause: unknown) => cause);
    expect((caught as Error).message).toBe('p is inside nitroso, which is already a project.');
    expect(insideProjectOf(caught)).toEqual(NITROSO_INSIDE);
  });
  test('a clone job that failed for any other reason is not read as inside a project', async () => {
    const { fake } = client(route =>
      route === REGISTER_ROUTE
        ? JOB
        : {
            ...JOB,
            phase: 'failed',
            message: 'fatal: repository not found',
            refusal: { code: 'registration_failed', message: 'fatal: repository not found' },
          },
    );
    const caught = await registerProject(fake, POST, { wait: noWait }).catch((cause: unknown) => cause);
    expect(insideProjectOf(caught)).toBeUndefined();
  });
});

describe('what a registration says about the folders around it (B5-19 S2)', () => {
  const NITROSO = { id: '44444444-4444-4444-8444-444444444444' as ProjectId, name: 'nitroso' };

  test('an answer that lists the projects inside the folder keeps them in `contains`', async () => {
    const { fake } = client(() => ({ ...record, contains: [NITROSO] }));
    const answer = await registerProject(fake, { kind: 'existing-folder', path: '/work/ferretry' });
    expect(answer.contains).toEqual([NITROSO]);
  });

  test('insideProjectOf reads the project a 422 inside_project names, and nothing else', () => {
    const refusal = Object.assign(new Error('zinc is inside nitroso, which is already a project.'), {
      status: 422,
      code: 'inside_project',
      body: { error: 'x', code: 'inside_project', project: NITROSO },
    });
    expect(insideProjectOf(refusal)).toEqual(NITROSO);
    expect(
      insideProjectOf(Object.assign(new Error('x'), { code: 'project_registration_failed', body: {} })),
    ).toBeUndefined();
    expect(
      insideProjectOf(Object.assign(new Error('x'), { code: 'inside_project', body: { project: { id: 'no' } } })),
    ).toBeUndefined();
    expect(insideProjectOf(Object.assign(new Error('x'), { code: 'inside_project' }))).toBeUndefined();
    expect(insideProjectOf('boom')).toBeUndefined();
    expect(insideProjectOf(undefined)).toBeUndefined();
  });
});

describe('a repo scan is followed to its end (B5-19 S4)', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const SCAN_JOB = { ...JOB, kind: 'scan', phase: 'scanning' };
  const ANSWER = { repos: [{ path: 'app' }], truncated: false };
  const noWait = async () => undefined;

  test('POSTs the project’s scan once, reads the job telling onProgress the live counts, and answers what the plain route answers', async () => {
    const readings = [
      { ...SCAN_JOB, foldersChecked: 40, reposFound: 1 },
      { ...SCAN_JOB, foldersChecked: 312, reposFound: 3 },
      { ...SCAN_JOB, phase: 'done', foldersChecked: 312, reposFound: 3, repos: ANSWER },
    ];
    const { fake, calls } = client(route => (route === SCAN_ROUTE ? SCAN_JOB : readings.shift()));
    const heard: unknown[] = [];

    const answer = await scanProjectRepos(fake, ID, {
      onProgress: job => heard.push([job.phase, job.foldersChecked, job.reposFound]),
      wait: noWait,
    });

    expect(answer).toEqual(ANSWER);
    expect(calls.map(call => call.route)).toEqual([SCAN_ROUTE, JOB_ROUTE, JOB_ROUTE, JOB_ROUTE]);
    expect(calls[0]?.init).toEqual({ params: { id: ID } });
    expect(heard).toEqual([
      ['scanning', undefined, undefined],
      ['scanning', 40, 1],
      ['scanning', 312, 3],
      ['done', 312, 3],
    ]);
  });
  test('a failed scan throws the daemon’s sentence; leaving stops the reading; a forgotten job says so', async () => {
    const { fake } = client(route =>
      route === SCAN_ROUTE ? SCAN_JOB : { ...SCAN_JOB, phase: 'failed', message: 'no project 1' },
    );
    await expect(scanProjectRepos(fake, ID, { wait: noWait })).rejects.toThrow('no project 1');

    const controller = new AbortController();
    const { fake: running, calls } = client(route => (route === SCAN_ROUTE ? SCAN_JOB : SCAN_JOB));
    await expect(
      scanProjectRepos(running, ID, { signal: controller.signal, wait: async () => controller.abort() }),
    ).rejects.toThrow(CLONE_STOPPED);
    expect(calls.map(call => call.route)).toEqual([SCAN_ROUTE]);

    const gone = Object.assign(new Error('no such job'), { status: 404 });
    const { fake: forgot } = client(route => (route === SCAN_ROUTE ? SCAN_JOB : gone));
    await expect(scanProjectRepos(forgot, ID, { wait: noWait })).rejects.toThrow(CLONE_FORGOTTEN);
  });
  test('a refusal of the start itself (a 403 for a folder outside the home) goes through as it is, with no job read', async () => {
    const refusal = Object.assign(new Error('this needs a passkey first'), { status: 403 });
    const { fake, calls } = client(() => refusal);
    await expect(scanProjectRepos(fake, ID, { wait: noWait })).rejects.toThrow('this needs a passkey first');
    expect(calls.map(call => call.route)).toEqual([SCAN_ROUTE]);
  });
});
