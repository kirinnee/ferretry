/**
 * What `testDaemon` (testing/test-daemon.ts) promises every test that boots a real `fyd`:
 * 1. `FY_RELAY_DIRECTORY_ORIGIN=off` really keeps it off the hosted relay: not one fetch or socket to it, proved by the
 *    guard's own record of every attempt (and the same boot WITHOUT the switch is recorded, so the guard is not blind);
 * 2. it dies with the test process that started it, even when that process is killed with SIGKILL and no teardown runs.
 */
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDaemon } from '../../../testing/test-daemon.ts';

const FYD = join(import.meta.dir, '../../../host/fyd.ts');
const PARENT = join(import.meta.dir, 'fixtures/daemon-parent.ts');
const roots: string[] = [];
const spawned: Array<{ kill(signal?: number | NodeJS.Signals): void }> = [];
afterAll(() => {
  for (const child of spawned.splice(0)) child.kill('SIGKILL');
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A fresh, empty, valid FY_HOME and the user home beside it. */
function freshRoot(): { root: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'fy-test-daemon-'));
  roots.push(root);
  const home = join(root, 'fy-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'test-daemon', createdAt: '2026-12-12T00:00:00.000Z' }),
  );
  return { root, home };
}

/** Boots a real `fyd`, waits for ready, lets it run `settleMs`, stops it, and returns what the guard recorded. */
async function hostsAttempted(
  directorySwitch: string,
  settleMs: number,
  stopOnFirst = false,
): Promise<readonly string[]> {
  const { root, home } = freshRoot();
  const violations = join(root, 'violations.txt');
  const launch = testDaemon(FYD);
  const child = Bun.spawn({
    cmd: [...launch.cmd],
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: root,
      FY_HOME: home,
      FY_PORT: '0',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_UPDATE_CHECK: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: directorySwitch,
      FY_OFFLINE_VIOLATIONS_FILE: violations,
      ...launch.env,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  spawned.push(child);
  let said = '';
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) said += new TextDecoder().decode(chunk);
  };
  void pump(child.stdout);
  void pump(child.stderr);
  const deadline = Date.now() + 60_000;
  while (!/\bfyd \S+ ready \(/u.test(said) && Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`fyd exited ${String(child.exitCode)}: ${said.slice(-1500)}`);
    await Bun.sleep(100);
  }
  expect(said).toMatch(/\bfyd \S+ ready \(/u);
  // A boot that is expected to reach out is read as soon as the guard records it; one that must not is watched the whole window.
  const settled = Date.now() + settleMs;
  while (Date.now() < settled && !(stopOnFirst && existsSync(violations) && readFileSync(violations, 'utf8') !== ''))
    await Bun.sleep(50);
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  return existsSync(violations) ? readFileSync(violations, 'utf8').split('\n').filter(Boolean) : [];
}

test.concurrent('FY_RELAY_DIRECTORY_ORIGIN=off: a real fyd boot makes no fetch and opens no socket to the hosted relay', async () => {
  expect(await hostsAttempted('off', 4000)).toEqual([]);
}, 90_000);

test.concurrent('control: the same boot without the switch IS recorded reaching for the hosted relay (the guard sees it, and stops it)', async () => {
  const attempted = await hostsAttempted('', 8000, true);
  expect(attempted.length).toBeGreaterThan(0);
  expect(attempted.every(host => /^ferretry-hosted-relay\..+\.workers\.dev$/u.test(host))).toBe(true);
}, 90_000);

test('a test daemon is gone within seconds of its test process being killed with SIGKILL', async () => {
  const { root } = freshRoot();
  const pidFile = join(root, 'daemon.pid');
  const parent = Bun.spawn({ cmd: [process.execPath, PARENT, root, pidFile], stdout: 'ignore', stderr: 'pipe' });
  spawned.push(parent);
  const until = Date.now() + 30_000;
  while (!existsSync(pidFile) && Date.now() < until) await Bun.sleep(50);
  const daemon = Number(readFileSync(pidFile, 'utf8'));
  spawned.push({ kill: signal => void safeKill(daemon, signal) });
  const alive = (): boolean => {
    try {
      process.kill(daemon, 0);
      return true;
    } catch {
      return false;
    }
  };
  // Booted and serving before its parent dies (its run file is written once it listens), so what is proved is a RUNNING
  // daemon dying, not one that never started.
  const serving = Date.now() + 30_000;
  const runFile = join(root, 'fy-home', 'run', 'daemon.json');
  while (!existsSync(runFile) && Date.now() < serving) await Bun.sleep(50);
  expect(existsSync(runFile)).toBe(true);
  expect(alive()).toBe(true);
  parent.kill('SIGKILL');
  await parent.exited;
  const gone = Date.now() + 20_000;
  while (alive() && Date.now() < gone) await Bun.sleep(100);
  expect(alive()).toBe(false);
}, 90_000);

function safeKill(pid: number, signal: number | NodeJS.Signals | undefined): void {
  try {
    process.kill(pid, signal ?? 'SIGTERM');
  } catch {
    // Already gone: that is the point.
  }
}
