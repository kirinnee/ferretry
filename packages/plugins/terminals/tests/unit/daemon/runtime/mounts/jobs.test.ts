import { describe, it } from 'bun:test';
import { tmpdir } from 'node:os';
import should from 'should';
import { type JobSubsystem, jobRouteHandlers } from '../../../../../daemon/lib/runtime/mounts/jobs.ts';
import { JobListViewSchema, JobOutputViewSchema, JobViewSchema } from '../../../../../contract/index.ts';
import { MemoryFiles, MemoryRuntime } from '../../../../support/daemon/job-fakes.ts';
import { answer } from './processes-support.ts';
import { FERRET, jsonBody, type MountHalf, mountHalf } from './support.ts';

/** The real half over in-memory job files and a keeper the test controls (the test host's state is not on disk). */
const mount = async (trusted: readonly string[] = []) => {
  const files = new MemoryFiles();
  const runtime = new MemoryRuntime();
  return {
    files,
    runtime,
    half: await mountHalf({ jobs: { files, runtime, trustedExecutables: async () => trusted } }),
  };
};

/**
 * The job routes, through the kernel's test host and Terminals' real half. tmux is scripted (it starts nothing), so what is
 * asserted here is the HTTP surface: who may act on whose jobs, what is refused and how, and the shape of each answer. What a
 * started job really does is the keeper's integration tests.
 */

const JOBS = `/v1/ferrets/${FERRET}/jobs`;
const start = async (
  half: MountHalf,
  body: unknown = { command: 'echo hi', cwd: tmpdir() },
  as: 'owner' | 'ferret' = 'owner',
) => await half.call('POST', JOBS, body, as);

describe('the job mount', () => {
  it('should start a job as the owner and list it, masked and shaped by the contract', async () => {
    const { half } = await mount();

    const started = await start(half, { command: 'echo hunter2', cwd: tmpdir(), name: 'say' });
    const listed = await half.call('GET', JOBS);
    const one = await half.call('GET', `${JOBS}/say`);

    should(started.status).equal(200);
    const job = JobViewSchema.parse(jsonBody(started));
    should(job.name).equal('say');
    should(job.startedBy).deepEqual({ by: 'person' });
    should(job.command).not.containEql('hunter2');
    should(JobListViewSchema.parse(jsonBody(listed)).jobs).have.length(1);
    should(JobViewSchema.parse(jsonBody(one)).id).equal(job.id);
  });

  it('should record a ferret as the starter of its own job', async () => {
    const { half } = await mount();
    const started = await start(half, { command: 'ls', cwd: tmpdir() }, 'ferret');
    should(JobViewSchema.parse(jsonBody(started)).startedBy).deepEqual({ by: 'agent', sessionId: FERRET });
  });

  it('should record the ferret in whose terminal a job was typed as its starter', async () => {
    const asked: unknown[][] = [];
    const jobs = {
      start: async (...args: unknown[]) => {
        asked.push(args);
        throw new Error('far enough');
      },
    } as unknown as JobSubsystem;
    const run = async (routes: ReturnType<typeof jobRouteHandlers>) =>
      await answer(routes['POST /v1/ferrets/:ferretId/jobs'], { body: JSON.stringify({ command: 'ls' }) }).catch(
        () => undefined,
      );
    await run(jobRouteHandlers(jobs, async () => 'wren-1'));
    await run(jobRouteHandlers(jobs));
    should(asked.map(args => args[2])).deepEqual([{ by: 'agent', sessionId: 'wren-1' }, { by: 'person' }]);
  });

  it("should refuse a ferret acting on another ferret's jobs", async () => {
    const { half } = await mount();
    const other = await half.call('GET', '/v1/ferrets/f-someone-else/jobs', undefined, 'ferret');
    should(other.status).equal(403);
  });

  it('should refuse a missing folder, an empty command, an unknown job and an unknown ferret in words', async () => {
    const { half } = await mount();
    should((await start(half, { command: 'ls', cwd: '/definitely/not/here' })).status).equal(400);
    should((await start(half, { command: '' })).status).equal(400);
    should((await half.call('GET', `${JOBS}/nothing`)).status).equal(404);
    should((await half.call('GET', `${JOBS}/Bad Name!`)).status).equal(400);
    should((await half.call('GET', '/v1/ferrets/ghost/jobs')).status).equal(404);
    should((await half.call('GET', '/v1/ferrets/%2e%2e/jobs')).status).equal(400);
  });

  it("should read a job's output with a byte offset or a tail, and refuse a query it cannot read", async () => {
    const { half } = await mount();
    const job = JobViewSchema.parse(jsonBody(await start(half)));
    const out = await half.call('GET', `${JOBS}/${job.id}/output`);
    should(JobOutputViewSchema.parse(jsonBody(out)).text).equal('');
    const tail = await half.host.request('GET', `${JOBS}/${job.id}/output`, {
      query: { tail: '5', attachment: 'x' },
      as: { kind: 'owner' },
    });
    should(tail.status).equal(200);
    const from = await half.host.request('GET', `${JOBS}/${job.id}/output`, {
      query: { from: '0' },
      as: { kind: 'owner' },
    });
    should(from.status).equal(200);
    const bad = await half.host.request('GET', `${JOBS}/${job.id}/output`, {
      query: { from: 'x' },
      as: { kind: 'owner' },
    });
    should(bad.status).equal(400);
  });

  it('should answer a stop for a job that has already ended with how it ended', async () => {
    const { half, files } = await mount();
    const job = JobViewSchema.parse(jsonBody(await start(half)));
    files.exits.set(`${FERRET}/${job.id}`, { code: 3, endedAt: '2026-11-16T00:00:01.000Z' as never });

    const stopped = await half.call('POST', `${JOBS}/${job.id}/stop`);

    should(stopped.status).equal(200);
    should(JobViewSchema.parse(jsonBody(stopped)).exitCode).equal(3);
  });

  it('should record who stopped a running job from the caller’s credential, never from the request', async () => {
    const { half, files } = await mount();
    const one = JobViewSchema.parse(jsonBody(await start(half, { command: 'a', cwd: tmpdir(), name: 'one' })));
    const two = JobViewSchema.parse(jsonBody(await start(half, { command: 'b', cwd: tmpdir(), name: 'two' })));

    // The wrapper in the pane is played by the test: it records the exit once the stop file appears.
    const stopAs = async (id: string, as: Parameters<typeof half.call>[3]) => {
      const answer = half.call('POST', `${JOBS}/${id}/stop`, undefined, as);
      for (let turn = 0; turn < 50 && !files.stops.has(`${FERRET}/${id}`); turn += 1)
        await new Promise(resolve => setTimeout(resolve, 5));
      files.exits.set(`${FERRET}/${id}`, { code: 143, signal: 'TERM', endedAt: '2026-11-16T00:00:01.000Z' as never });
      await half.host.clock.advance(1_000); // the service polls for the exit on the driven clock
      return await answer;
    };
    const byOwner = await stopAs(one.id, 'owner');
    const byFerret = await stopAs(two.id, 'ferret');

    should(JobViewSchema.parse(jsonBody(byOwner)).stoppedBy).deepEqual({ by: 'owner' });
    should(JobViewSchema.parse(jsonBody(byFerret)).stoppedBy).deepEqual({ by: 'ferret', sessionId: FERRET });
    should(files.stops.size).equal(2);
  });

  // The attach cases that need a REAL process (a forged pid, a registered attachment) are in
  // tests/integration/daemon/jobs/job-attachments.test.ts; these are the routes' own words with no process at all.
  it('should answer the attachment routes: a pid that is no process is refused, none are listed, detach finds nothing, a bad id is refused', async () => {
    const { half } = await mount();
    const job = JobViewSchema.parse(jsonBody(await start(half)));
    const ATTACH = `/v1/ferrets/${FERRET}/job-attachments`;

    should((await half.call('POST', ATTACH, { jobId: job.id, pid: 2_000_000_000 })).status).equal(400);
    should((await half.call('GET', ATTACH)).status).equal(200);
    should(jsonBody(await half.call('POST', `${ATTACH}/detach`, { jobId: job.id }))).deepEqual({ detached: 0 });
    should(jsonBody(await half.call('POST', `${ATTACH}/detach`, {}))).deepEqual({ detached: 0 });
    should((await half.call('DELETE', `${ATTACH}/%E0%A4%A`)).status).equal(400);
    should((await half.call('DELETE', `${ATTACH}/nothing-here`)).status).be.within(200, 404);
  });
});

/** What a real attachment process does is `tests/integration/daemon/jobs/job-attachments.test.ts`; here, what each route asks of the keeper. */
describe('the job attachment routes', () => {
  // The row's answer is checked against its schema before it leaves, so the fake keeper answers a whole view.
  const ATTACHED = {
    id: 'a1',
    sessionId: 's1',
    jobId: 'j1',
    pid: 7,
    registeredAt: '2026-11-16T00:00:00.000Z',
    detaching: false,
  };
  const attachments = () => {
    const asked: unknown[][] = [];
    const jobs = {
      listAttachments: async (...args: unknown[]) => (
        asked.push(['list', ...args]), { sessionId: 's1', attachments: [] }
      ),
      registerAttachment: async (...args: unknown[]) => (asked.push(['register', ...args]), ATTACHED),
      unregisterAttachment: async (...args: unknown[]) => void asked.push(['unregister', ...args]),
      detachAll: async (...args: unknown[]) => (asked.push(['detach', ...args]), 2),
    } as unknown as JobSubsystem;
    return { asked, routes: jobRouteHandlers(jobs) };
  };
  const AT = '/v1/ferrets/:ferretId/job-attachments' as const;

  it('should list, register, remove and detach for the ferret in the path only', async () => {
    const { asked, routes } = attachments();
    const listed = await answer(routes[`GET ${AT}`]);
    const plain = await answer(routes[`POST ${AT}`], { body: JSON.stringify({ jobId: 'j1', pid: 7 }) });
    await answer(routes[`POST ${AT}`], { body: JSON.stringify({ jobId: 'j1', pid: 8, claudeTaskId: 't1' }) });
    const gone = await answer(routes[`DELETE ${AT}/:attachmentId`], { params: { ferretId: 's1', attachmentId: 'a1' } });
    const one = await answer(routes[`POST ${AT}/detach`], { body: JSON.stringify({ jobId: 'say' }) });
    await answer(routes[`POST ${AT}/detach`], { body: JSON.stringify({}) });

    should(listed).deepEqual({ status: 200, body: { sessionId: 's1', attachments: [] } });
    should(plain).deepEqual({ status: 200, body: ATTACHED });
    should(gone).deepEqual({ status: 200, body: { ok: true } });
    should(one).deepEqual({ status: 200, body: { detached: 2 } });
    should(asked).deepEqual([
      ['list', 's1'],
      ['register', 's1', { jobId: 'j1', pid: 7 }],
      ['register', 's1', { jobId: 'j1', pid: 8, claudeTaskId: 't1' }],
      ['unregister', 's1', 'a1'],
      ['detach', 's1', 'say'],
      ['detach', 's1', undefined],
    ]);
  });

  it('should refuse an attachment without an id, and a body it cannot read, asking the keeper nothing', async () => {
    const { asked, routes } = attachments();
    const nameless = await answer(routes[`DELETE ${AT}/:attachmentId`], {
      params: { ferretId: 's1', attachmentId: '' },
    });
    const wrong = await answer(routes[`POST ${AT}`], { body: JSON.stringify({ jobId: 'j1', pid: -1 }) });
    should(nameless).have.properties({ status: 400, code: 'invalid_attachment_id' });
    should(wrong.status).equal(400);
    should(asked).deepEqual([]);
  });
});
