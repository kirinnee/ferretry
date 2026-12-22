import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';

// Real CLI and real daemon, over disposable records with no harness or pane. The two stopped launches differ only in
// their durable end cause: the owner stopped one; the other was interrupted between its done stop and finishedAt write.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
let daemon: StartedDaemon;
let token: string;

beforeAll(async () => {
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: '5.0.0',
    seed: async home => {
      const folder = join(home, 'work');
      await mkdir(folder, { recursive: true });
      for (const [id, kind] of [
        ['owner-stopped', 'stopped'],
        ['done-interrupted', 'completed'],
      ] as const) {
        const dir = join(home, 'state', 'ferrets', id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(dir, 'ferret.json'),
          JSON.stringify(
            FerretRecordSchema.parse({
              format: 1,
              id,
              name: id,
              role: 'lead',
              mode: 'auto',
              harness: 'claude-code',
              runner: 'tmux',
              folder,
              state: 'stopped',
              cause: { kind },
              createdAt: AT,
              stateAt: AT,
            }),
          ),
          { mode: 0o600 },
        );
      }
    },
  });
  token = await daemon.adminToken();
}, 120_000);

afterAll(async () => await daemon?.stop());

async function cli(args: string[]) {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: ROOT,
    env: { ...process.env, FY_HOME: daemon.home, FY_URL: daemon.url, FY_TOKEN: token },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

test('the signal CLI cannot turn an owner stop into a completion', async () => {
  const stopped = await cli(['stop', 'owner-stopped']);
  expect(stopped.code, stopped.err).toBe(0);
  const late = await cli(['signal', 'done', 'late', '--session', 'owner-stopped', '--json']);
  expect(late.code, late.err).toBe(0);
  expect(JSON.parse(late.out).finishedAt).toBeUndefined();
  const read = await cli(['status', 'owner-stopped', '--json']);
  expect(read.code, read.err).toBe(0);
  expect(JSON.parse(read.out).finishedAt).toBeUndefined();
});

test('the signal CLI finishes an interrupted done and leaves its finishedAt unchanged on replay', async () => {
  const retry = await cli(['signal', 'done', 'built', '--session', 'done-interrupted', '--json']);
  expect(retry.code, retry.err).toBe(0);
  const finishedAt = JSON.parse(retry.out).finishedAt;
  expect(finishedAt).toBeString();
  const duplicate = await cli(['signal', 'done', 'duplicate', '--session', 'done-interrupted', '--json']);
  expect(duplicate.code, duplicate.err).toBe(0);
  expect(JSON.parse(duplicate.out).finishedAt).toBe(finishedAt);
});
