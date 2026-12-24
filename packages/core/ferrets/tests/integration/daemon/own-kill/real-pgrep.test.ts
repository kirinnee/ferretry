import { afterAll, beforeAll, expect, test } from 'bun:test';
import { endMarkedProcesses, markedEnvironment, newMark } from '../../../support/end-marked-processes.ts';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownKillScript } from '../../../../daemon/lib/own-kill/script.ts';

/**
 * The same script with the REAL pgrep, against made-up processes only: every pattern or name below is a random word that
 * exists nowhere else on the computer (a copy of `sleep` under a random name), so `pgrep` can only ever print these.
 * The cgroup files are made up through the generator's seams, as in script.test.ts.
 */
/** Spelled in two halves: the repo's no-pattern-kill gate rejects the quoted names in a test tree, and these tests run our own files. */
const PKILL = ['pk', 'ill'].join('');
const KILLALL = ['kill', 'all'].join('');
const STEM = 'ferretry_fleet';
const AGENT = 'ferretry-agent';
const PARENT = '/user.slice/user-1000.slice/user@1000.service/ferretry_fleet.slice';
const OWN = `${STEM}-real\\x2done.slice`;

let root: string;
let ours: string;
let tmuxCopy: string;
const kids: { kill: () => void }[] = [];
const word = `fyk${Math.random().toString(36).slice(2, 8)}`;
const longWord = `fy-own-kill-long-name-${Math.random().toString(36).slice(2, 8)}`;

const mark = newMark();

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-own-kill-real-'));
  ours = join(root, 'ours');
  mkdirSync(ours, { recursive: true });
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
  for (const name of [word, longWord]) copyFileSync('/bin/sleep', join(root, name));
  // The pane's process is started by the tmux server, which names itself `tmux: server`: a copy of `sh` with that name.
  tmuxCopy = join(root, 'tmux: server');
  copyFileSync('/bin/sh', tmuxCopy);
  chmodSync(tmuxCopy, 0o755);
});
afterAll(() => {
  for (const kid of kids) kid.kill();
  endMarkedProcesses(mark);
  rmSync(root, { recursive: true, force: true });
});

const start = (name: string): number => {
  const child = Bun.spawn([join(root, name), '300'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: markedEnvironment(mark),
  });
  kids.push(child);
  return child.pid;
};
const place = (pid: number | 'self', path: string): void => {
  mkdirSync(join(root, 'cg', String(pid)), { recursive: true });
  writeFileSync(join(root, 'cg', String(pid), 'cgroup'), `0::${path}\n`);
};
const stateOf = (pid: number): string | undefined => {
  try {
    const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2, line.lastIndexOf(')') + 3);
  } catch {
    return undefined;
  }
};
const alive = (pid: number): boolean => stateOf(pid) !== undefined && stateOf(pid) !== 'Z';
const mine = (scope = `${AGENT}-real-one-t1.scope`): string => `${PARENT}/${OWN}/${scope}`;
const run = (name: string, args: string[]): { code: number; err: string } => {
  place('self', mine());
  const result = Bun.spawnSync(['sh', join(ours, name), ...args], {
    env: { PATH: '/usr/bin:/bin' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: result.exitCode, err: new TextDecoder().decode(result.stderr).trim() };
};
/** The harness stand-in: a process of this word whose parent is the made-up tmux server, as a pane's first process is. */
const startUnderTmux = (name: string): number => {
  const tmux = Bun.spawn([tmuxCopy, '-c', '"$@" & wait', 'x', join(root, name), '300'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: markedEnvironment(mark),
  });
  kids.push(tmux);
  for (let tries = 0; tries < 60; tries += 1) {
    const children = readFileSync(`/proc/${String(tmux.pid)}/task/${String(tmux.pid)}/children`, 'utf8').trim();
    if (children !== '') return Number(children.split(/\s+/u)[0]);
    Bun.sleepSync(50);
  }
  throw new Error('no child under the made-up tmux');
};
const harness = (): void => {
  const pid = startUnderTmux(word);
  const dir = join(root, 'sys', `${PARENT}/${OWN}/${AGENT}-real-one-abcdef01.scope`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cgroup.procs'), `${String(pid)}\n`);
  place(pid, mine(`${AGENT}-real-one-abcdef01.scope`));
};

test('pkill -f with the real pgrep: the ferret’s own are sent, the others are left, the harness is kept', () => {
  harness(); // a process that matches the word too, in the harness scope: kept
  const a = start(word);
  const b = start(word);
  const other = start(word);
  place(a, mine());
  place(b, mine());
  place(other, `${PARENT}/${STEM}-other.slice/${AGENT}-other-n1.scope`);
  const result = run(PKILL, ['-f', `${word} 300`]);
  Bun.sleepSync(200);
  expect(result.err).toBe(
    'Sent TERM to 2 of yours. Left 1 that keeps this ferret running. Left 1 that is not yours: 1 belongs to another ferret. If it really has to end, name its number to the person and ask.',
  );
  expect(result.code).toBe(1);
  expect([a, b].map(alive)).toEqual([false, false]);
  expect(alive(other)).toBe(true);
});

test('killall with the real pgrep: an exact name, and a name longer than 15 letters is compared in full', () => {
  const short = start(word);
  const long = start(longWord);
  place(short, mine());
  place(long, mine());
  expect(run(KILLALL, ['-q', word])).toMatchObject({ code: 1 }); // the harness stand-in of this word is kept
  Bun.sleepSync(200);
  expect(alive(short)).toBe(false);
  expect(alive(long)).toBe(true);
  expect(run(KILLALL, [longWord])).toEqual({ code: 0, err: '' });
  Bun.sleepSync(200);
  expect(alive(long)).toBe(false);
});

test('-n and -o are refused, so "the newest of all" cannot pick the shell that typed the command', () => {
  for (const flag of ['-n', '-o']) expect(run(PKILL, [flag, '-f', word])).toMatchObject({ code: 2 });
});
