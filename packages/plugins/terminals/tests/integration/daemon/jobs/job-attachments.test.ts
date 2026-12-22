import { describe, it } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { JobAttachmentListViewSchema, JobViewSchema } from '../../../../contract/index.ts';
import { fileIdentity } from '../../../../daemon/adapters/jobs/executable-identity.ts';
import { MemoryFiles, MemoryRuntime } from '../../../support/daemon/job-fakes.ts';
import { FERRET, jsonBody, mountHalf } from '../../../unit/daemon/runtime/mounts/support.ts';

const JOBS = `/v1/ferrets/${FERRET}/jobs`;
const ATTACH = `/v1/ferrets/${FERRET}/job-attachments`;

/** The real half over in-memory job files and a keeper the test controls; the attaching processes are REAL ones. */
const mount = async (trusted: readonly string[] = []) => {
  const files = new MemoryFiles();
  const runtime = new MemoryRuntime();
  return {
    files,
    runtime,
    half: await mountHalf({ jobs: { files, runtime, trustedExecutables: async () => trusted } }),
  };
};
const start = async (half: Awaited<ReturnType<typeof mount>>['half']) =>
  await half.call('POST', JOBS, { command: 'echo hi', cwd: tmpdir() }, 'owner');

describe('the job mount: attachments name real processes', () => {
  it('should register, list, detach and unregister an attachment', async () => {
    // A real process whose command line is `fy job attach …` and that runs the trusted executable (the keeper registers nothing
    // else): a bun script stands in for `fy`, trusted as the runtime plus that script, the source-checkout shape.
    const folder = mkdtempSync(join(tmpdir(), 'fy-attach-'));
    writeFileSync(join(folder, 'fy.ts'), 'setInterval(() => undefined, 1000);');
    const { half } = await mount([
      `${await fileIdentity(Bun.which('bun') ?? 'bun')}#${realpathSync(join(folder, 'fy.ts'))}`,
    ]);
    const job = JobViewSchema.parse(jsonBody(await start(half)));
    const attacher = Bun.spawn(['bun', join(folder, 'fy.ts'), 'job', 'attach', job.id]);
    const stranger = Bun.spawn(['sleep', '30']);
    let id = '';
    try {
      const bad = await half.call('POST', ATTACH, { jobId: job.id, pid: 2_000_000_000 });
      const forged = await half.call('POST', ATTACH, { jobId: job.id, pid: stranger.pid });
      const made = await half.call('POST', ATTACH, { jobId: job.id, pid: attacher.pid, claudeTaskId: 'task9' });
      should(bad.status).equal(400);
      should(forged.status).equal(400);
      should(made.status).equal(200);
      id = (jsonBody(made) as { id: string }).id;
      should(JobAttachmentListViewSchema.parse(jsonBody(await half.call('GET', ATTACH))).attachments).have.length(1);

      const detached = await half.call('POST', `${ATTACH}/detach`, { jobId: job.id });
      should(jsonBody(detached)).deepEqual({ detached: 1 });
      should(jsonBody(await half.call('POST', `${ATTACH}/detach`, {}))).deepEqual({ detached: 0 });

      should((await half.call('DELETE', `${ATTACH}/${id}`)).status).equal(200);
      should(JobAttachmentListViewSchema.parse(jsonBody(await half.call('GET', ATTACH))).attachments).have.length(0);
    } finally {
      attacher.kill();
      stranger.kill();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
