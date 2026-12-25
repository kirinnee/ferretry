import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';

// PROBE (not for a PR): a real daemon, two made-up ferrets, and the real `fy` run with the OWN session credential of an
// investigator that has no tie to the ferret it looks at. The commands the Warden's investigation prompt names.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
const TOKEN = `fys_${'A'.repeat(43)}`;
let daemon: StartedDaemon;

beforeAll(async () => {
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: '5.0.0',
    seed: async home => {
      const folder = join(home, 'work');
      await mkdir(folder, { recursive: true });
      for (const id of ['subject-1', 'investigator-1']) {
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
              cause: { kind: 'stopped' },
              createdAt: AT,
              stateAt: AT,
            }),
          ),
          { mode: 0o600 },
        );
      }
      await writeFile(
        join(home, 'state', 'ferrets', 'tokens.json'),
        JSON.stringify({
          format: 1,
          tokens: [
            { ferret: 'investigator-1', digest: createHash('sha256').update(TOKEN, 'utf8').digest('hex'), issuedAt: AT },
          ],
        }),
        { mode: 0o600 },
      );
    },
  });
}, 120_000);
afterAll(async () => await daemon?.stop());

async function asFerret(args: string[]) {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: ROOT,
    env: { ...process.env, FY_HOME: daemon.home, FY_URL: daemon.url, FY_SESSION_TOKEN: TOKEN, FY_SESSION_ID: 'investigator-1', FY_TOKEN: '' },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out: out.slice(0, 400), err: err.slice(0, 400) };
}

test('PROBE the investigator commands, as a ferret', async () => {
  const rows: Record<string, unknown> = {};
  for (const args of [
    ['status', 'subject-1'],
    ['logs', 'subject-1'],
    ['snapshot', 'subject-1'],
    ['events', 'subject-1', '--after', '-50'],
    ['events', 'subject-1'],
    ['status', 'investigator-1'],
    ['doctor'],
    ['signal', 'waiting', '--on', 'x', '--until', '1m'],
  ])
    rows[`fy ${args.join(' ')}`] = await asFerret(args);
  for (const [k, v] of Object.entries(rows)) { const r = v as { code: number; out: string; err: string }; console.log(`PROBE ${k} => code=${r.code} out=${JSON.stringify(r.out.slice(0, 80))} err=${JSON.stringify(r.err.slice(0, 120))}`); }
  expect(true).toBe(true);
}, 120_000);
