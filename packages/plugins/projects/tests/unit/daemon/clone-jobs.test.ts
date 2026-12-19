import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { MAX_PROJECT_JOBS, PROJECT_JOB_KEPT_MS, type ProjectInfo, ProjectJobSchema } from '../../../contract/index.ts';
import { jobRoute } from '../../../daemon/features/jobs/routes.ts';
import { failureSentence, parseProgressLine, ProgressLines } from '../../../daemon/features/jobs/progress-parse.ts';
import { testJobs } from './support.ts';

const PROJECT: ProjectInfo = {
  id: '00000000-0000-4000-8000-0000000000aa' as never,
  name: 'nitroso',
  path: '/work/nitroso',
  source: 'clone',
  createdAt: '2026-12-12T09:00:00.000Z' as never,
};

/** A run held open by the test: `finish` settles it. */
const held = () => {
  let finish: (
    result: Parameters<ReturnType<typeof testJobs>['startClone']>[0] extends (r: never) => Promise<infer R> ? R : never,
  ) => void = () => undefined;
  const done = new Promise<never>(resolve => {
    finish = resolve as never;
  });
  return { done, finish: (result: unknown) => finish(result as never) };
};

describe('what git prints while it clones', () => {
  test('reads each step by name: phase, git’s own percent, git’s words', () => {
    expect(parseProgressLine("Cloning into 'nitroso'...")).toEqual({ phase: 'connecting', message: 'Connecting' });
    expect(parseProgressLine('remote: Enumerating objects: 1203, done.')).toEqual({
      phase: 'connecting',
      message: 'Enumerating objects',
    });
    expect(parseProgressLine('remote: Counting objects:  50% (600/1203)')).toEqual({
      phase: 'connecting',
      percent: 50,
      message: 'Counting objects',
    });
    expect(parseProgressLine('Receiving objects:  45% (541/1203), 1.20 MiB | 3.00 MiB/s')).toEqual({
      phase: 'receiving',
      percent: 45,
      message: 'Receiving objects',
    });
    expect(parseProgressLine('Resolving deltas:  80% (80/100)')).toEqual({
      phase: 'resolving',
      percent: 80,
      message: 'Resolving deltas',
    });
    expect(parseProgressLine('Updating files:  12% (3/25)')).toEqual({
      phase: 'checkout',
      percent: 12,
      message: 'Updating files',
    });
    expect(parseProgressLine('Checking out files: 100% (25/25), done.')).toMatchObject({
      phase: 'checkout',
      percent: 100,
    });
  });
  test('a line that is no known step says nothing: warnings, blanks and a bare `done.`', () => {
    for (const line of ['', '  ', 'warning: You appear to have cloned an empty repository.', 'done.', 'fatal: nope'])
      expect(parseProgressLine(line)).toBeUndefined();
  });
  test('git redraws a line with \\r: every redraw is a line, and a half line waits for its end', () => {
    const lines = new ProgressLines();
    expect(lines.push('Receiving objects:   1% (1/100)\rReceiving objects:  2% (2/100)\rReceiving ob')).toEqual([
      'Receiving objects:   1% (1/100)',
      'Receiving objects:  2% (2/100)',
    ]);
    expect(lines.push('jects:  3% (3/100)\r\nResolving deltas: 0% (0/5)\n')).toEqual([
      'Receiving objects:  3% (3/100)',
      'Resolving deltas: 0% (0/5)',
    ]);
    expect(lines.push('Updating fi')).toEqual([]);
    expect(lines.finish()).toEqual(['Updating fi']);
    expect(lines.finish()).toEqual([]);
  });
  test('the failure sentence is git’s last fatal line, with the address and any password taken out', () => {
    const address = 'https://me:ghp_SECRET@github.com/o/private.git';
    const out = failureSentence(
      ["Cloning into 'x'...", `fatal: repository '${address}/' not found`, 'fatal: could not read from remote'],
      address,
    );
    expect(out).toBe('fatal: could not read from remote');
    const withAddress = failureSentence(
      [`fatal: unable to access '${address}/': The requested URL returned error: 403`],
      address,
    );
    expect(withAddress).not.toContain('ghp_SECRET');
    expect(withAddress).toContain('the repository address');
    expect(failureSentence(["fatal: unable to access 'https://me:tok@host/o/r/'"], 'https://other')).not.toContain(
      'tok',
    );
    expect(failureSentence(['error: RPC failed', 'warning: x'], 'x')).toBe('error: RPC failed');
    expect(failureSentence(['just noise'], 'x')).toBeUndefined();
    expect(failureSentence([`fatal: ${'x'.repeat(500)}`], 'a')?.length).toBe(300);
  });
});

describe('the clone jobs table', () => {
  test('a job starts in `connecting` at once, takes git’s phases in order, and ends `done` with the project', async () => {
    const jobs = testJobs();
    const run = held();
    const started = jobs.startClone(async report => {
      report({ phase: 'receiving', percent: 10, message: 'Receiving objects' });
      report({ phase: 'receiving', percent: 45, message: 'Receiving objects' });
      report({ phase: 'resolving', percent: 80, message: 'Resolving deltas' });
      report({ phase: 'receiving', percent: 99, message: 'Receiving objects' }); // a late redraw: never backwards
      report({ phase: 'registering' });
      return (await run.done) as never;
    });
    expect(started.ok && started.value).toMatchObject({ kind: 'clone', phase: 'connecting' });
    const id = started.ok ? started.value.id : '';
    await Promise.resolve();
    expect(jobs.get(id)).toMatchObject({ phase: 'registering' });
    expect(jobs.get(id)).not.toHaveProperty('percent');
    run.finish(ok(PROJECT));
    await new Promise(resolve => setTimeout(resolve, 0));
    const done = jobs.get(id);
    expect(done).toMatchObject({ phase: 'done', project: PROJECT });
    expect(done?.endedAt).toBeDefined();
    expect(ProjectJobSchema.safeParse(done).success).toBe(true);
  });
  test('the percent in a phase is git’s last word and goes when the phase moves on', async () => {
    const jobs = testJobs();
    const run = held();
    const started = jobs.startClone(async report => {
      report({ phase: 'receiving', percent: 45, message: 'Receiving objects' });
      return (await run.done) as never;
    });
    const id = started.ok ? started.value.id : '';
    expect(jobs.get(id)).toMatchObject({ phase: 'receiving', percent: 45, message: 'Receiving objects' });
    run.finish(ok(PROJECT));
  });
  test('a refusal ends the job `failed` with the sentence and the refusal; a throw ends it with a plain sentence that echoes nothing', async () => {
    const jobs = testJobs();
    const refused = jobs.startClone(async () =>
      err({ code: 'registration_failed' as const, message: 'fatal: repository not found' }),
    );
    const threw = jobs.startClone(async () => {
      throw new Error('boom https://me:ghp_SECRET@github.com/o/r.git');
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(jobs.get(refused.ok ? refused.value.id : '')).toMatchObject({
      phase: 'failed',
      message: 'fatal: repository not found',
      refusal: { code: 'registration_failed' },
    });
    const bad = jobs.get(threw.ok ? threw.value.id : '');
    expect(bad).toMatchObject({ phase: 'failed', message: 'The clone could not be completed.' });
    expect(JSON.stringify(bad)).not.toContain('SECRET');
  });
  test('an ended job is kept ten minutes and then gone; a running one is never dropped by the clock', async () => {
    const jobs = testJobs();
    const run = held();
    const running = jobs.startClone(async () => (await run.done) as never);
    const ended = jobs.startClone(async () => ok(PROJECT));
    await new Promise(resolve => setTimeout(resolve, 0));
    const endedId = ended.ok ? ended.value.id : '';
    const runningId = running.ok ? running.value.id : '';
    jobs.advance(PROJECT_JOB_KEPT_MS - 1);
    expect(jobs.get(endedId)).toBeDefined();
    jobs.advance(1);
    expect(jobs.get(endedId)).toBeUndefined();
    expect(jobs.get(runningId)).toMatchObject({ phase: 'connecting' });
    run.finish(ok(PROJECT));
  });
  test(`at most ${MAX_PROJECT_JOBS} are held: the oldest ended makes room, and when all run a new one is refused`, async () => {
    const jobs = testJobs();
    const runs = Array.from({ length: MAX_PROJECT_JOBS }, () => held());
    const ids = runs.map(run => {
      const started = jobs.startClone(async () => (await run.done) as never);
      return started.ok ? started.value.id : '';
    });
    const full = jobs.startClone(async () => ok(PROJECT));
    expect(full).toMatchObject({ ok: false, error: { code: 'too_many_jobs' } });
    runs[3]?.finish(ok(PROJECT));
    await new Promise(resolve => setTimeout(resolve, 0));
    const room = jobs.startClone(async () => ok(PROJECT));
    expect(room.ok).toBe(true);
    expect(jobs.get(ids[3] ?? '')).toBeUndefined();
    expect(jobs.get(ids[0] ?? '')).toBeDefined();
    for (const run of runs) run.finish(ok(PROJECT));
  });
});

describe('GET /v1/projects/jobs/:id', () => {
  const callWith = (id: string) => ({ params: new Map([['id', id]]) }) as never;
  test('answers the job; an id it does not hold is a 404; a bad id is a 400', async () => {
    const jobs = testJobs();
    const started = jobs.startClone(async () => ok(PROJECT));
    const id = started.ok ? started.value.id : '';
    const answered = await jobRoute(jobs)(callWith(id));
    expect(answered.status).toBe(200);
    expect(JSON.parse(String(answered.body))).toMatchObject({ id, kind: 'clone' });
    const missing = await jobRoute(jobs)(callWith('00000000-0000-4000-8000-0000000000ff')).catch(e => e);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ status: 404 });
    const bad = await jobRoute(jobs)(callWith('nope')).catch(e => e);
    expect(bad).toMatchObject({ status: 400, code: 'invalid_job_id' });
  });
});
