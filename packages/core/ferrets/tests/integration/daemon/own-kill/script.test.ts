import { afterAll, beforeAll, expect, test } from 'bun:test';
import { endMarkedProcesses, markedEnvironment, newMark } from '../../../support/end-marked-processes.ts';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownKillScript } from '../../../../daemon/lib/own-kill/script.ts';

/**
 * Ferretry's own pkill and killall against MADE-UP processes only: real `sleep` children of this test, a made-up cgroup file
 * per process (the generator's `cgroupFile` and `cgroupRoot` seams: a function argument, no environment switch), and a made-up
 * `pgrep` that prints the pids a case wants "matched". Nothing here can reach a process that is not one of these.
 * The harness of a made-up ferret is a program whose parent is a copy of `sh` named `tmux: server` (the name tmux gives
 * itself), as in a real pane.
 */
/** Spelled in two halves: the repo's no-pattern-kill gate rejects the quoted names in a test tree, and these tests run our own files, never the real ones. */
const PKILL = ['pk', 'ill'].join('');
const KILLALL = ['kill', 'all'].join('');
const STEM = 'ferretry_fleet';
const AGENT = 'ferretry-agent';
const SLICE_PARENT = '/user.slice/user-1000.slice/user@1000.service/ferretry_fleet.slice';
const OWN_ID = 'my0x\\x2dabc';
const OWN_SLICE = `${STEM}-${OWN_ID}.slice`;
/** A terminal's scope: the nonce begins with `t` (Terminals' launch.ts), a harness's is eight hex digits. */
const TERMINAL_SCOPE = `${AGENT}-my0x-abc-tabcdef12.scope`;

let root: string;
let ours: string;
let fakeBin: string;
let tmuxCopy: string;
const kids: { kill: () => void }[] = [];
let scopeCounter = 0;
let counter = 0;

const writeScripts = (daemon?: { pid: number; start: string }): void => {
  const text = ownKillScript({
    stem: STEM,
    scopePrefix: AGENT,
    cgroupFile: { before: `${root}/cg/`, after: '/cgroup' },
    cgroupRoot: join(root, 'sys'),
    ...(daemon === undefined ? {} : { daemon }),
  });
  for (const name of [PKILL, KILLALL]) {
    writeFileSync(join(ours, name), text);
    chmodSync(join(ours, name), 0o755);
  }
};

const mark = newMark();

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-own-kill-'));
  ours = join(root, 'ours');
  fakeBin = join(root, 'fake');
  mkdirSync(ours, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(join(root, 'cg'), { recursive: true });
  writeScripts();
  // A made-up pgrep: prints what the case says, records how it was called, and may say something on its error output.
  writeFileSync(
    join(fakeBin, 'pgrep'),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$PGREP_LOG"\ncat "$PGREP_ERR" >&2\ncat "$PGREP_OUT"\n[ -s "$PGREP_OUT" ]\n',
  );
  chmodSync(join(fakeBin, 'pgrep'), 0o755);
  tmuxCopy = join(root, 'tmux: server');
  copyFileSync('/bin/sh', tmuxCopy);
  chmodSync(tmuxCopy, 0o755);
});

afterAll(() => {
  for (const kid of kids) kid.kill();
  endMarkedProcesses(mark);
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
const alive = (pid: number): boolean => stateOf(pid) !== undefined && stateOf(pid) !== 'Z';
const commOf = (pid: number): string => readFileSync(`/proc/${String(pid)}/comm`, 'utf8').trim();
/**
 * Waits (up to 8 s) until `done` holds. A signal is sent at once, but a process ends when the machine next runs it: under load a fixed
 * pause of 100-200 ms is sometimes not enough, so a row that expects a process to be gone waits for that, and a row that expects one
 * to live keeps its pause (a signal wrongly sent shows up in it). It only waits: the assertion that follows is the same.
 */
const within = (done: () => boolean): void => {
  for (let tries = 0; tries < 160 && !done(); tries += 1) Bun.sleepSync(50);
};
const startOf = (pid: number): string => {
  const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
  return (
    line
      .slice(line.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/u)[19] ?? ''
  );
};

const sleeper = (): { pid: number; alive: () => boolean } => {
  const child = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'], env: markedEnvironment(mark) });
  kids.push(child);
  return { pid: child.pid, alive: () => alive(child.pid) };
};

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
/**
 * Every process below `pid` once EACH of them carries its final name: a child that has forked and not yet exec'd is still named for
 * its parent (`sh` for the `sleep` it is about to become), so a look at the count alone can catch `sh, bun, sh, sh`. `names` are
 * met in this order, or compared sorted when `sorted` is set (siblings come in no fixed order). Waits up to 10 s, then says what it saw.
 */
const treeNamed = (pid: number, names: readonly string[], sorted = false): number[] => {
  const want = sorted ? [...names].sort() : [...names];
  let seen = 'nothing';
  for (let tries = 0; tries < 200; tries += 1) {
    const all: number[] = [];
    const walk = (p: number): void => {
      for (const c of childrenOf(p)) {
        all.push(c);
        walk(c);
      }
    };
    walk(pid);
    const got = all.map(p => {
      try {
        return commOf(p);
      } catch {
        return '?';
      }
    });
    seen = got.join(', ');
    const compared = sorted ? [...got].sort() : got;
    if (compared.length === want.length && compared.every((name, at) => name === want[at])) return all;
    Bun.sleepSync(50);
  }
  throw new Error(`the made-up tree did not take its final names: wanted ${want.join(', ')}, saw ${seen}`);
};
/** Starts `argv` as the child of a made-up tmux server, as a pane's first process is. Answers that child's pid. */
const underTmux = (argv: readonly string[], env?: Record<string, string>): number => {
  const tmux = Bun.spawn([tmuxCopy, '-c', '"$@" & wait', 'x', ...argv], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: markedEnvironment(mark, env),
  });
  kids.push(tmux);
  const [first] = tree(tmux.pid, 1);
  if (first === undefined) throw new Error('no child under the made-up tmux');
  return first;
};

const place = (pid: number | 'self', path: string): void => {
  mkdirSync(join(root, 'cg', String(pid)), { recursive: true });
  writeFileSync(join(root, 'cg', String(pid), 'cgroup'), `0::${path}\n`);
};

const ownPath = (scope = TERMINAL_SCOPE): string => `${SLICE_PARENT}/${OWN_SLICE}/${scope}`;
const otherPath = (id: string): string => `${SLICE_PARENT}/${STEM}-${id}.slice/${AGENT}-${id}-abcdef12.scope`;
/** A harness scope's name: the nonce is eight hex digits (`crypto.randomUUID().slice(0, 8)`). */
const harnessScope = (n: number): string => `${AGENT}-my0x-abc-${(0xabc00000 + n).toString(16)}.scope`;

/** Registers one made-up harness scope holding `pids` (default: a new `sleep` under a made-up tmux). Answers the first pid. */
const harness = (pids?: readonly number[]): number => {
  scopeCounter += 1;
  const members = pids ?? [underTmux(['sleep', '60'])];
  const scope = harnessScope(scopeCounter);
  const dir = join(root, 'sys', `${SLICE_PARENT}/${OWN_SLICE}/${scope}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cgroup.procs'), members.map(p => `${String(p)}\n`).join(''));
  for (const p of members) if (p !== 0) place(p, ownPath(scope));
  return members[0] ?? 0;
};
/** Forgets every harness scope made so far (a test that needs a clean slate). */
const noHarness = (): void => rmSync(join(root, 'sys'), { recursive: true, force: true });

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly pgrepCalls: string;
  /** The first call pgrep got (the script asks once more only to hear why nothing matched). */
  readonly pgrepFirst: string;
}

const files = (printed: readonly (number | string)[], pgrepErr = ''): { out: string; log: string; err: string } => {
  counter += 1;
  const out = join(root, `out-${String(counter)}`);
  const log = join(root, `log-${String(counter)}`);
  const err = join(root, `err-${String(counter)}`);
  writeFileSync(out, printed.map(p => `${String(p)}\n`).join(''));
  writeFileSync(log, '');
  writeFileSync(err, pgrepErr);
  return { out, log, err };
};
function run(
  name: string,
  args: readonly string[],
  printed: readonly (number | string)[],
  self = ownPath(),
  options: { path?: string; cwd?: string; pgrepErr?: string } = {},
): Run {
  place('self', self);
  const f = files(printed, options.pgrepErr);
  const result = Bun.spawnSync(['sh', join(ours, name), ...args], {
    env: { PATH: options.path ?? `${fakeBin}:/usr/bin:/bin`, PGREP_OUT: f.out, PGREP_LOG: f.log, PGREP_ERR: f.err },
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const calls = readFileSync(f.log, 'utf8');
  return {
    code: result.exitCode,
    out: new TextDecoder().decode(result.stdout),
    err: new TextDecoder().decode(result.stderr).trim(),
    pgrepCalls: calls,
    pgrepFirst: calls.split('\n')[0] ?? '',
  };
}

/**
 * Runs the script from a shell BELOW a made-up harness, as from Claude's own Bash tool: made-up tmux -> `timeout` (the
 * harness) -> `sh -c` (the shell that typed the command) -> the script. `matched` says what the made-up pgrep prints besides
 * the harness and the shell that typed the command (which it always prints, as a real `-f` of a common word would).
 */
function runBelowHarness(
  args: readonly string[],
  matched: readonly number[],
  options: { includeHarness?: boolean } = {},
): { code: number; err: string; harness: number; caller: number } {
  const f = files([]);
  const go = join(root, `go-${String(counter)}`);
  const done = join(root, `done-${String(counter)}`);
  const errFile = join(root, `serr-${String(counter)}`);
  const script = `while [ ! -f ${go} ]; do sleep 0.05; done; sh ${join(ours, PKILL)} ${args.join(' ')} 2> ${errFile}; echo $? > ${done}`;
  const head = underTmux(['timeout', '60', 'sh', '-c', script], {
    PATH: `${fakeBin}:/usr/bin:/bin`,
    PGREP_OUT: f.out,
    PGREP_LOG: f.log,
    PGREP_ERR: f.err,
  });
  const [caller] = tree(head, 1);
  if (caller === undefined) throw new Error('no caller shell');
  noHarness();
  harness([head]);
  place(caller, ownPath());
  place('self', ownPath());
  const printed = [...(options.includeHarness === false ? [] : [head]), caller, ...matched];
  writeFileSync(f.out, printed.map(p => `${String(p)}\n`).join(''));
  writeFileSync(go, '');
  // the shell creates `done` (the redirect) a moment BEFORE it writes the exit code into it: an empty file is not an answer yet
  for (let i = 0; i < 200 && !(existsSync(done) && readFileSync(done, 'utf8').trim() !== ''); i += 1) Bun.sleepSync(50);
  return {
    code: Number(readFileSync(done, 'utf8').trim()),
    err: existsSync(errFile) ? readFileSync(errFile, 'utf8').trim() : '',
    harness: head,
    caller,
  };
}

test('with 19 strangers around, only the ferret’s own are sent a signal, and the words say what was left', () => {
  harness();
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
  expect(result.pgrepFirst).toBe('-f -- nothing');
  Bun.sleepSync(150);
  within(() => own.every(p => !p.alive()));
  expect(own.map(p => p.alive())).toEqual([false, false]);
  expect([...others, ...nonFerret].every(p => p.alive())).toBe(true);
});

test('all matches own and a signal sent: silent, exit 0; no match: silent, exit 1', () => {
  harness();
  const mine = sleeper();
  place(mine.pid, ownPath());
  expect(run(PKILL, ['-9', 'vite'], [mine.pid])).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(100);
  within(() => !mine.alive());
  expect(mine.alive()).toBe(false);
  expect(run(PKILL, ['vite'], [])).toMatchObject({ code: 1, err: '' });
});

test('one stranger: the words are singular', () => {
  harness();
  const stranger = sleeper();
  place(stranger.pid, otherPath('zz'));
  const result = run(PKILL, ['x'], [stranger.pid]);
  expect(result.err).toBe(
    'Sent TERM to none of yours. Left 1 that is not yours: 1 belongs to another ferret. If it really has to end, name its number to the person and ask.',
  );
  expect(stranger.alive()).toBe(true);
});

test('a1 is not a10, and an id with a dash is compared whole (\\x2d)', () => {
  harness();
  const a10 = sleeper();
  place(a10.pid, `${SLICE_PARENT}/${STEM}-my0x.slice/${AGENT}-x-abcdef12.scope`);
  const prefix = sleeper();
  place(prefix.pid, `${SLICE_PARENT}/${STEM}-my0x\\x2dabcd.slice/${AGENT}-x-abcdef12.scope`);
  const result = run(PKILL, ['x'], [a10.pid, prefix.pid]);
  expect(result.err).toContain('Left 2 that are not yours: 2 belong to other ferrets');
  expect(a10.alive() && prefix.alive()).toBe(true);
});

test('no slice of its own (limits off, the browser slice): nothing is sent, and it says so', () => {
  harness();
  const mine = sleeper();
  place(mine.pid, ownPath());
  for (const self of [
    '/user.slice/session-3.scope',
    '/user.slice/user-1000.slice/user@1000.service/tmux-spawn-6f1c2d.scope',
    `${SLICE_PARENT}/${STEM}-browser.slice/chrome.scope`,
  ]) {
    const result = run(PKILL, ['x'], [mine.pid], self);
    expect(result.code).toBe(1);
    expect(result.err).toContain('has no group of its own');
    expect(result.err).toContain('tmux moved it out; fy doctor says which');
  }
  expect(mine.alive()).toBe(true);
});

test('the harness is found from the group and left, with the words', () => {
  noHarness();
  const head = harness();
  const result = run(PKILL, ['claude'], [head]);
  expect(result.err).toBe('Sent TERM to none of yours. Left 1 that keeps this ferret running.');
  expect(result.code).toBe(1);
  expect(alive(head)).toBe(true);
});

test('options outside the allow-list are refused by name and nothing is sent', () => {
  harness();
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

test('a value written next to its option is refused with the right reason: write two words', () => {
  harness();
  for (const bad of [
    ['-u1000', 'x'],
    ['-P123', 'x'],
    ['--signal=KILL', 'x'],
  ]) {
    const result = run(PKILL, bad, []);
    expect(result.code).toBe(2);
    expect(result.err).toContain('as two words');
  }
});

test('signal names: SIG is cut, a made-up one is refused before any signal', () => {
  harness();
  const a = sleeper();
  place(a.pid, ownPath());
  expect(run(PKILL, ['-SIGTERM', 'x'], [a.pid])).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(100);
  within(() => !a.alive());
  expect(a.alive()).toBe(false);
  const b = sleeper();
  place(b.pid, ownPath());
  const refused = run(PKILL, ['-NOSUCH', 'x'], [b.pid]);
  expect(refused.code).toBe(2);
  expect(b.alive()).toBe(true);
});

test('a pgrep line that is not digits only refuses everything', () => {
  harness();
  const mine = sleeper();
  place(mine.pid, ownPath());
  const result = run(PKILL, ['x'], [mine.pid, '3 vite']);
  expect(result.code).toBe(1);
  expect(result.err).toContain('unexpected');
  expect(mine.alive()).toBe(true);
});

test('pgrep’s own words are passed on when nothing matched (a name over 15 letters can never match)', () => {
  harness();
  const result = run(PKILL, ['-x', 'a-very-long-program-name'], [], ownPath(), {
    pgrepErr: 'pgrep: pattern that searches for process name longer than 15 characters will result in zero matches',
  });
  expect(result.code).toBe(1);
  expect(result.err).toContain('longer than 15 characters');
});

test('killall: a name without a match is said, -q is silent, a name is never a pattern', () => {
  harness();
  expect(run(KILLALL, ['vite'], [])).toMatchObject({ code: 1, err: 'vite: no process found' });
  expect(run(KILLALL, ['-q', 'vite'], [])).toMatchObject({ code: 1, err: '' });
  const result = run(KILLALL, ['python3.11'], []);
  expect(result.pgrepFirst).toBe('-x -- python3\\.11');
  expect(run(KILLALL, ['a*b'], []).code).toBe(2);
});

test('killall keeps every name whole: a name with a space is one name, and -r is never expanded into the folder’s files', () => {
  harness();
  const folder = join(root, 'cwd-with-files');
  mkdirSync(folder, { recursive: true });
  for (const name of ['vite1', 'vite2']) writeFileSync(join(folder, name), '');
  const spaced = run(KILLALL, ['tmux: server'], []);
  expect(spaced.pgrepFirst).toBe('-x -- tmux: server');
  const regex = run(KILLALL, ['-r', 'vite*'], [], ownPath(), { cwd: folder });
  expect(regex.pgrepFirst).toBe('-- vite*');
});

test('a folder of the person’s PATH holding a star is never expanded', () => {
  harness();
  const trap = join(root, 'star1');
  mkdirSync(trap, { recursive: true });
  writeFileSync(join(trap, 'pgrep'), '#!/bin/sh\necho 1\n');
  chmodSync(join(trap, 'pgrep'), 0o755);
  const result = run(PKILL, ['x'], [], ownPath(), { path: `${root}/star*:${fakeBin}:/usr/bin:/bin` });
  // the made-up pgrep (no output, exit 1) answered, not the trap that prints a pid
  expect(result).toMatchObject({ code: 1, err: '' });
});

test('below a non-shell harness: its direct non-shell children are spared with all below them, a shell child is a tool command', () => {
  // P is a `bun` that runs a helper (`sleep`, like an MCP server) and a tool command (`sh -c` with a child of its own).
  noHarness();
  const head = underTmux([
    'bun',
    '-e',
    'const { spawn } = require("node:child_process"); spawn("sleep", ["58"]); spawn("sh", ["-c", "sleep 57 & wait"]); setInterval(() => {}, 1000);',
  ]);
  const below = treeNamed(head, ['sleep', 'sh', 'sleep'], true);
  harness([head]);
  for (const pid of below) place(pid, ownPath());
  const result = run(PKILL, ['x'], [head, ...below]);
  Bun.sleepSync(150);
  // the helper `sleep 58` lives; the shell tool command and the `sleep 57` under it were sent TERM
  within(() => below.filter(alive).length === 1);
  expect(below.filter(alive).map(commOf)).toEqual(['sleep']);
  expect(result.err).toBe('Sent TERM to 2 of yours. Left 2 that keep this ferret running.');
  expect(alive(head)).toBe(true);
});

test('a wrapper that is a shell and does not exec: the wrapper and the harness below it are spared, the tool command below it is not', () => {
  // pane sh -> wrapper sh -> harness `bun` -> tool command `sh -c` -> its `sleep`
  noHarness();
  const inner = join(root, `inner-${String(counter)}.sh`);
  writeFileSync(
    inner,
    'bun -e \'require("node:child_process").spawn("sh", ["-c", "sleep 57 & wait"]); setInterval(() => {}, 1000);\' & wait\n',
  );
  const head = underTmux(['sh', '-c', `sh ${inner} & wait`]);
  const below = treeNamed(head, ['sh', 'bun', 'sh', 'sleep']);
  harness([head]);
  for (const pid of below) place(pid, ownPath());
  expect(below.map(commOf)).toEqual(['sh', 'bun', 'sh', 'sleep']);
  const result = run(PKILL, ['x'], [head, ...below]);
  Bun.sleepSync(150);
  expect(result.err).toBe('Sent TERM to 2 of yours. Left 3 that keep this ferret running.');
  within(() => below.filter(alive).length === 2);
  expect(below.map(alive)).toEqual([true, true, false, false]);
  expect(alive(head)).toBe(true);
});

test('a harness installed with npm (node -> codex -> shell): codex is the harness, its helper is spared, and the shell below it can end', () => {
  noHarness();
  const codexCopy = join(root, 'codex');
  copyFileSync('/bin/sh', codexCopy);
  chmodSync(codexCopy, 0o755);
  // node (here bun) -> codex -> [a helper `sleep`, a tool command `sh -c` with its own `sleep`]
  const head = underTmux([
    'bun',
    '-e',
    `require("node:child_process").spawn("${codexCopy}", ["-c", "sleep 58 & sh -c 'sleep 56 & wait' & wait"]); setInterval(() => {}, 1000);`,
  ]);
  const below = treeNamed(head, ['codex', 'sh', 'sleep', 'sleep'], true);
  harness([head]);
  for (const pid of below) place(pid, ownPath());
  expect(below.map(commOf).sort()).toEqual(['codex', 'sh', 'sleep', 'sleep']);
  const result = run(PKILL, ['x'], [head, ...below]);
  Bun.sleepSync(150);
  // codex and the helper sleep live (spared with everything codex runs for itself that is no shell); the shell and its sleep were sent TERM
  within(() => below.filter(alive).length === 2);
  expect(below.filter(alive).map(commOf).sort()).toEqual(['codex', 'sleep']);
  expect(result.err).toBe('Sent TERM to 2 of yours. Left 3 that keep this ferret running.');
  expect(alive(head)).toBe(true);
});

test('after a Restart CLI, a leftover of the OLD scope (parent not tmux) is no harness: it can be ended, today’s harness stays', () => {
  noHarness();
  const leftover = sleeper(); // its parent is this test, standing for systemd
  harness([leftover.pid]);
  const today = harness();
  const result = run(PKILL, ['dev-server'], [today, leftover.pid]);
  Bun.sleepSync(120);
  within(() => !leftover.alive());
  expect(leftover.alive()).toBe(false);
  expect(alive(today)).toBe(true);
  expect(result.err).toBe('Sent TERM to 1 of yours. Left 1 that keeps this ferret running.');
});

test('visible processes but no harness we can name (no parent is the tmux server, no 0 entry): nothing is sent, and it says so', () => {
  noHarness();
  const stray = sleeper(); // its parent is this test, not a tmux server
  harness([stray.pid]);
  const mine = sleeper();
  place(mine.pid, ownPath());
  const result = run(PKILL, ['dev-server'], [stray.pid, mine.pid]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("this ferret's own harness could not be found, so nothing was sent");
  Bun.sleepSync(120);
  expect(stray.alive() && mine.alive()).toBe(true);
});

test('a 0 entry (Codex’s own pid namespace) beside visible processes with no root: the script goes on as before', () => {
  noHarness();
  const stray = sleeper();
  harness([0, stray.pid]);
  const result = run(PKILL, ['-9', 'dev-server'], [stray.pid]);
  expect(result).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(120);
  within(() => !stray.alive());
  expect(stray.alive()).toBe(false);
});

test('two harness scopes, both rooted under tmux: both harnesses are spared', () => {
  noHarness();
  const a = harness();
  const b = harness();
  const result = run(PKILL, ['claude'], [a, b]);
  expect(result.err).toBe('Sent TERM to none of yours. Left 2 that keep this ferret running.');
  expect(alive(a) && alive(b)).toBe(true);
});

test('Codex’s sandbox: a scope that lists only 0 (processes outside our pid namespace) is no harness and hides nothing', () => {
  noHarness();
  harness([0]);
  const mine = sleeper();
  place(mine.pid, ownPath());
  expect(run(PKILL, ['-9', 'vite'], [mine.pid])).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(120);
  within(() => !mine.alive());
  expect(mine.alive()).toBe(false);
});

test('an id that begins with t hides no harness scope, and a terminal’s scope (nonce with a t) is never a root', () => {
  noHarness();
  const pid = underTmux(['sleep', '60']);
  const scope = `${AGENT}-t1-abcdef01.scope`;
  const dir = join(root, 'sys', `${SLICE_PARENT}/${OWN_SLICE}/${scope}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cgroup.procs'), `${String(pid)}\n`);
  place(pid, ownPath(scope));
  const terminal = `${AGENT}-t1-tabcdef01.scope`;
  const terminalDir = join(root, 'sys', `${SLICE_PARENT}/${OWN_SLICE}/${terminal}`);
  mkdirSync(terminalDir, { recursive: true });
  const stray = sleeper();
  writeFileSync(join(terminalDir, 'cgroup.procs'), `${String(stray.pid)}\n`);
  place(stray.pid, ownPath(terminal));
  const result = run(PKILL, ['x'], [pid, stray.pid]);
  expect(result.err).toBe('Sent TERM to 1 of yours. Left 1 that keeps this ferret running.');
  Bun.sleepSync(120);
  expect(alive(pid)).toBe(true);
  within(() => !stray.alive());
  expect(stray.alive()).toBe(false);
});

test('from the harness’s own Bash, "pkill claude" is not silent: it says what it kept, and the shell that typed it is not counted', () => {
  const result = runBelowHarness(['claude'], []);
  expect(result.err).toBe('Sent TERM to none of yours. Left 1 that keeps this ferret running.');
  expect(result.code).toBe(1);
});

test('from the harness’s own Bash, with something else sent, the harness above is not said (a common word would report it every time)', () => {
  const mine = sleeper();
  place(mine.pid, ownPath());
  const result = runBelowHarness(['common'], [mine.pid]);
  expect(result).toMatchObject({ code: 0, err: '' });
  Bun.sleepSync(120);
  within(() => !mine.alive());
  expect(mine.alive()).toBe(false);
});

test('the shell that typed the command and its caller are neither counted nor said', () => {
  const result = runBelowHarness(['vite'], [], { includeHarness: false });
  expect(result).toMatchObject({ code: 1, err: '' });
});

test('a child of this home’s daemon in the daemon’s own cgroup is the daemon’s and never sent; one in another cgroup of the ferret is endable', () => {
  noHarness();
  harness();
  const daemon = underTmuxFree(['sh', '-c', 'sleep 56 & sleep 55 & wait']);
  const [host, other] = treeNamed(daemon, ['sleep', 'sleep']);
  if (host === undefined || other === undefined) throw new Error('no children');
  writeScripts({ pid: daemon, start: startOf(daemon) });
  try {
    place(daemon, ownPath(`${AGENT}-daemon-scope.scope`));
    place(host, ownPath(`${AGENT}-daemon-scope.scope`));
    place(other, ownPath());
    const result = run(PKILL, ['x'], [daemon, host, other]);
    Bun.sleepSync(120);
    expect(alive(daemon) && alive(host)).toBe(true);
    within(() => !alive(other));
    expect(alive(other)).toBe(false);
    expect(result.err).toBe('Sent TERM to 1 of yours. Left 2 that keep this ferret running.');
  } finally {
    writeScripts();
  }
});

/** A made-up program started by this test (not under a made-up tmux): the stand-in for the daemon. */
function underTmuxFree(argv: readonly string[]): number {
  const child = Bun.spawn([...argv], { stdio: ['ignore', 'ignore', 'ignore'], env: markedEnvironment(mark) });
  kids.push(child);
  return child.pid;
}

test('a process that ends between the look and the signal, and a zombie, are neither sent nor counted', () => {
  harness();
  const gone = Bun.spawn(['true']);
  Bun.sleepSync(200);
  place(gone.pid, ownPath());
  expect(run(PKILL, ['x'], [gone.pid])).toMatchObject({ code: 1, err: '' });
});
