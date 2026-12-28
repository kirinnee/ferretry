/**
 * `fy watch …` THROUGH THE REAL DAEMON (E12): a real `fyd` (its own FY_HOME, loopback, a port the system picks, relay off) and the
 * real `bin/fy.ts` as a separate process. It proves the appended `watches` and `checks` tables open in the REAL worker (CORE-9a),
 * that the manifest's watch routes are admitted, and that the CLI's words reach them. The happy path of start and show needs a
 * live lead ferret, which only a harness can give (the route tests in `unit/watch-routes.test.ts` run it over a fake roster), so
 * here a watch is refused for want of one, a task with no watch reads as none, and a ferret-only act is refused to the owner.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-16T00:00:00.000Z';
let child: ReturnType<typeof Bun.spawn> | undefined;
let temp: string;
let admin: string;
let env: Record<string, string>;
let logs = '';

beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'loops-rounds-sit-'));
  const home = path.join(temp, 'fy-home');
  for (const sub of ['config', 'state/kernel']) await mkdir(path.join(home, sub), { recursive: true });
  await Bun.write(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'rounds-sit', createdAt: STAMP }),
  );
  await Bun.write(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  env = {
    PATH: process.env.PATH ?? '',
    HOME: path.join(temp, 'user-home'),
    FY_HOME: home,
    FY_PORT: String(port),
    FY_URL: `http://127.0.0.1:${port}`,
    LANG: 'C.UTF-8',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: '3600',
    NO_COLOR: '1',
  };
  // Nobody said a word about plugins here: watches are on by themselves, and loops are not.
  await boot(home);
}, 100_000);

afterAll(async () => {
  await stop();
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

async function boot(home: string): Promise<void> {
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  logs = '';
  const started = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: { ...env, ...launch.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  child = started;
  void pump(started.stdout as ReadableStream<Uint8Array>);
  void pump(started.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (started.exitCode !== null) throw new Error(`fyd exited early:\n${logs.slice(-3000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`fyd never became ready:\n${logs.slice(-3000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}

async function stop(): Promise<void> {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
}

async function fy(args: readonly string[]) {
  const cli = Bun.spawn([process.execPath, path.join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: temp,
    env: { ...env, FY_TOKEN: admin },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  });
  const [code, out, err] = await Promise.all([
    cli.exited,
    new Response(cli.stdout).text(),
    new Response(cli.stderr).text(),
  ]);
  return { code, out, err };
}

describe('fy watch over the real daemon', () => {
  test('a task with no watch reads as none (the table is there in the real worker)', async () => {
    const shown = await fy(['watch', 'show', 'F12']);
    expect(shown.code).toBe(1);
    expect(shown.err).toContain('F12 has no watch');
    const bad = await fy(['watch', 'show', 'nope']);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('not usable');
  }, 60_000);

  test('and loops are off in the same home: the answer names the way to them', async () => {
    for (const verb of [
      ['round', 'show', 'F12'],
      ['loop', 'list'],
    ]) {
      const refused = await fy(verb);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain('plugin on rounds');
    }
  }, 60_000);

  test('a watch is refused with its sentence: no ferret to wake, a blank target, a rule that is not one', async () => {
    const start = ['watch', 'start', 'F12', '--probe', 'command', '--every', '60', '--rule', 'contains:ERROR'];
    const nobody = await fy([...start, '--target', 'tail app.log', '--wake', 'fy-nobody']);
    expect(nobody.code).toBe(1);
    expect(nobody.err).toContain('no ferret answers to');
    const blank = await fy([...start, '--target', '   ', '--wake', 'fy-nobody']);
    expect(blank.code).toBe(1);
    expect(blank.err).toContain('blank');
    const rule = await fy([
      'watch',
      'start',
      'F12',
      '--probe',
      'command',
      '--target',
      'x',
      '--every',
      '60',
      '--wake',
      'fy-x',
      '--rule',
      'sometimes',
    ]);
    expect(rule.code).toBe(2);
    expect(rule.err).toContain('is not a rule');
  }, 60_000);

  test('approve needs the digest; stopping a task with no watch is refused', async () => {
    const approve = await fy(['watch', 'approve', 'F12']);
    expect(approve.code).not.toBe(0);
    const stop = await fy(['watch', 'stop', 'F12']);
    expect(stop.code).toBe(1);
    expect(stop.err).toContain('F12 has no watch');
  }, 60_000);
});
