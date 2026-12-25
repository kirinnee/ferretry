/**
 * `fy round …` THROUGH THE REAL DAEMON (E9): a real `fyd` (its own FY_HOME, loopback, a port the system picks, relay off) and the
 * real `bin/fy.ts` as a separate process. It is the one test that proves the appended round tables open in the REAL worker
 * (CORE-9a), that the manifest's round routes are admitted, and that the CLI's words reach them. A task with no round reads as
 * none, a round that is not there is refused, a bad id is refused, and the owner may read but not speak in a round.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RoundsAnswerSchema } from '../../contract/index.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-16T00:00:00.000Z';
const HEAD = 'a'.repeat(40);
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
  await Bun.write(path.join(home, 'config/plugins.yaml'), 'work: on\n');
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
  await boot(home);
  // Loops starts off, and a line in the file waits for the owner's yes: the owner's own command turns it on, at the next start.
  const turned = await fy(['plugin', 'on', 'loops', '--no-restart']);
  if (turned.code !== 0) throw new Error(`turning loops on answered ${String(turned.code)}: ${turned.err}${turned.out}`);
  await stop();
  await boot(home);
}, 100_000);

afterAll(async () => {
  await stop();
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

async function boot(home: string): Promise<void> {
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  logs = '';
  const started = Bun.spawn([...launch.cmd], { cwd: ROOT, env: { ...env, ...launch.env }, stdout: 'pipe', stderr: 'pipe' });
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

describe('fy round over the real daemon', () => {
  test('show reads a task with no round, as text and as the protocol payload, with or without the sigil', async () => {
    const text = await fy(['round', 'show', 'F12']);
    expect(text).toMatchObject({ code: 0, out: 'F12 has no round yet\n' });
    const sigil = await fy(['round', 'show', '&F12']);
    expect(sigil).toMatchObject({ code: 0, out: 'F12 has no round yet\n' });
    const json = await fy(['round', 'show', 'F12', '--json']);
    expect(json.code).toBe(0);
    expect(RoundsAnswerSchema.parse(JSON.parse(json.out))).toEqual({
      task: 'F12',
      rounds: [],
      round: null,
      issues: [],
      rulings: [],
      more: { findings: null, rulings: null },
    });
  }, 60_000);

  test('a round that is not there, and a task that is not an id, are refused with a sentence', async () => {
    const missing = await fy(['round', 'show', 'F12', '--round', '2']);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('F12 has no round 2');
    const bad = await fy(['round', 'show', 'nope']);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('is not a task id');
    const bare = await fy(['round', 'show', 'F12', '--round']);
    expect(bare).toMatchObject({ code: 2 });
    expect(bare.err).toContain('--round needs a value');
  }, 60_000);

  test('the owner may read a round but not speak in it', async () => {
    const finding = await fy(['round', 'finding', 'F12', '--lens', 'rules', '--severity', 'high', '--text', 'x']);
    expect(finding.code).toBe(1);
    expect(finding.err).not.toBe('');
    const verdict = await fy(['round', 'verdict', 'F12', '--ready', '--sha', HEAD]);
    expect(verdict.code).toBe(1);
    expect(verdict.err).not.toBe('');
  }, 60_000);

  test('the design verb is on the real manifest: a bad answer is a usage sentence, and the owner is not the design reviewer', async () => {
    const bare = await fy(['round', 'design', 'F12', '--decision', 'patch']);
    expect(bare.code).not.toBe(0);
    expect(bare.err).toContain('--invariant');
    const answer = await fy([
      'round',
      'design',
      'F12',
      '--decision',
      'redesign',
      '--invariant',
      'one owner per row',
      '--why',
      'three doors',
    ]);
    expect(answer.code).toBe(1);
    expect(answer.err).not.toBe('');
  }, 60_000);
});
