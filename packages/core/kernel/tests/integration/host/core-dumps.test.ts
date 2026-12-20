/**
 * The daemon never writes a core dump (docs/secrets.md §Core dumps). The kernel is asked, not the code: a child process
 * that starts with NO core limit runs what `fyd` runs first, and `/proc/self/limits` says what the kernel then holds.
 */
import { afterEach, expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeCoreDumpsAtStart,
  coreDumpsClosed,
  readCoreDumpState,
  secretMemoryRefusal,
  THIS_HOST,
} from '../../../host/adapters/core-dumps.ts';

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

test.skipIf(!linux)('what fyd runs first leaves the kernel holding core limit 0 (soft and hard)', () => {
  const script = `
    import { closeCoreDumpsAtStart, readCoreDumpState } from ${JSON.stringify(ADAPTER)};
    import { readFileSync } from 'node:fs';
    closeCoreDumpsAtStart(line => console.error(line));
    console.log(JSON.stringify({ limits: readFileSync('/proc/self/limits', 'utf8'), state: readCoreDumpState() }));
  `;
  const ran = startOpen(['bun', '-e', script]);
  expect(ran.stderr).toBe('');
  const { limits, state } = JSON.parse(ran.stdout) as { limits: string; state: unknown };
  expect(coreRow(limits).slice(1, 3)).toEqual(['0', '0']); // soft, hard
  expect(state).toEqual({ platform: 'linux', soft: 0, hard: 0 });
});

/**
 * A pinned spawn: the child's cwd is `/proc/<this pid>/fd/<n>`, which is how the kernel hands a held folder to a child
 * (`ProcfsSessionRootPinner`). Run in a process that has closed core dumps; `dumpable` first clears the flag the way a
 * `prctl(PR_SET_DUMPABLE, 0)` does, which is the control that proves this spawn can fail.
 */
const pinnedSpawn = (dumpable: boolean): { stdout: string; stderr: string; exitCode: number | null } => {
  const script = `
    import { dlopen, FFIType } from 'bun:ffi';
    import { openSync, statSync } from 'node:fs';
    import { closeCoreDumpsAtStart } from ${JSON.stringify(ADAPTER)};
    closeCoreDumpsAtStart(line => console.error(line));
    if (${String(!dumpable)}) {
      const libc = dlopen('libc.so.6', { prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 } });
      libc.symbols.prctl(4, 0n, 0n, 0n, 0n); // PR_SET_DUMPABLE, 0
    }
    const fd = openSync('/tmp', 'r');
    const alias = \`/proc/\${process.pid}/fd/\${fd}\`;
    const owner = statSync('/proc/self/fd').uid;
    try {
      const child = Bun.spawnSync(['pwd'], { cwd: alias });
      console.log(JSON.stringify({ owner, uid: process.getuid?.(), exit: child.exitCode, out: child.stdout.toString().trim() }));
    } catch (error) {
      console.log(JSON.stringify({ owner, uid: process.getuid?.(), threw: String(error) }));
    }
  `;
  return startOpen(['bun', '-e', script]);
};

test.skipIf(!linux)('a pinned spawn (cwd = /proc/<daemon>/fd/<n>) still works once core dumps are closed', () => {
  const ran = pinnedSpawn(true);
  expect(ran.stderr).toBe('');
  const result = JSON.parse(ran.stdout) as { owner: number; uid: number; exit?: number; out?: string; threw?: string };
  expect(result.threw).toBeUndefined();
  expect(result).toMatchObject({ exit: 0, out: '/tmp' });
  expect(result.owner).toBe(result.uid); // /proc/<pid>/fd stays the daemon's own, not root's
});

test.skipIf(!linux || process.getuid?.() === 0)(
  'the same spawn FAILS with EACCES once the process is made non-dumpable (the regression this test guards)',
  () => {
    const result = JSON.parse(pinnedSpawn(false).stdout) as { owner: number; uid: number; threw?: string };
    expect(result.owner).toBe(0); // root-owned: a PR_SET_DUMPABLE of 0 is what turned it so
    expect(result.threw).toContain('EACCES');
  },
);

test.skipIf(!linux)(
  'a plugin child gets the same close: the daemon reads its children in /proc, so none is made non-dumpable',
  () => {
    const script = `
    import { closeCoreDumpsAtStart, readCoreDumpState } from ${JSON.stringify(ADAPTER)};
    closeCoreDumpsAtStart(line => console.error(line));
    console.log(JSON.stringify(readCoreDumpState()));
  `;
    const ran = startOpen(['bun', '-e', script]);
    expect(JSON.parse(ran.stdout)).toEqual({ platform: 'linux', soft: 0, hard: 0 });
  },
);

test.skipIf(!linux)('the limit cannot be raised again by the process that closed it', () => {
  const script = `
    import { closeCoreDumpsAtStart } from ${JSON.stringify(ADAPTER)};
    closeCoreDumpsAtStart(() => {});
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
    expect(ran.stdout).toContain('(this binary closes core dumps at start)');
    expect(ran.exitCode).toBe(0);
  },
  120_000, // fyd --check loads every plugin; the child has its own 90 s limit
);

/**
 * The same adapter, called in THIS process through its host port (platform, libc, limit) so every branch runs against the real
 * kernel and the real libc, with nothing skipped: a platform it does not support, a libc that is not there, a limit the kernel
 * refuses. The first test closes this test runner's own core limit, which is exactly what `fyd` does to itself.
 */
const supported = process.platform === 'linux' || process.platform === 'darwin';
const warnings = (): { warn: (line: string) => void; lines: string[] } => {
  const lines: string[] = [];
  return { warn: line => void lines.push(line), lines };
};
const UNKNOWN = { soft: undefined, hard: undefined };

test.skipIf(!supported)(
  'in this process: closing core dumps says nothing and the kernel then reads soft 0, hard 0',
  () => {
    const { warn, lines } = warnings();
    closeCoreDumpsAtStart(warn);
    expect(lines).toEqual([]);
    const state = readCoreDumpState();
    expect(state).toEqual({ platform: process.platform, soft: 0, hard: 0 });
    expect(coreDumpsClosed(state)).toBe(true);
  },
);

test.skipIf(process.platform !== 'linux')(
  'a macOS host is closed and read through the same calls (the Linux libc answers the same RLIMIT_CORE)',
  () => {
    const { warn, lines } = warnings();
    const mac = { ...THIS_HOST, platform: 'darwin' };
    closeCoreDumpsAtStart(warn, mac);
    expect(lines).toEqual([]);
    expect(readCoreDumpState(mac)).toEqual({ platform: 'darwin', soft: 0, hard: 0 });
  },
);

test('a platform with no core limit to ask: the state is unknown, and closing says so once instead of throwing', () => {
  const { warn, lines } = warnings();
  const other = { ...THIS_HOST, platform: 'win32' };
  expect(readCoreDumpState(other)).toEqual({ platform: 'win32', ...UNKNOWN });
  closeCoreDumpsAtStart(warn, other);
  expect(lines).toEqual([
    'core dumps could not be closed; a crash could write the secrets this process holds to a core file.',
  ]);
});

test('a libc that is not there: every fact is unknown, the close says so once and never throws', () => {
  const { warn, lines } = warnings();
  const missing = { ...THIS_HOST, libc: '/nonexistent/libc-for-this-test.so' };
  expect(readCoreDumpState(missing)).toEqual({ platform: process.platform, ...UNKNOWN });
  expect(() => closeCoreDumpsAtStart(warn, missing)).not.toThrow();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('core dumps could not be closed');
});

test.skipIf(!supported)(
  'a limit the kernel refuses (setrlimit and getrlimit return non-zero): unknown, and the close says so',
  () => {
    const { warn, lines } = warnings();
    const refused = { ...THIS_HOST, resource: 9999 }; // no such resource: EINVAL from the kernel, through the real libc
    expect(readCoreDumpState(refused)).toEqual({ platform: process.platform, ...UNKNOWN });
    closeCoreDumpsAtStart(warn, refused);
    expect(lines).toHaveLength(1);
    expect(coreDumpsClosed(readCoreDumpState(refused))).toBe(false);
  },
);

/** Permanent dumpability changes stay in children: this runner also proves daemon FD-pinned spawns. */
function workerProtection(patch: Record<string, unknown> = {}, confirm = true) {
  const source = `import { dlopen, FFIType } from 'bun:ffi';
    import { secretMemoryRefusal, readCoreDumpState, THIS_HOST } from ${JSON.stringify(ADAPTER)};
    const sentence = secretMemoryRefusal({...THIS_HOST, ...${JSON.stringify(patch)}}, ${confirm ? 'undefined' : '() => false'});
    let dumpable;
    if (process.platform === 'linux') {
      const libc = dlopen(THIS_HOST.libc, {prctl:{args:[FFIType.i32,FFIType.u64,FFIType.u64,FFIType.u64,FFIType.u64],returns:FFIType.i32}});
      dumpable = libc.symbols.prctl(3,0n,0n,0n,0n); libc.close();
    }
    console.log(JSON.stringify({sentence:sentence ?? null,state:readCoreDumpState(),dumpable}));`;
  const child = Bun.spawnSync([process.execPath, '--eval', source], { stdout: 'pipe', stderr: 'pipe' });
  expect(child.exitCode).toBe(0);
  return JSON.parse(child.stdout.toString()) as {
    sentence: string | null;
    state: { soft: number; hard: number };
    dumpable?: number;
  };
}

test('secret-holding workers refuse every unconfirmed kernel state before reading a sign-in', () => {
  expect(workerProtection({ resource: 9999 }).sentence).toContain('sign-in was refused before it was read');
  expect(workerProtection({ libc: '/nonexistent/libc-for-this-test.so' }).sentence).toContain('crash dumps');
  expect(workerProtection({ platform: 'unsupported' }).sentence).toContain('crash dumps');
  if (process.platform === 'linux') expect(workerProtection({}, false).sentence).toContain('crash dumps');
});

test.skipIf(!supported)(
  'worker protection reads both closed limits back, plus Linux dumpability for piped dumps',
  () => {
    const actual = workerProtection();
    expect(actual.sentence).toBeNull();
    expect(actual.state).toMatchObject({ soft: 0, hard: 0 });
    if (process.platform === 'linux') expect(actual.dumpable).toBe(0);
  },
);

test.skipIf(process.platform !== 'linux')('the macOS worker path uses verified core limits without Linux prctl', () => {
  const actual = workerProtection({ platform: 'darwin' });
  expect(actual.sentence).toBeNull();
  expect(actual.state).toMatchObject({ soft: 0, hard: 0 });
  expect(actual.dumpable).toBe(1);
});

test.skipIf(!linux)('the worker guard confirms native dumpability and every refusal in the owning CI group', () => {
  const library = dlopen(THIS_HOST.libc, {
    prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
  });
  const before = library.symbols.prctl(3, 0n, 0n, 0n, 0n);
  try {
    expect(before).toBeGreaterThanOrEqual(0);
    expect(secretMemoryRefusal()).toBeUndefined();
    expect(library.symbols.prctl(3, 0n, 0n, 0n, 0n)).toBe(0);
    expect(secretMemoryRefusal({ ...THIS_HOST, libc: '/nonexistent/worker-guard-test.so' })).toContain('crash dumps');
    expect(secretMemoryRefusal({ ...THIS_HOST, platform: 'unsupported' })).toContain('crash dumps');
    expect(secretMemoryRefusal({ ...THIS_HOST, resource: 9999 })).toContain('crash dumps');
  } finally {
    // This serial test owns no secret. Put its flag back synchronously, before another fixture needs /proc/<pid>/fd.
    const restored = before < 0 ? -1 : library.symbols.prctl(4, BigInt(before), 0n, 0n, 0n);
    library.close();
    expect(restored).toBe(0);
  }
});
