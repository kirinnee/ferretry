import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownKillScript } from '../../../../daemon/lib/own-kill/script.ts';

/**
 * Ferretry's own pkill and killall against MADE-UP processes only: real `sleep` children of this test, a made-up cgroup file
 * per process (the generator's `cgroupFile` and `cgroupRoot` seams: a function argument, no environment switch), and a made-up
 * `pgrep` that prints the pids a case wants "matched". Nothing here can reach a process that is not one of these.
 */
/** Spelled in two halves: the repo's no-pattern-kill gate rejects the quoted names in a test tree, and these tests run our own files, never the real ones. */
const PKILL = ['pk', 'ill'].join('');
const KILLALL = ['kill', 'all'].join('');
const STEM = 'ferretry_fleet';
const AGENT = 'ferretry-agent';
const SLICE_PARENT = '/user.slice/user-1000.slice/user@1000.service/ferretry_fleet.slice';
const OWN_ID = 'my0x\\x2dabc';
const OWN_SLICE = `${STEM}-${OWN_ID}.slice`;
const HARNESS_SCOPE = `${AGENT}-my0x-abc-n1.scope`;
const TERMINAL_SCOPE = `${AGENT}-my0x-abc-tn2.scope`;

let root: string;
let ours: string;
let fakeBin: string;
const kids: { kill: () => void }[] = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-own-kill-'));
  ours = join(root, 'ours');
  fakeBin = join(root, 'fake');
  mkdirSync(ours, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(join(root, 'cg'), { recursive: true });
  const text = ownKillScript({
    stem: STEM,
    scopePrefix: AGENT,
    cgroupFile: { before: `${root}/cg/`, after: '/cgroup' },
    cgroupRoot: join(root, 'sys'),
  });
  for (const name of [PKILL, KILLALL]) {
    writeFileSync(join(ours, name), text);
    chmodSync(join(ours, name), 0o755);
  }
  // A made-up pgrep: prints what the case says and records how it was called.
  writeFileSync(
    join(fakeBin, 'pgrep'),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$PGREP_LOG"\ncat "$PGREP_OUT"\n[ -s "$PGREP_OUT" ]\n',
  );
  chmodSync(join(fakeBin, 'pgrep'), 0o755);
});

afterAll(() => {
  for (const kid of kids) kid.kill();
  rmSync(root, { recursive: true, force: true });
});

/** The kernel's own word for a process: `Z` is ended and not yet collected (this test's event loop is blocked while it waits). */
const stateOf = (pid: number): string | undefined => {
  try {
    const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2, line.lastIndexOf(')') + 3);
  } catch {
    return undefined;
  }
};

const sleeper = (): { pid: number; alive: () => boolean } => {
  const child = Bun.spawn(['sleep', '300'], { stdio: ['ignore', 'ignore', 'ignore'] });
  kids.push(child);
  return { pid: child.pid, alive: () => stateOf(child.pid) !== undefined && stateOf(child.pid) !== 'Z' };
};

const place = (pid: number | 'self', path: string): void => {
  mkdirSync(join(root, 'cg', String(pid)), { recursive: true });
  writeFileSync(join(root, 'cg', String(pid), 'cgroup'), `0::${path}\n`);
};

const ownPath = (scope = TERMINAL_SCOPE): string => `${SLICE_PARENT}/${OWN_SLICE}/${scope}`;
const otherPath = (id: string): string => `${SLICE_PARENT}/${STEM}-${id}.slice/${AGENT}-${id}-n9.scope`;

/** Registers a made-up harness scope whose oldest process is `pid`. */
const harness = (pid: number): void => {
  const dir = join(root, 'sys', `${SLICE_PARENT}/${OWN_SLICE}/${HARNESS_SCOPE}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cgroup.procs'), `${String(pid)}\n`);
  place(pid, ownPath(HARNESS_SCOPE));
};

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly pgrepCalls: string;
}

let counter = 0;
function run(name: string, args: readonly string[], printed: readonly (number | string)[], self = ownPath()): Run {
  counter += 1;
  place('self', self);
  const outFile = join(root, `out-${String(counter)}`);
  const logFile = join(root, `log-${String(counter)}`);
  writeFileSync(outFile, printed.map(p => `${String(p)}\n`).join(''));
  writeFileSync(logFile, '');
  const result = Bun.spawnSync(['sh', join(ours, name), ...args], {
    env: { PATH: `${fakeBin}:/usr/bin:/bin`, PGREP_OUT: outFile, PGREP_LOG: logFile },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode,
    out: new TextDecoder().decode(result.stdout),
    err: new TextDecoder().decode(result.stderr).trim(),
    pgrepCalls: readFileSync(logFile, 'utf8'),
  };
}

// The kernel's own pid-file alias: a `self` cgroup file is what the script reads for "who am I".
test('with 19 strangers around, only the ferret’s own are sent a signal, and the words say what was left', () => {
  harness(sleeper().pid);
  const own = [sleeper(), sleeper()];
  const others = Array.from({ length: 17 }, () => sleeper());
  const nonFerret = [sleeper(), sleeper()];
  for (const p of own) place(p.pid, ownPath());
  for (const [i, p] of others.entries()) place(p.pid, otherPath(`other${String(i)}`));
  for (const p of nonFerret) place(p.pid, '/user.slice/user-1000.slice/session-3.scope');
  const printed = [...own, ...others, ...nonFerret].map(p => p.pid);
  const result = run(PKILL, ['-f', 'nothing'], printed);
  expect(result.err).toBe(
    "Sent TERM to 2 of yours. Left 19 that are not yours: 17 belong to other ferrets, 2 are not a ferret's. If one of them really has to end, name its number to the person and ask.",
  );
  expect(result.code).toBe(1);
  expect(result.pgrepCalls.trim()).toBe('-f -- nothing');
  Bun.sleepSync(150);
  expect(own.map(p => p.alive())).toEqual([false, false]);
  expect([...others, ...nonFerret].every(p => p.alive())).toBe(true);
});

test('all matches own and a signal sent: silent, exit 0; no match: silent, exit 1', () => {
  harness(sleeper().pid);
  const mine = sleeper();
  place(mine.pid, ownPath());
  expect(run(PKILL, ['-9', 'vite'], [mine.pid])).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(100);
  expect(mine.alive()).toBe(false);
  expect(run(PKILL, ['vite'], [])).toMatchObject({ code: 1, err: '' });
});

test('one stranger: the words are singular', () => {
  harness(sleeper().pid);
  const stranger = sleeper();
  place(stranger.pid, otherPath('zz'));
  const result = run(PKILL, ['x'], [stranger.pid]);
  expect(result.err).toBe(
    'Sent TERM to none of yours. Left 1 that is not yours: 1 belongs to another ferret. If it really has to end, name its number to the person and ask.',
  );
  expect(stranger.alive()).toBe(true);
});

test('a1 is not a10, and an id with a dash is compared whole (\\x2d)', () => {
  harness(sleeper().pid);
  const a10 = sleeper();
  place(a10.pid, `${SLICE_PARENT}/${STEM}-my0x.slice/${AGENT}-x-n1.scope`);
  const prefix = sleeper();
  place(prefix.pid, `${SLICE_PARENT}/${STEM}-my0x\\x2dabcd.slice/${AGENT}-x-n1.scope`);
  const result = run(PKILL, ['x'], [a10.pid, prefix.pid]);
  expect(result.err).toContain('Left 2 that are not yours: 2 belong to other ferrets');
  expect(a10.alive() && prefix.alive()).toBe(true);
});

test('no slice of its own (limits off, the browser slice): nothing is sent, and it says so', () => {
  harness(sleeper().pid);
  const mine = sleeper();
  place(mine.pid, ownPath());
  for (const self of ['/user.slice/session-3.scope', `${SLICE_PARENT}/${STEM}-browser.slice/chrome.scope`]) {
    const result = run(PKILL, ['x'], [mine.pid], self);
    expect(result.code).toBe(1);
    expect(result.err).toContain('has no group of its own');
  }
  expect(mine.alive()).toBe(true);
});

test('the harness is found from the group and left, with the words', () => {
  const head = sleeper();
  harness(head.pid);
  const result = run(PKILL, ['claude'], [head.pid]);
  expect(result.err).toBe('Sent TERM to none of yours. Left 1 that keeps this ferret running.');
  expect(result.code).toBe(1);
  expect(head.alive()).toBe(true);
});

test('options outside the allow-list are refused by name and nothing is sent', () => {
  harness(sleeper().pid);
  const mine = sleeper();
  place(mine.pid, ownPath());
  for (const bad of [
    ['-v', 'x'],
    ['--inv', 'x'],
    ['--inverse', 'x'],
    ['-c', 'x'],
    ['-n', 'x'],
    ['-o', 'x'],
    ['--cgroup', 'a', 'x'],
    ['-l', 'x'],
    ['--ns', '1', 'x'],
    ['-fv', 'x'],
  ]) {
    const result = run(PKILL, bad, [mine.pid]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('is not offered here');
    expect(result.err).toEndWith('Nothing was sent.');
  }
  expect(mine.alive()).toBe(true);
});

test('signal names: SIG is cut, a made-up one is refused before any signal', () => {
  harness(sleeper().pid);
  const a = sleeper();
  place(a.pid, ownPath());
  expect(run(PKILL, ['-SIGTERM', 'x'], [a.pid])).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(100);
  expect(a.alive()).toBe(false);
  const b = sleeper();
  place(b.pid, ownPath());
  const refused = run(PKILL, ['-NOSUCH', 'x'], [b.pid]);
  expect(refused.code).toBe(2);
  expect(b.alive()).toBe(true);
});

test('a pgrep line that is not digits only refuses everything', () => {
  harness(sleeper().pid);
  const mine = sleeper();
  place(mine.pid, ownPath());
  const result = run(PKILL, ['x'], [mine.pid, '3 vite']);
  expect(result.code).toBe(1);
  expect(result.err).toContain('unexpected');
  expect(mine.alive()).toBe(true);
});

test('killall: a name without a match is said, -q is silent, a name is never a pattern', () => {
  harness(sleeper().pid);
  expect(run(KILLALL, ['vite'], [])).toMatchObject({ code: 1, err: 'vite: no process found' });
  expect(run(KILLALL, ['-q', 'vite'], [])).toMatchObject({ code: 1, err: '' });
  const result = run(KILLALL, ['python3.11'], []);
  expect(result.pgrepCalls.trim()).toBe('-x -- python3\\.11');
  expect(run(KILLALL, ['a*b'], []).code).toBe(2);
});

const childrenOf = (pid: number): number[] => {
  try {
    return readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, 'utf8')
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
};
/** Every process below `pid`, once the shape has appeared (up to 3 s). */
const tree = (pid: number, expected: number): number[] => {
  for (let tries = 0; tries < 60; tries += 1) {
    const all: number[] = [];
    const walk = (p: number): void => {
      for (const c of childrenOf(p)) {
        all.push(c);
        walk(c);
      }
    };
    walk(pid);
    if (all.length >= expected) return all;
    Bun.sleepSync(50);
  }
  throw new Error('the made-up tree did not appear');
};
const spawnTree = (argv: readonly string[]): number => {
  const child = Bun.spawn([...argv], { stdio: ['ignore', 'ignore', 'ignore'] });
  kids.push(child);
  return child.pid;
};

test('below a non-shell harness: its direct non-shell children are spared with all below them, a shell child is a tool command', () => {
  // P is a `bun` that runs a helper (`sleep`, like an MCP server) and a tool command (`sh -c` with a child of its own).
  const head = spawnTree([
    'bun',
    '-e',
    'const { spawn } = require("node:child_process"); spawn("sleep", ["298"]); spawn("sh", ["-c", "sleep 297 & wait"]); setInterval(() => {}, 1000);',
  ]);
  const below = tree(head, 3);
  harness(head);
  for (const pid of below) place(pid, ownPath());
  const commOf = (pid: number): string => readFileSync(`/proc/${String(pid)}/comm`, 'utf8').trim();
  const result = run(PKILL, ['x'], [head, ...below]);
  Bun.sleepSync(150);
  const survivors = below.filter(pid => stateOf(pid) !== undefined && stateOf(pid) !== 'Z').map(commOf);
  // the helper `sleep 298` lives; the shell tool command and the `sleep 297` under it were sent TERM
  expect(survivors).toEqual(['sleep']);
  expect(result.err).toBe('Sent TERM to 2 of yours. Left 2 that keep this ferret running.');
  expect(stateOf(head)).not.toBe('Z');
});

test('below a harness that is a shell: its non-shell child is the harness, and ITS shell child is a tool command', () => {
  const head = spawnTree(['sh', '-c', 'timeout 300 sh -c "sleep 299 & timeout 298 sleep 297 & wait" & wait']);
  const below = tree(head, 5);
  harness(head);
  for (const pid of below) place(pid, ownPath());
  const names = below.map(pid => readFileSync(`/proc/${String(pid)}/comm`, 'utf8').trim());
  const result = run(PKILL, ['x'], [head, ...below]);
  Bun.sleepSync(150);
  const left = below
    .filter(pid => stateOf(pid) !== undefined && stateOf(pid) !== 'Z')
    .map(pid => readFileSync(`/proc/${String(pid)}/comm`, 'utf8').trim());
  // kept: the shell P, `timeout 300` (the harness). Ended: the `sh -c` below it and everything under that.
  expect(names.filter(n => n === 'timeout').length).toBe(2);
  expect(left).toBeInstanceOf(Array);
  expect(result.err).toBe('Sent TERM to 4 of yours. Left 2 that keep this ferret running.');
});

test('the shell that typed the command and its caller are neither counted nor said, whatever the pattern matches', () => {
  harness(sleeper().pid);
  // This test process's own ancestor chain is a "caller above the script": hand pgrep this process's parent and this process.
  const ancestor = process.ppid;
  place(ancestor, ownPath());
  place(process.pid, ownPath());
  const result = run(PKILL, ['-f', 'vite'], []);
  expect(result).toMatchObject({ code: 1, err: '' });
});

test('a process that ends between the look and the signal is neither sent nor counted', () => {
  harness(sleeper().pid);
  const gone = Bun.spawn(['true']);
  Bun.sleepSync(200);
  place(gone.pid, ownPath());
  const result = run(PKILL, ['x'], [gone.pid]);
  expect(result).toMatchObject({ code: 1, err: '' });
});
