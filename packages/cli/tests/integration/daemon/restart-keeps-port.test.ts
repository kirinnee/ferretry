import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickFreePort } from '../../../../core/kernel/testing/free-port.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

/**
 * COMPOSED: the real `fy` restarts the real `fyd` that somebody started BY HAND with `FY_PORT` in ITS environment. The
 * restart comes from a shell that has no `FY_PORT`, so the old daemon's port was named nowhere `fy` could read it except
 * the daemon's own run record. The new daemon must bind that same port, never the default 7457 (which another home's
 * daemon may hold). Loopback only, fake homes, offline.
 */
const ROOT = join(import.meta.dir, '../../../../..');
const FY = join(ROOT, 'packages/cli/bin/fy.ts');
const FYD = join(ROOT, 'packages/core/kernel/host/fyd.ts');

let root: string;
let home: string;
let userHome: string;
let env: Record<string, string>;
const started: Bun.Subprocess[] = [];
const holders: { stop(force?: boolean): unknown }[] = [];

async function fy(
  extra: Record<string, string>,
  ...args: string[]
): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn({
    cmd: [process.execPath, FY, ...args],
    cwd: ROOT,
    env: { ...env, ...extra },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, err };
}

async function runRecord(): Promise<{ port: number; host: string; pid: number }> {
  return JSON.parse(await readFile(join(home, 'run/daemon.json'), 'utf8')) as {
    port: number;
    host: string;
    pid: number;
  };
}

/** The daemon, started the way somebody starts one by hand: no service manager, the port named ONLY by the environment. */
async function startByHand(port: number): Promise<void> {
  const child = Bun.spawn({
    cmd: [join(root, 'bin/fyd')],
    env: { ...env, FY_PORT: String(port) },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });
  started.push(child);
  for (let waited = 0; waited < 90_000; waited += 200) {
    try {
      if ((await runRecord()).port === port) return;
    } catch {
      if (child.exitCode !== null) throw new Error(`the hand-started fyd exited ${String(child.exitCode)}`);
    }
    await Bun.sleep(200);
  }
  throw new Error('the hand-started fyd recorded no port');
}

/** Something that holds a port, as another home's daemon holds 7457. */
function hold(port: number): void {
  holders.push(Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('') }));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-restart-port-'));
  home = join(root, 'fy-home');
  userHome = join(root, 'user-home');
  await mkdir(join(home, 'config'), { recursive: true });
  await mkdir(userHome, { recursive: true });
  await writeFile(
    join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'cli-restart-keeps-port-test', createdAt: '2026-12-23T00:00:00.000Z' }),
  );
  const bin = join(root, 'bin');
  await mkdir(bin, { recursive: true });
  const wrapper = join(bin, 'fyd');
  const launch = testDaemon(FYD);
  await writeFile(
    wrapper,
    `#!/bin/sh\nexport FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FYD_BACKGROUND_DELAY_SECONDS=3600\nexport FY_TEST_PARENT_PID=${launch.env.FY_TEST_PARENT_PID}\nexec ${launch.cmd.map(word => `'${word}'`).join(' ')} "$@"\n`,
    { mode: 0o755 },
  );
  env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: userHome,
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: 'C.UTF-8',
    FY_HOME: home,
    XDG_CONFIG_HOME: join(userHome, '.config'),
    XDG_STATE_HOME: join(userHome, '.local/state'),
    XDG_RUNTIME_DIR: join(root, 'run'),
    FY_UPDATE_CHECK: 'off',
  };
});

afterAll(async () => {
  await fy({}, 'daemon', 'stop');
  for (const child of started) child.kill('SIGTERM');
  for (const holder of holders) await holder.stop(true);
  await rm(root, { recursive: true, force: true });
});

describe('fy daemon restart of a daemon whose port only its environment named', () => {
  test('the new daemon binds the old one’s port, a new process, never the default', async () => {
    const chosen = await pickFreePort();
    await startByHand(chosen);
    const before = await runRecord();

    const restarted = await fy({}, 'daemon', 'restart');
    expect(restarted.code, restarted.err + restarted.out).toBe(0);

    const after = await runRecord();
    expect(after.port).toBe(chosen);
    expect(after.pid).not.toBe(before.pid);
    expect(restarted.err + restarted.out).toContain('restarted');
  }, 180_000);

  test('a restart again keeps it: the daemon it started is restarted on the same port too', async () => {
    const before = await runRecord();
    const restarted = await fy({}, 'daemon', 'restart');
    expect(restarted.code, restarted.err + restarted.out).toBe(0);
    const after = await runRecord();
    expect(after.port).toBe(before.port);
    expect(after.pid).not.toBe(before.pid);
  }, 180_000);

  test('a port the restart is told wins: FY_PORT given to the restart is the new daemon’s port', async () => {
    const before = await runRecord();
    const other = await pickFreePort();
    const restarted = await fy({ FY_PORT: String(other) }, 'daemon', 'restart');
    expect(restarted.code, restarted.err + restarted.out).toBe(0);
    const after = await runRecord();
    expect(after.port).toBe(other);
    expect(after.port).not.toBe(before.port);
    // Said once, after it really moved there, with what named the new port.
    expect(restarted.err + restarted.out).toContain(
      `port ${String(before.port)} -> ${String(other)} (named by FY_PORT in this shell)`,
    );
  }, 180_000);

  test('FY_PORT=0 asks for any free port, and the port the daemon really got is said', async () => {
    const restarted = await fy({ FY_PORT: '0' }, 'daemon', 'restart');
    expect(restarted.code, restarted.err + restarted.out).toBe(0);
    const after = await runRecord();
    expect(after.port).toBeGreaterThan(0);
    expect(restarted.err + restarted.out).toContain(
      `on port ${String(after.port)} (FY_PORT=0 asked for any free port)`,
    );
  }, 180_000);

  test('a port the restart would move to that is taken is refused BEFORE the stop: the old daemon keeps serving, same process', async () => {
    const before = await runRecord();
    const taken = await pickFreePort();
    hold(taken);
    const refused = await fy({ FY_PORT: String(taken) }, 'daemon', 'restart');
    const said = refused.err + refused.out;
    expect(refused.code, said).not.toBe(0);
    expect(said).toContain(`port ${String(taken)} (named by FY_PORT in this shell) is already in use`);
    expect(said).toContain(`keeps running on port ${String(before.port)}`);
    expect(said).not.toContain('restarted');
    const after = await runRecord();
    expect(after.pid).toBe(before.pid);
    expect(after.port).toBe(before.port);
    const status = await fy({}, 'daemon', 'status');
    expect(status.code, status.err + status.out).toBe(0);
  }, 180_000);

  test('the same refusal when the home’s configuration names the held port', async () => {
    const before = await runRecord();
    const taken = await pickFreePort();
    hold(taken);
    const written = `direct:\n  host: 127.0.0.1\n  port: ${String(taken)}\n`;
    await writeFile(join(home, 'config/connections.yaml'), written);
    await mkdir(join(home, 'state/kernel/accepted-config'), { recursive: true });
    await writeFile(
      join(home, 'state/kernel/accepted-config/connections.yaml.json'),
      JSON.stringify({
        format: 1,
        etag: createHash('sha256').update(written, 'utf8').digest('hex'),
        text: written,
        plugin: 'connections',
      }),
    );
    try {
      const refused = await fy({}, 'daemon', 'restart');
      const said = refused.err + refused.out;
      expect(refused.code, said).not.toBe(0);
      expect(said).toContain(`port ${String(taken)} (named by config/connections.yaml direct.port) is already in use`);
      expect((await runRecord()).pid).toBe(before.pid);
    } finally {
      await rm(join(home, 'config/connections.yaml'), { force: true });
      await rm(join(home, 'state/kernel/accepted-config/connections.yaml.json'), { force: true });
    }
  }, 180_000);

  test('a new daemon that dies is said plainly: its port and why, a non-zero exit, never "restarted"', async () => {
    // Nothing runs now, so there is no old port to look at first: the new daemon is started and dies of the taken port.
    const stopped = await fy({}, 'daemon', 'stop');
    expect(stopped.code, stopped.err + stopped.out).toBe(0);
    const taken = await pickFreePort();
    hold(taken);
    const restarted = await fy({ FY_PORT: String(taken) }, 'daemon', 'restart');
    const said = restarted.err + restarted.out;
    expect(restarted.code, said).not.toBe(0);
    expect(said).toContain(`port ${String(taken)} is already in use by another process`);
    expect(said).toContain('No fyd is running');
    expect(said).not.toContain('restarted');
    expect(said.toLowerCase()).not.toContain('reboot');
    expect(said.toLowerCase()).not.toContain('computer');
  }, 180_000);
});
