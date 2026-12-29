/**
 * `kernel.processes`' table on THIS machine: the real `/proc` (or the real `ps`, asked as macOS asks it), with the
 * daemon's own uid. The test starts its own `sleep` as the only other process it asks about, and signals nothing else.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostProcessTable } from '../../../host/adapters/process-table.ts';

const children: ReturnType<typeof Bun.spawn>[] = [];
const folders: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const uid = process.getuid?.() ?? 0;
const linux = process.platform === 'linux';

function sleeper(marker: string) {
  const child = Bun.spawn(['sleep', '30'], {
    env: { ...process.env, [marker]: 'yes' },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  children.push(child);
  return child;
}

/**
 * A fresh child's `/proc/<pid>/{cmdline,environ}` read empty until its `exec` has replaced the image, so a read right
 * after `Bun.spawn` can race it on a loaded box (CI run 48298861982 saw `commandLine` answer `undefined`). The
 * adapter's answer is right — an unreadable process is "leave it running" — so the test asks again until the child
 * is the `sleep` it started, and fails with the last answer if it never is.
 */
async function settled<T>(ask: () => Promise<T>, ready: (answer: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  let answer = await ask();
  while (!ready(answer) && Date.now() < deadline) {
    await Bun.sleep(10);
    answer = await ask();
  }
  return answer;
}

describe.skipIf(!linux)('the process table on the real /proc', () => {
  const table = () => hostProcessTable({ platform: 'linux', uid, self: process.pid, parent: process.ppid });

  test('the command line of a process of this user is read from /proc, and its owner is proved by stat', async () => {
    const child = sleeper('FY_TABLE_TEST_A');

    const line = await settled(
      async () => await table().commandLine(child.pid),
      answer => answer?.includes('sleep') === true,
    );

    expect(line).toContain('sleep');
    expect(line).toContain('30');
  });

  test('a login session has programs nobody may read, and they are listed as this user’s; a program that hides says so', async () => {
    const child = sleeper('FY_TABLE_TEST_D');
    const found = await settled(
      async () => await table().list(),
      answer => answer?.some(one => one.pid === child.pid && one.words[0]?.includes('sleep') === true) === true,
    );
    expect(found?.find(one => one.pid === child.pid)?.openForSeconds).toBeLessThan(30);
    // systemd --user and its (sd-pam): there on a real login session, and in no bare container.
    const closed = found?.filter(one => /systemd$|^\(sd-pam\)$/u.test(one.words[0] ?? '')) ?? [];
    for (const { pid } of closed) expect(await table().folderIn(pid, 'CODEX_HOME')).toMatch(/hidden|none/u);
    expect(await table().folderIn(child.pid, 'FY_TABLE_TEST_D')).toBe('hidden');
    expect(await table().folderIn(child.pid, 'FY_TABLE_TEST_E')).toBe('none');
  });

  test('a program started with no variables at all works in no folder a variable names, and that is said at once', async () => {
    const child = Bun.spawn(['sleep', '30'], { env: {}, stdout: 'ignore', stderr: 'ignore' });
    children.push(child);
    await settled(
      async () => await table().commandLine(child.pid),
      answer => answer?.includes('sleep') === true,
    );
    expect(await table().folderIn(child.pid, 'CODEX_HOME')).toBe('none');
    expect(await table().withEnvironment(['CODEX_HOME=/nowhere'])).not.toContain(child.pid);
  });

  test('a pid that is not there has no command line', async () => {
    expect(await table().commandLine(2 ** 22 + 12345)).toBeUndefined();
  });

  test('the processes whose environment holds an entry are found, and this one’s is among them', async () => {
    const child = sleeper('FY_TABLE_TEST_B');

    const users = await settled(
      async () => await table().withEnvironment(['FY_TABLE_TEST_B=yes']),
      answer => answer?.includes(child.pid) === true,
    );

    expect(users).toContain(child.pid);
    expect(users).not.toContain(process.pid);
  });

  test('the daemon and every ancestor it can read are protected', async () => {
    const guarded = await table().protectedPids();

    expect(guarded.has(process.pid)).toBe(true);
    expect(guarded.has(process.ppid)).toBe(true);
    expect(guarded.has(1)).toBe(true);
  });

  test('an ancestor whose stat cannot be read ends the walk without a throw', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'fy-proc-'));
    folders.push(empty);

    const guarded = await hostProcessTable({
      platform: 'linux',
      uid,
      self: 4242,
      parent: 4243,
      procRoot: empty,
    }).protectedPids();

    expect([...guarded].sort()).toEqual([0, 1, 4242, 4243].sort());
  });

  test('a SIGTERM reaches a process of this user; a second one finds it gone', async () => {
    const child = sleeper('FY_TABLE_TEST_C');

    const first = await table().sigterm(child.pid);
    await child.exited;
    const second = await table().sigterm(child.pid);

    expect(first).toBe('signalled');
    expect(second).toBe('gone');
  });

  test('a failure that is not an errno is a refusal, not a throw', async () => {
    const refusing = hostProcessTable({
      platform: 'linux',
      uid,
      self: process.pid,
      parent: process.ppid,
      kill: () => {
        throw new Error('the signal was blocked');
      },
    });

    expect(await refusing.sigterm(1234)).toBe('refused');
  });
});

describe.skipIf(Bun.which('ps') === null)('the process table asked of the real ps, the way macOS asks it', () => {
  const table = () =>
    hostProcessTable({
      platform: 'darwin',
      uid,
      self: process.pid,
      parent: process.ppid,
      locatePs: async () => Bun.which('ps') ?? undefined,
    });

  test('a process of this user has its command line from ps, with its uid proved', async () => {
    const child = sleeper('FY_TABLE_TEST_D');

    const line = await settled(
      async () => await table().commandLine(child.pid),
      answer => answer?.includes('sleep') === true,
    );

    expect(line).toContain('sleep');
  });

  test('the parent of a process is read from ps, and the walk goes up from it', async () => {
    const guarded = await table().protectedPids();

    expect(guarded.has(process.pid)).toBe(true);
    expect(guarded.has(process.ppid)).toBe(true);
  });
});
