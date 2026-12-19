import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { type ProjectReposAnswer, ProjectJobSchema } from '../../../contract/index.ts';
import { scanJobRoute } from '../../../daemon/features/repos/routes.ts';
import { scanRepos } from '../../../daemon/features/repos/scan.ts';
import { fakeMachine, listingBrowser, registryOver, testJobs } from './support.ts';

const ROOT = '/home/me/work/alpha';
const ANSWER: ProjectReposAnswer = { repos: [{ path: 'app' }], truncated: false };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the scan reports how far it has got', () => {
  test('after every folder it opens and every repository it takes in, with the walk’s own counts, ending on the answer’s own', async () => {
    const heard: { foldersChecked: number; reposFound: number }[] = [];
    const found = await scanRepos(ROOT, {
      browser: listingBrowser(ROOT, () => ['app', 'lib', 'docs']),
      progress: counts => heard.push({ ...counts }),
    });

    expect(found.repos.map(repo => repo.path)).toEqual(['app', 'docs', 'lib']);
    expect(heard.length).toBeGreaterThan(1);
    for (const [index, counts] of heard.entries()) {
      const before = heard[index - 1];
      if (before === undefined) continue;
      expect(counts.foldersChecked).toBeGreaterThanOrEqual(before.foldersChecked);
      expect(counts.reposFound).toBeGreaterThanOrEqual(before.reposFound);
    }
    expect(heard[0]).toEqual({ foldersChecked: 1, reposFound: 0 });
    expect(heard.at(-1)).toEqual({ foldersChecked: 1, reposFound: 3 });
  });
  test('a scan nobody listens to is the same scan', async () => {
    const browser = listingBrowser(ROOT, () => ['app']);
    expect(await scanRepos(ROOT, { browser })).toEqual(await scanRepos(ROOT, { browser, progress: () => undefined }));
  });
});

describe('the scan jobs table', () => {
  test('a scan starts `scanning` at once, takes the counts the walk reports, and ends `done` with the answer', async () => {
    const jobs = testJobs();
    let finish: (answer: ProjectReposAnswer) => void = () => undefined;
    const held = new Promise<ProjectReposAnswer>(resolve => {
      finish = resolve;
    });
    const started = jobs.startScan(async report => {
      report({ foldersChecked: 3, reposFound: 1 });
      report({ foldersChecked: 9, reposFound: 2 });
      return await held;
    });
    expect(started.ok && started.value).toMatchObject({ kind: 'scan', phase: 'scanning' });
    const id = started.ok ? started.value.id : '';
    expect(jobs.get(id)).toMatchObject({ phase: 'scanning', foldersChecked: 9, reposFound: 2 });
    expect(jobs.get(id)).not.toHaveProperty('percent');

    finish(ANSWER);
    await settle();

    const done = jobs.get(id);
    expect(done).toMatchObject({ phase: 'done', repos: ANSWER, foldersChecked: 9, reposFound: 2 });
    expect(done?.endedAt).toBeDefined();
    expect(ProjectJobSchema.safeParse(done).success).toBe(true);
  });
  test('a counts report after the end changes nothing', async () => {
    const jobs = testJobs();
    let late: (counts: { foldersChecked: number; reposFound: number }) => void = () => undefined;
    const started = jobs.startScan(async report => {
      late = report;
      return ANSWER;
    });
    await settle();
    late({ foldersChecked: 99, reposFound: 99 });
    expect(jobs.get(started.ok ? started.value.id : '')).not.toMatchObject({ foldersChecked: 99 });
  });
  test('the daemon’s own refusal is the failed job’s sentence; anything else is a plain one that echoes nothing', async () => {
    const jobs = testJobs();
    const refused = jobs.startScan(async () => {
      throw new ApiError(404, 'no project 123', 'not-found');
    });
    const threw = jobs.startScan(async () => {
      throw new Error('boom https://me:ghp_SECRET@github.com/o/r.git');
    });
    await settle();
    expect(jobs.get(refused.ok ? refused.value.id : '')).toMatchObject({ phase: 'failed', message: 'no project 123' });
    const bad = jobs.get(threw.ok ? threw.value.id : '');
    expect(bad).toMatchObject({ phase: 'failed', message: 'The scan could not be completed.' });
    expect(JSON.stringify(bad)).not.toContain('SECRET');
  });
  test('scans and clones share the one table of jobs, and a full table refuses a scan in plain words', async () => {
    const jobs = testJobs();
    const never = new Promise<never>(() => undefined);
    for (let index = 0; index < 5; index++) jobs.startClone(() => never);
    for (let index = 0; index < 5; index++) jobs.startScan(() => never);
    const full = jobs.startScan(() => never);
    expect(full).toMatchObject({ ok: false, error: { code: 'too_many_jobs' } });
    expect(full.ok ? '' : full.error.message).toBe(
      'Too many clones or scans are running at once. Wait for one to finish.',
    );
  });
});

describe('POST /v1/projects/:id/repos/scan', () => {
  const setup = async (path = ROOT) => {
    const world = registryOver(fakeMachine([path]));
    const made = await world.registry.register({ kind: 'existing-folder', path });
    if (!made.ok) throw new Error('not registered');
    return { ...world, id: made.value.id, jobs: testJobs() };
  };
  const callWith = (id: string, governed?: { allowed: boolean; refusal: string }) =>
    ({
      request: { text: async () => '' },
      params: new Map([['id', id]]),
      ...(governed === undefined ? {} : { governance: { governed: true, decide: () => governed } }),
    }) as unknown as CallContext;

  test('answers 202 with the job at once; the job ends with what the plain route answers and keeps it on the record', async () => {
    const { registry, id, jobs, store } = await setup();
    const scan = { browser: listingBrowser(ROOT, () => ['app']) };
    const response = await scanJobRoute(registry, scan, jobs)(callWith(id));

    expect(response.status).toBe(202);
    const first = ProjectJobSchema.parse(JSON.parse(String(response.body)));
    expect(first).toMatchObject({ kind: 'scan', phase: 'scanning' });
    await settle();
    expect(jobs.get(first.id)).toMatchObject({
      phase: 'done',
      repos: { repos: [{ path: 'app', remote: 'https://github.com/o/app', provider: 'github' }], truncated: false },
    });
    expect(store.file.projects[0]?.repos?.[0]?.path).toBe('app');
  });
  test('a project it does not hold is a 404 and starts no job', async () => {
    const { registry, jobs } = await setup();
    const error = await scanJobRoute(
      registry,
      { browser: listingBrowser(ROOT, () => []) },
      jobs,
    )(callWith('00000000-0000-4000-8000-0000000000ff')).catch(thrown => thrown);
    expect(error).toMatchObject({ status: 404 });
    const bad = await scanJobRoute(
      registry,
      { browser: listingBrowser(ROOT, () => []) },
      jobs,
    )(callWith('nope')).catch(thrown => thrown);
    expect(bad).toMatchObject({ status: 400, code: 'invalid_project_id' });
  });
  test('a folder outside the home for a caller the gate refuses ends `done` at once with what was saved, and looks at nothing', async () => {
    const { registry, id, jobs } = await setup('/srv/alpha');
    await registry.recordRepos(id, [{ path: 'saved', remote: 'https://github.com/o/saved' }], true);
    let opened = 0;
    const base = listingBrowser('/srv/alpha', () => ['app']);
    const scan = {
      browser: {
        ...base,
        open: async (path: string, verdict: Parameters<typeof base.open>[1]) => {
          opened++;
          return base.open(path, verdict);
        },
      },
    };

    const response = await scanJobRoute(
      registry,
      scan,
      jobs,
    )(callWith(id, { allowed: false, refusal: 'device-not-granted' }));
    const job = ProjectJobSchema.parse(JSON.parse(String(response.body)));
    await settle();

    expect(jobs.get(job.id)).toMatchObject({
      phase: 'done',
      repos: {
        repos: [{ path: 'saved', remote: 'https://github.com/o/saved' }],
        truncated: true,
        truncatedBy: 'refused',
      },
    });
    expect(opened).toBe(0);
  });
  test('a daemon that cannot decide for a folder outside the home refuses the call and starts no job', async () => {
    const { registry, id, jobs } = await setup('/srv/alpha');
    const error = await scanJobRoute(
      registry,
      { browser: listingBrowser('/srv/alpha', () => []) },
      jobs,
    )(callWith(id)).catch(thrown => thrown);
    expect(error).toMatchObject({ status: 503, code: 'folder_gate_unavailable' });
    expect(jobs.get('00000000-0000-4000-8000-000000000001')).toBeUndefined();
  });
});
