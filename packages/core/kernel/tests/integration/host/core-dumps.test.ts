/**
 * The daemon never writes a core dump (docs/secrets.md §Core dumps). The kernel is asked, not the code: a child process
 * that starts with NO core limit runs what `fyd` runs first, and `/proc/self/limits` says what the kernel then holds.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KERNEL = join(import.meta.dir, '../../..');
const ADAPTER = join(KERNEL, 'host/adapters/core-dumps.ts');
const FYD = join(KERNEL, 'host/fyd.ts');
const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

const linux = process.platform === 'linux';

/** Runs `command` with the soft core limit lifted as far as this account's hard limit allows, so the child starts open. */
const startOpen = (command: readonly string[]): { stdout: string; stderr: string; exitCode: number | null } => {
  const child = Bun.spawnSync(
    ['sh', '-c', 'ulimit -S -c unlimited 2>/dev/null || ulimit -S -c $(ulimit -H -c); exec "$@"', 'sh', ...command],
    {
      timeout: 90_000,
    },
  );
  return { stdout: child.stdout.toString(), stderr: child.stderr.toString(), exitCode: child.exitCode };
};

const coreRow = (limits: string): readonly string[] =>
  (limits.split('\n').find(line => line.startsWith('Max core file size')) ?? '').trim().split(/\s{2,}/u);

test.skipIf(!linux)(
  'what fyd runs first leaves the kernel holding core limit 0 (soft and hard) and not dumpable',
  () => {
    const script = `
    import { closeCoreDumpsAtStart, readCoreDumpState } from ${JSON.stringify(ADAPTER)};
    import { readFileSync } from 'node:fs';
    closeCoreDumpsAtStart(false, line => console.error(line));
    console.log(JSON.stringify({ limits: readFileSync('/proc/self/limits', 'utf8'), state: readCoreDumpState() }));
  `;
    const ran = startOpen(['bun', '-e', script]);
    expect(ran.stderr).toBe('');
    const { limits, state } = JSON.parse(ran.stdout) as { limits: string; state: unknown };
    expect(coreRow(limits).slice(1, 3)).toEqual(['0', '0']); // soft, hard
    expect(state).toEqual({ platform: 'linux', soft: 0, hard: 0, dumpable: false });
  },
);

test.skipIf(!linux)(
  'a plugin child gets the limit and keeps the dumpable flag (the daemon reads its children in /proc)',
  () => {
    const script = `
    import { closeCoreDumpsAtStart, readCoreDumpState } from ${JSON.stringify(ADAPTER)};
    closeCoreDumpsAtStart(true, line => console.error(line));
    console.log(JSON.stringify(readCoreDumpState()));
  `;
    const ran = startOpen(['bun', '-e', script]);
    expect(JSON.parse(ran.stdout)).toEqual({ platform: 'linux', soft: 0, hard: 0, dumpable: true });
  },
);

test.skipIf(!linux)('the limit cannot be raised again by the process that closed it', () => {
  const script = `
    import { closeCoreDumpsAtStart } from ${JSON.stringify(ADAPTER)};
    closeCoreDumpsAtStart(false, () => {});
    const raised = Bun.spawnSync(['sh', '-c', 'ulimit -S -c unlimited 2>&1; ulimit -c']);
    console.log(raised.stdout.toString().trim().split('\\n').at(-1));
  `;
  expect(startOpen(['bun', '-e', script]).stdout.trim()).toBe('0'); // a child of it inherits 0 and cannot raise it
});

test.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')(
  'fyd --check closes core dumps, says so, and exits 0',
  () => {
    const parent = mkdtempSync(join(tmpdir(), 'fyd-core-dumps-'));
    parents.push(parent);
    const home = join(parent, 'home');
    mkdirSync(join(home, 'run'), { recursive: true });
    writeFileSync(
      join(home, 'home.json'),
      `${JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-01-01T00:00:00.000Z' })}\n`,
    );
    const ran = startOpen(['env', `FY_HOME=${home}`, 'FY_PORT=0', 'bun', FYD, '--check']);
    expect(ran.stdout).toContain('core dumps   core limit 0 bytes (hard 0 bytes)');
    expect(ran.stdout).toContain('(closed at every start)');
    expect(ran.exitCode).toBe(0);
  },
  120_000, // fyd --check loads every plugin; the child has its own 90 s limit
);
