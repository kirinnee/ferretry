/** TT: the real adapter reads exactly the file each method names, from a fixture /proc and /sys tree. */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { nodeHostFacts } from '../../../host/adapters/host-facts.ts';
import type { CgroupFile, ProcPidFile, ProcSystemFile } from '../../../contract/ports.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function tree() {
  const root = await mkdtemp(`${tmpdir()}/fy-facts-`);
  roots.push(root);
  const proc = `${root}/proc`;
  const sys = `${root}/sys`;
  await mkdir(`${proc}/42/task/42`, { recursive: true });
  await mkdir(`${proc}/42/fd`, { recursive: true });
  await mkdir(`${proc}/self`, { recursive: true });
  await mkdir(`${proc}/net`, { recursive: true });
  await mkdir(`${proc}/notapid`, { recursive: true });
  await writeFile(`${proc}/42/stat`, '42 (sh) S 1 ...');
  await writeFile(`${proc}/42/task/42/children`, '43 44 ');
  await writeFile(`${proc}/self/cgroup`, '0::/user.slice\n');
  await writeFile(`${proc}/net/tcp`, 'sl local\n');
  await symlink('/dev/pts/3', `${proc}/42/fd/0`);
  await symlink('/usr/bin/sh', `${proc}/42/exe`);
  await symlink('/work/project', `${proc}/42/cwd`);
  await mkdir(`${proc}/43`, { recursive: true });
  await symlink('/work/gone (deleted)', `${proc}/43/cwd`);
  await writeFile(`${proc}/42/environ`, 'HOME=/home/user\0MARK=\0NOTE=NAMED=1\0');
  await writeFile(`${proc}/43/environ`, '');
  await mkdir(`${sys}/fs/cgroup/user.slice`, { recursive: true });
  await writeFile(`${sys}/fs/cgroup/user.slice/cpu.weight`, '100\n');
  await mkdir(`${sys}/block/sda/sda1`, { recursive: true });
  await mkdir(`${sys}/block/sda/queue`, { recursive: true });
  await writeFile(`${sys}/block/sda/queue/scheduler`, 'none [mq-deadline]\n');
  await mkdir(`${sys}/dev/block`, { recursive: true });
  await symlink(`${sys}/block/sda/sda1`, `${sys}/dev/block/8:1`);
  return nodeHostFacts({ proc, sys });
}

describe.skipIf(process.platform !== 'linux')('TT procWorkingDirectory on the real /proc', () => {
  test('a child process we spawned answers its folder; once it is gone the answer is undefined', async () => {
    const work = await mkdtemp(`${tmpdir()}/fy-cwd-`);
    roots.push(work);
    const child = spawn('sleep', ['30'], { cwd: work, stdio: 'ignore' });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    try {
      expect(child.pid).toBeDefined();
      const facts = nodeHostFacts();
      // Until the child has changed folder (between fork and exec) its folder is its PARENT's: ask again until it is its own.
      const own = await realpath(work);
      for (let at = 0; at < 200 && (await facts.procWorkingDirectory(child.pid as number)) !== own; at += 1)
        await new Promise(resolve => setTimeout(resolve, 20));
      expect(await facts.procWorkingDirectory(child.pid as number)).toBe(own);
      expect(await facts.procWorkingDirectory(process.pid)).toBe(await realpath(process.cwd()));
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    expect(await nodeHostFacts().procWorkingDirectory(child.pid as number)).toBeUndefined();
  });

  test('a child whose folder was removed answers undefined, not the "(deleted)" text', async () => {
    const work = await mkdtemp(`${tmpdir()}/fy-cwd-gone-`);
    const child = spawn('sleep', ['30'], { cwd: work, stdio: 'ignore' });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    try {
      // Remove the folder only once the child stands in it (before that its folder is its PARENT's, and nothing is removed from under it).
      const here = await realpath(work);
      for (let at = 0; at < 200 && (await nodeHostFacts().procWorkingDirectory(child.pid as number)) !== here; at += 1)
        await new Promise(resolve => setTimeout(resolve, 20));
      await rm(work, { recursive: true, force: true });
      expect(await nodeHostFacts().procWorkingDirectory(child.pid as number)).toBeUndefined();
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
  });
});

describe('TT nodeHostFacts on a fixture tree', () => {
  test('TT runtime file allowlists refuse traversal and undeclared interface files', async () => {
    const facts = await tree();
    for (const file of ['../net/tcp', 'fd/0', 'exe', '/stat', '', 'stat\0', 1, null])
      await expect(facts.procFile(42, file as ProcPidFile)).rejects.toBeInstanceOf(RangeError);
    for (const file of ['42/stat', '../proc/42/stat', 'sys/kernel/hostname', '', {}, null])
      await expect(facts.procSystemFile(file as ProcSystemFile)).rejects.toBeInstanceOf(RangeError);
    for (const file of ['../user.slice/cpu.weight', 'cgroup.subtree_control', '', {}, null])
      await expect(facts.cgroupFile('user.slice', file as CgroupFile)).rejects.toBeInstanceOf(RangeError);
  });

  test('TT runtime pid and cgroup path validation rejects non-numbers and unsafe segments', async () => {
    const facts = await tree();
    for (const pid of [0, -1, 1.5, NaN, Infinity, '42', '../42', null, {}, Number.MAX_SAFE_INTEGER + 1]) {
      const value = pid as number;
      for (const read of [
        () => facts.procFile(value, 'stat'),
        () => facts.procTasks(value),
        () => facts.procTaskChildren(42, value),
        () => facts.procFds(value),
        () => facts.procFdLink(value, '0'),
        () => facts.procFdReach(value, '0'),
        () => facts.procExecutable(value),
        () => facts.procWorkingDirectory(value),
        () => facts.procHasVariable(value, 'HOME'),
      ])
        await expect(read()).rejects.toBeInstanceOf(RangeError);
    }
    for (const path of ['..', 'user.slice/../user.slice', '.', 'x\0y', {}, null]) {
      await expect(facts.cgroupFile(path as string, 'cpu.weight')).rejects.toBeInstanceOf(RangeError);
      await expect(facts.cgroupChildren(path as string)).rejects.toBeInstanceOf(RangeError);
    }
  });

  test('process reads', async () => {
    const facts = await tree();
    // `readdir` order is the filesystem's, not a contract: `pids()` is "the numeric entries of /proc", so compare as a set.
    expect([...(await facts.pids())].sort((a, b) => a - b)).toEqual([42, 43]);
    expect(await facts.procFile(42, 'stat')).toStartWith('42 (sh)');
    expect(await facts.procFile('self', 'cgroup')).toBe('0::/user.slice\n');
    expect(await facts.procTasks(42)).toEqual(['42']);
    expect(await facts.procTaskChildren(42, 42)).toBe('43 44 ');
    expect(await facts.procFds(42)).toEqual(['0']);
    expect(await facts.procFdLink(42, '0')).toBe('/dev/pts/3');
    expect(await facts.procExecutable(42)).toBe('/usr/bin/sh');
    expect(await facts.procWorkingDirectory(42)).toBe('/work/project');
    expect(await facts.procSystemFile('net/tcp')).toBe('sl local\n');
  });

  test('the working folder: a removed folder and a process that is not there both answer undefined', async () => {
    const facts = await tree();
    expect(await facts.procWorkingDirectory(43)).toBeUndefined();
    expect(await facts.procWorkingDirectory(44)).toBeUndefined();
  });

  test('a variable a process was started with: yes or no by its whole name, and no answer where none can be read', async () => {
    const facts = await tree();
    for (const [name, there] of [
      ['HOME', true],
      ['MARK', true],
      ['NOTE', true],
      ['NAMED', false],
      ['HOM', false],
      ['home', false],
    ] as const)
      expect([name, await facts.procHasVariable(42, name)]).toEqual([name, there]);
    // Nothing written there, no such process, and a host without /proc.
    expect(await facts.procHasVariable(43, 'HOME')).toBeUndefined();
    expect(await facts.procHasVariable(44, 'HOME')).toBeUndefined();
    expect(await nodeHostFacts({ platform: 'darwin' }).procHasVariable(process.pid, 'HOME')).toBeUndefined();
    for (const name of ['', 'A=B', 'A\0B', '1A', null])
      await expect(facts.procHasVariable(42, name as string)).rejects.toBeInstanceOf(RangeError);
  });

  test('a variable: a failure that is not "no answer" is rethrown, not swallowed', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-facts-`);
    roots.push(root);
    await mkdir(`${root}/proc/45/environ`, { recursive: true });
    const facts = nodeHostFacts({ proc: `${root}/proc`, sys: `${root}/sys` });
    await expect(facts.procHasVariable(45, 'HOME')).rejects.toMatchObject({ code: 'EISDIR' });
  });

  test('the working folder: a failure that is not "no answer" is rethrown, not swallowed', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-facts-`);
    roots.push(root);
    const proc = `${root}/proc`;
    // A `cwd` that is a plain directory, not a link: readlink answers EINVAL, which is no process-gone answer.
    await mkdir(`${proc}/45/cwd`, { recursive: true });
    const facts = nodeHostFacts({ proc, sys: `${root}/sys` });
    await expect(facts.procWorkingDirectory(45)).rejects.toMatchObject({ code: 'EINVAL' });
  });

  test('cgroup and block-device reads; a partition reads its parent disk’s scheduler', async () => {
    const facts = await tree();
    expect(await facts.cgroupFile('user.slice', 'cpu.weight')).toBe('100\n');
    expect(await facts.cgroupChildren('')).toEqual(['user.slice']);
    expect(await facts.blockScheduler(8, 1)).toEqual({ device: 'sda', scheduler: 'none [mq-deadline]\n' });
  });

  test('the client beside the daemon is answered only where a runnable file stands there (links followed), never otherwise', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-facts-client-`);
    roots.push(root);
    await mkdir(`${root}/v1`);
    await writeFile(`${root}/v1/fy`, '#!/bin/sh\n');
    await chmod(`${root}/v1/fy`, 0o755);
    await symlink('v1', `${root}/current`);
    await writeFile(`${root}/plain`, 'x');
    await chmod(`${root}/plain`, 0o644);
    await mkdir(`${root}/folder`);
    const asked = (clientProgram: string | undefined) =>
      nodeHostFacts({
        launchGuard: () => ({ active: false, ...(clientProgram === undefined ? {} : { clientProgram }) }),
      }).launchedClient();
    expect(await asked(`${root}/v1/fy`)).toBe(`${root}/v1/fy`);
    // The install's link stands in the answer, not the folder behind it.
    expect(await asked(`${root}/current/fy`)).toBe(`${root}/current/fy`);
    if (process.getuid?.() !== 0) expect(await asked(`${root}/plain`)).toBeUndefined();
    expect(await asked(`${root}/folder`)).toBeUndefined();
    expect(await asked(`${root}/missing`)).toBeUndefined();
    expect(await asked(undefined)).toBeUndefined();
    // A host that was never told how the kernel decided answers nothing.
    expect(await nodeHostFacts().launchedClient()).toBeUndefined();
  });
});
