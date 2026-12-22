import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';
import { AGENT_ORIGIN } from '../../contract/index.ts';
import { QueuedStartSchema } from '../../contract/state/start-queue.state.ts';

// Real CLI and real daemon over disposable records: a daemon that boots with ferrets waiting in the machine's start line
// rebuilds the line from their request files, and the one job that looks at it cancels the helper whose lead ENDED on a
// decision, while the helper whose lead merely went down (a crash a restart or revive may mend) keeps its place.
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-12-01T00:00:00.000Z';
let daemon: StartedDaemon;
let token: string;

const record = (folder: string, id: string, over: Record<string, unknown>) =>
  FerretRecordSchema.parse({
    format: 1,
    id,
    name: id,
    role: 'lead',
    mode: 'auto',
    harness: 'claude-code',
    runner: 'tmux',
    folder,
    createdAt: AT,
    stateAt: AT,
    ...over,
  });

beforeAll(async () => {
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: '5.0.0',
    seed: async home => {
      const folder = join(home, 'work');
      await mkdir(folder, { recursive: true });
      const write = async (id: string, document: unknown, file = 'ferret.json') => {
        const dir = join(home, 'state', 'ferrets', id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(join(dir, file), JSON.stringify(document), { mode: 0o600 });
      };
      await write('lead-decided', record(folder, 'lead-decided', { state: 'stopped', cause: { kind: 'stopped' } }));
      await write(
        'lead-crashed',
        record(folder, 'lead-crashed', { state: 'stopped', cause: { kind: 'terminal_gone' } }),
      );
      for (const [id, lead] of [
        ['kid-orphan', 'lead-decided'],
        ['kid-kept', 'lead-crashed'],
      ] as const) {
        await write(id, record(folder, id, { role: 'helper', parent: lead, state: 'starting' }));
        await write(
          id,
          // (the store stamps its own `format` on a write; a seeded file carries it by hand)
          {
            format: 1,
            ...QueuedStartSchema.parse({
              since: AT,
              waitingFor: 'memory',
              name: id,
              origin: AGENT_ORIGIN,
              request: { folder, by: 'ferret', parent: lead, prompt: 'do it' },
            }),
          },
          'start-queue.json',
        );
      }
    },
  });
  token = await daemon.adminToken();
}, 120_000);

afterAll(async () => await daemon?.stop());

async function stateOf(id: string): Promise<string> {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), 'status', id, '--json'], {
    cwd: ROOT,
    env: { ...process.env, FY_HOME: daemon.home, FY_URL: daemon.url, FY_TOKEN: token },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, err + daemon.diagnose()).toBe(0);
  return (JSON.parse(out) as { state: string }).state;
}

test('a rebuilt line cancels a helper whose lead ended on a decision and keeps one whose lead went down', async () => {
  expect(await stateOf('kid-orphan')).toBe('starting');
  const deadline = Date.now() + 90_000;
  while ((await stateOf('kid-orphan')) !== 'stopped' && Date.now() < deadline) await Bun.sleep(2_000);
  expect(await stateOf('kid-orphan')).toBe('stopped');
  expect(await stateOf('kid-kept')).toBe('starting');
}, 120_000);
