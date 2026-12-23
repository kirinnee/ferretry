import { afterEach, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// scripts/local/typecheck-lock.sh is sourced by typecheck.sh: how many typechecks may run at once on this
// machine, and how a run takes one of those slots. A slot is a flock on `<product>-typecheck.lock[.N]`.
const LIB = join(import.meta.dir, 'typecheck-lock.sh');
const GB = 1024 * 1024;

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const scratch = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'fy-typecheck-lock-'));
  temporary.push(directory);
  return directory;
};
const run = (script: string) =>
  spawnSync('bash', ['-c', `set -euo pipefail; source "${LIB}"; ${script}`], { encoding: 'utf8' });
const meminfo = (availableKb: number): string => {
  const file = join(scratch(), 'meminfo');
  writeFileSync(file, `MemTotal: 999999999 kB\nMemAvailable: ${availableKb} kB\n`);
  return file;
};

const loadavg = (one: number): string => {
  const file = join(scratch(), 'loadavg');
  writeFileSync(file, `${one} 20.00 30.00 3/1500 12345\n`);
  return file;
};
const slots = (availableGb: number, load: number, cores = 32, env = ''): string =>
  run(`${env} typecheck_slot_count "${meminfo(availableGb * GB)}" "${loadavg(load)}" ${cores}`).stdout.trim();

test('memory sets one slot per 26 GB available, between 1 and 4, when the CPU is idle', () => {
  expect(slots(10, 0)).toBe('1');
  expect(slots(25, 0)).toBe('1');
  expect(slots(52, 0)).toBe('2');
  expect(slots(80, 0)).toBe('3');
  expect(slots(173, 0)).toBe('4');
  expect(slots(900, 0)).toBe('4');
});

test('the CPU guard gives one slot per 8 idle cores: a box at load 20 of 32 cores gets one, a busy one never none', () => {
  expect(slots(900, 0)).toBe('4'); // 32 idle cores
  expect(slots(900, 6)).toBe('3'); // 26 idle
  expect(slots(900, 16)).toBe('2'); // 16 idle
  expect(slots(900, 20)).toBe('1'); // 12 idle
  expect(slots(900, 60)).toBe('1'); // oversubscribed: still one, a commit is never refused
  expect(slots(900, 31.9)).toBe('1');
});

test('the smaller of the memory and CPU answers wins', () => {
  expect(slots(52, 0)).toBe('2'); // memory is the limit
  expect(slots(900, 16)).toBe('2'); // CPU is the limit
  expect(slots(52, 16)).toBe('2');
  expect(slots(25, 0)).toBe('1');
});

test('an unreadable meminfo, loadavg or core count (a machine without /proc) keeps one at a time', () => {
  const absent = join(scratch(), 'absent');
  expect(run(`typecheck_slot_count "${absent}" "${loadavg(0)}" 32`).stdout.trim()).toBe('1');
  expect(run(`typecheck_slot_count "${meminfo(900 * GB)}" "${absent}" 32`).stdout.trim()).toBe('1');
  expect(run(`typecheck_slot_count "${meminfo(900 * GB)}" "${loadavg(0)}" ""`).stdout.trim()).toBe('1');
  const garbage = join(scratch(), 'meminfo');
  writeFileSync(garbage, 'nothing useful here\n');
  expect(run(`typecheck_slot_count "${garbage}" "${loadavg(0)}" 32`).stdout.trim()).toBe('1');
});

test('TYPECHECK_SLOTS overrides the count, clamped to 1..4; a non-number is ignored', () => {
  expect(slots(900, 60, 32, 'TYPECHECK_SLOTS=3')).toBe('3');
  expect(slots(900, 60, 32, 'TYPECHECK_SLOTS=0')).toBe('1');
  expect(slots(900, 60, 32, 'TYPECHECK_SLOTS=9')).toBe('4');
  expect(slots(900, 0, 32, 'TYPECHECK_SLOTS=banana')).toBe('4');
});

/** Holds an exclusive flock on `path` until killed, and answers once it has it. */
async function holder(path: string): Promise<() => void> {
  const child = spawn('bash', ['-c', `exec 9>>"${path}"; flock -n 9 && echo held; sleep 60`], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>(resolve => child.stdout.once('data', () => resolve()));
  return () => child.kill();
}

test('a free slot is taken at once, and the first slot keeps the original lock file name', () => {
  const dir = scratch();
  const result = run(`typecheck_take_slot "${dir}" fy 2 5; echo "slot=$TYPECHECK_SLOT"`);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('slot=0');
  expect(spawnSync('test', ['-f', join(dir, 'fy-typecheck.lock')]).status).toBe(0);
});

test('with the first slot busy a second run takes the next slot instead of waiting', async () => {
  const dir = scratch();
  const release = await holder(join(dir, 'fy-typecheck.lock'));
  try {
    const started = Date.now();
    const result = run(`typecheck_take_slot "${dir}" fy 2 30; echo "slot=$TYPECHECK_SLOT"`);
    expect(result.stdout).toContain('slot=1');
    expect(result.stderr).not.toContain('waiting');
    expect(Date.now() - started).toBeLessThan(5000);
  } finally {
    release();
  }
});

test('every slot busy: it says it is waiting, gives up after the bound and runs anyway', async () => {
  const dir = scratch();
  const releases = [await holder(join(dir, 'fy-typecheck.lock')), await holder(join(dir, 'fy-typecheck.lock.1'))];
  try {
    const result = run(`typecheck_take_slot "${dir}" fy 2 2; echo "slot=\${TYPECHECK_SLOT:-none}"`);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('waiting for another typecheck');
    expect(result.stderr).toContain('still held after 2 s');
    expect(result.stdout).toContain('slot=none');
  } finally {
    for (const release of releases) release();
  }
});

test('a waiter gets a slot the moment its holder lets go', async () => {
  const dir = scratch();
  const release = await holder(join(dir, 'fy-typecheck.lock'));
  const waiter = spawn(
    'bash',
    ['-c', `source "${LIB}"; typecheck_take_slot "${dir}" fy 1 30; echo "slot=$TYPECHECK_SLOT"`],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  waiter.stdout.on('data', chunk => (out += String(chunk)));
  await new Promise(resolve => setTimeout(resolve, 1500));
  expect(out).toBe('');
  release();
  await new Promise<void>(resolve => waiter.once('exit', () => resolve()));
  expect(out).toContain('slot=0');
});

test('a lock path that is a symlink is refused with a warning and the run goes unlocked', () => {
  const dir = scratch();
  const target = join(dir, 'elsewhere');
  writeFileSync(target, '');
  mkdirSync(join(dir, 'd'));
  spawnSync('ln', ['-s', target, join(dir, 'd', 'fy-typecheck.lock')]);
  const result = run(`typecheck_take_slot "${join(dir, 'd')}" fy 1 2; echo "slot=\${TYPECHECK_SLOT:-none}"`);
  expect(result.stderr).toContain('cannot open the typecheck lock');
  expect(result.stdout).toContain('slot=none');
});

test('READY_VERBOSE=1 says how long a waiter waited for its slot; an ordinary run says nothing new', async () => {
  const dir = scratch();
  const waitFor = async (verbose: string): Promise<string> => {
    const release = await holder(join(dir, 'fy-typecheck.lock'));
    const waiter = spawn(
      'bash',
      [
        '-c',
        `source "${LIB}"; READY_VERBOSE=${verbose} typecheck_take_slot "${dir}" fy 1 30; echo "slot=$TYPECHECK_SLOT"`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let said = '';
    waiter.stderr.on('data', chunk => (said += String(chunk)));
    await new Promise(resolve => setTimeout(resolve, 1500));
    release();
    await new Promise<void>(resolve => waiter.once('exit', () => resolve()));
    return said;
  };
  expect(await waitFor('1')).toMatch(/typecheck slot taken after [1-9]\d* s/u);
  const quiet = await waitFor('');
  expect(quiet).toContain('waiting for another typecheck');
  expect(quiet).not.toContain('slot taken');
});
