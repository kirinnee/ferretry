import { describe, expect, test } from 'bun:test';
import { device, owner, testHost } from '@ferretry/kernel/testing';
import { type ProjectInfo, type ProjectJob, ProjectJobSchema } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const CLONE = { kind: 'clone', url: 'https://github.com/o/nitroso.git', path: '/work/nitroso' };

const start = async (machine = fakeMachine(['/work'])) => {
  const host = await testHost({ plugins: [implementProjects(machine)] });
  const job = async (id: string) => await host.request('GET', `/v1/projects/jobs/${id}`, { as: owner() });
  /** Reads the job until it ends (the clone runs in the daemon, so the test only ever reads). */
  const ended = async (id: string): Promise<ProjectJob> => {
    for (let tries = 0; tries < 50; tries++) {
      const read = (await job(id)).json<ProjectJob>();
      if (read.phase === 'done' || read.phase === 'failed') return read;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('the job never ended');
  };
  return { host, job, ended };
};

describe('POST /v1/projects with kind clone is a job', () => {
  test('answers 202 at once with the job; the job ends done with the project, which is registered once', async () => {
    const { host, ended } = await start();
    const response = await host.request('POST', '/v1/projects', { body: CLONE, as: owner() });

    expect(response.status).toBe(202);
    const first = ProjectJobSchema.parse(response.json());
    expect(first).toMatchObject({ kind: 'clone', phase: 'connecting' });

    const done = await ended(first.id);
    expect(done).toMatchObject({ phase: 'done', project: { name: 'nitroso', path: '/work/nitroso', source: 'clone' } });
    expect(ProjectJobSchema.safeParse(done).success).toBe(true);
    const listed = (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>();
    expect(listed.map(project => project.path)).toEqual(['/work/nitroso']);
    expect(host.published.map(event => event.event)).toEqual(['projects.registered']);
  });
  test('a clone git refuses ends `failed` with git’s sentence, registers nothing, and the job can be read again', async () => {
    const { host, ended, job } = await start(
      fakeMachine(['/work'], {}, [], { cloneFails: "fatal: repository 'the repository address' not found" }),
    );
    const first = (await host.request('POST', '/v1/projects', { body: CLONE, as: owner() })).json<ProjectJob>();

    const failed = await ended(first.id);

    expect(failed).toMatchObject({
      phase: 'failed',
      message: "fatal: repository 'the repository address' not found",
      refusal: { code: 'registration_failed' },
    });
    expect((await job(first.id)).status).toBe(200);
    expect((await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>()).toEqual([]);
    expect(host.published).toEqual([]);
  });
  test('a job the daemon does not hold is a 404; the other kinds still answer the record at once (200)', async () => {
    const { host, job } = await start(fakeMachine(['/work', '/work/alpha']));
    expect((await job('00000000-0000-4000-8000-0000000000ff')).status).toBe(404);
    const folder = await host.request('POST', '/v1/projects', {
      body: { kind: 'existing-folder', path: '/work/alpha' },
      as: owner(),
    });
    expect(folder.status).toBe(200);
    expect(folder.json()).toMatchObject({ path: '/work/alpha' });
  });
});

describe('who may read a clone', () => {
  test('a paired device that did not start it can read it by its id (the route declares no capability: the id is the secret)', async () => {
    const machine = fakeMachine(['/work']);
    const host = await testHost({ plugins: [implementProjects(machine)] });
    const started = await host.request('POST', '/v1/projects', { body: CLONE, as: owner() });
    const id = started.json<ProjectJob>().id;
    expect((await host.request('GET', `/v1/projects/jobs/${id}`, { as: device('d1') })).status).toBe(200);
    expect((await host.request('GET', '/v1/projects/jobs/not-an-id', { as: device('d1') })).status).toBe(400);
  });
});
