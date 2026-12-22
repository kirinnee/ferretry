import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `fyd --check` (R689), through the real `fyd` (a child process): it reports whether the daemon would start and exits
 * WITHOUT creating, locking or binding anything: the home is byte-for-byte as it was and the port stays free. Each test
 * starts the whole host graph in a child (seconds of CPU on a busy machine), so they are integration tests with a budget
 * that says so; the pure decisions (`checkHost`, `classifyConnectError`) stay beside them as unit tests.
 */
const FYD = join(import.meta.dir, '../../../host/fyd.ts');
const parents: string[] = [];
afterAll(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

/** Async, so the independent tests below overlap their child hosts instead of queuing behind one blocked event loop. */
async function check(home: string, port: number, ...extra: string[]) {
  const child = Bun.spawn(['bun', FYD, '--check', ...extra], {
    env: { ...process.env, FY_HOME: home, FY_PORT: String(port) },
    timeout: 50_000,
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, out };
}

const snapshot = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).map(
    entry => `${join(entry.parentPath, entry.name)}:${statSync(join(entry.parentPath, entry.name)).mtimeMs}`,
  );

// The port-0 case ("the operating system will assign the port", exit 0) is proved HERE: a missing home is checked on FY_PORT 0, so a
// separate port-0-only test hit the same branch and was dropped.
test.concurrent('V-0506 R689 --check on a missing home reports it would create one, creates nothing and binds nothing', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const home = join(parent, 'home');
  const answer = await check(home, 0);
  expect(answer.code).toBe(0);
  expect(answer.out).toContain('would create it');
  expect(answer.out).toContain('the operating system will assign the port');
  expect(existsSync(home)).toBe(false);
}, 60_000);

test.concurrent('V-0506 R689 --check on an existing home leaves every entry untouched', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const home = join(parent, 'home');
  mkdirSync(join(home, 'run'), { recursive: true });
  writeFileSync(
    join(home, 'home.json'),
    `${JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-01-01T00:00:00.000Z' })}\n`,
  );
  const before = snapshot(home);
  const answer = await check(home, 0);
  expect(answer.code).toBe(0);
  expect(answer.out).toContain('a Ferretry home');
  expect(snapshot(home)).toEqual(before);
}, 60_000);

test.concurrent('V-0506 R689 --check refuses 78 for a home that is not a Ferretry home and touches nothing', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const home = join(parent, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'stray.txt'), 'x');
  const before = snapshot(home);
  const answer = await check(home, 0);
  expect(answer.code).toBe(78);
  expect(snapshot(home)).toEqual(before);
}, 60_000);

test.concurrent('V-0506 R689 --check exits 69 when something that is not this daemon holds the port', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const holder = Bun.serve({ port: 0, fetch: () => new Response('') });
  try {
    const answer = await check(join(parent, 'home'), holder.port as number);
    expect(answer.code).toBe(69);
    expect(answer.out).toContain('not a fyd');
  } finally {
    void holder.stop(true);
  }
}, 60_000);

test.concurrent('V-0506 R689 --check exits 78 and says `taken — another fyd, pid N` when a live fyd recorded this port', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-check-'));
  parents.push(parent);
  const home = join(parent, 'home');
  mkdirSync(join(home, 'run'), { recursive: true });
  writeFileSync(
    join(home, 'home.json'),
    `${JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-01-01T00:00:00.000Z' })}\n`,
  );
  const holder = Bun.serve({ port: 0, fetch: () => new Response('') });
  try {
    const port = holder.port as number;
    writeFileSync(
      join(home, 'run/daemon.json'),
      `${JSON.stringify({ format: 1, socket: join(home, 'run/fyd.sock'), host: '127.0.0.1', port, pid: process.pid, version: '5.0.0' })}\n`,
    );
    const answer = await check(home, port);
    expect(answer.code).toBe(78);
    expect(answer.out).toContain(`taken — another fyd, pid ${process.pid}`);
    expect(answer.out).toContain('fy daemon stop');
  } finally {
    void holder.stop(true);
  }
}, 60_000);
