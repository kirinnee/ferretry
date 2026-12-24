/**
 * The host's process table over REAL processes: the real `/proc` (Linux), a real system `ps` run through the kernel's real
 * spawn, and real children this file starts and ends itself. Nothing else on the machine is ever signalled.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { bunSpawn } from '@ferretry/kernel/host';
import { parsePsListing, psAgentProcesses } from '../../../daemon/adapters/agent-processes.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});
const scratch = () => {
  const path = mkdtempSync(`${tmpdir()}/ga-proc-`);
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const child = (...argv: string[]) => {
  const started = Bun.spawn(argv, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  cleanup.push(() => started.kill('SIGKILL'));
  return started;
};
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const spawn = bunSpawn({ PATH }, () => undefined, {}, { PATH });
const waitFor = async (check: () => boolean | Promise<boolean>): Promise<boolean> => {
  for (let at = 0; at < 100; at += 1) {
    if (await check()) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return false;
};
const script = (folder: string, name: string, text: string, mode = 0o755) => {
  const path = `${folder}/${name}`;
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
  return path;
};

describe.skipIf(process.platform !== 'linux')('Linux reads the real /proc and runs nothing', () => {
  const table = psAgentProcesses({
    run: async () => {
      throw new Error('nothing may be run on Linux');
    },
  });

  test('lists this very process, reads it by pid, and an unknown pid is undefined', async () => {
    const mine = Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    cleanup.push(() => mine.kill('SIGKILL'));
    const found = await waitFor(async () => (await table.list())?.some(entry => entry.pid === mine.pid) === true);
    expect(found).toBe(true);
    // Between fork and exec the child still carries its PARENT's command line: wait until the line IS the program's.
    expect(await waitFor(async () => (await table.read(mine.pid))?.args === 'sleep 300')).toBe(true);
    const entry = await table.read(mine.pid);
    expect(entry).toEqual({ pid: mine.pid, uid: process.getuid?.() ?? -1, args: 'sleep 300' });
    expect((await table.list())?.every(each => Number.isInteger(each.pid) && each.args !== '')).toBe(true);
    expect(await table.read(2 ** 22 + 12345)).toBeUndefined();
  });

  test('a pid of 0, 1, a negative or a fraction is never read', async () => {
    for (const pid of [0, 1, -3, 4.5, Number.NaN]) expect(await table.read(pid)).toBeUndefined();
  });

  test('a process folder that is empty, has no uid line, or has two different uids is not listed', async () => {
    const proc = scratch();
    const put = (pid: string, cmdline: string | undefined, status: string | undefined) => {
      mkdirSync(`${proc}/${pid}`);
      if (cmdline !== undefined) writeFileSync(`${proc}/${pid}/cmdline`, cmdline);
      if (status !== undefined) writeFileSync(`${proc}/${pid}/status`, status);
    };
    put('11', 'good\0--arg\0', 'Uid:\t5\t5\t5\t5\n');
    put('12', '\0\0', 'Uid:\t5\t5\t5\t5\n');
    put('13', 'nouid\0', 'Name:\tx\n');
    put('14', 'su\0', 'Uid:\t5\t0\t0\t0\n');
    put('15', 'nostatus\0', undefined);
    put('16', undefined, undefined);
    const fake = psAgentProcesses(
      { run: async () => Promise.reject(new Error('no')) },
      { platform: 'linux', procRoot: proc },
    );
    expect(await fake.list()).toEqual([{ pid: 11, uid: 5, args: 'good --arg' }]);
    expect(await fake.read(14)).toBeUndefined();
    expect(await fake.read(15)).toBeUndefined();
  });

  test('a missing /proc answers undefined, never a throw', async () => {
    const none = psAgentProcesses(spawn, { platform: 'linux', procRoot: `${scratch()}/absent` });
    expect(await none.list()).toBeUndefined();
  });
});

describe('the SIGTERM', () => {
  test('ends a real child of ours and answers true; a pid that is gone answers false', async () => {
    const victim = child('sleep', '300');
    const table = psAgentProcesses(spawn);
    expect(table.terminate(victim.pid)).toBe(true);
    await victim.exited;
    expect(victim.signalCode).toBe('SIGTERM');
    expect(table.terminate(victim.pid)).toBe(false);
  });

  test('pid 0, 1 and anything that is not a safe positive integer is refused before any signal', () => {
    const sent: number[] = [];
    const table = psAgentProcesses(spawn, { kill: pid => void sent.push(pid) });
    expect([0, 1, -1, 2.5, 2 ** 60].map(pid => table.terminate(pid))).toEqual([false, false, false, false, false]);
    expect(sent).toEqual([]);
  });
});

describe('elsewhere (macOS) the ABSOLUTE system ps is run through the real spawn', () => {
  const real = ['/bin/ps', '/usr/bin/ps'];

  test('lists the table and reads one pid back from the real ps', async () => {
    const table = psAgentProcesses(spawn, { platform: 'darwin', systemPs: real });
    const mine = child('sleep', '301');
    // Not before the child has exec'd: until then its row is the parent's command line (the same wait as the Linux case).
    const listed = await waitFor(async () =>
      ((await table.list()) ?? []).some(entry => entry.pid === mine.pid && entry.args === 'sleep 301'),
    );
    expect(listed).toBe(true);
    expect(await table.read(mine.pid)).toMatchObject({ pid: mine.pid, args: 'sleep 301' });
    expect(await table.read(2 ** 22 + 12345)).toBeUndefined();
  });

  test('the first candidate that is a plain executable file wins; folders, plain files and gaps are passed over', async () => {
    const folder = scratch();
    mkdirSync(`${folder}/a-folder`);
    const notExecutable = script(folder, 'not-executable', '#!/bin/sh\necho 1 2 wrong\n', 0o644);
    const good = script(folder, 'ps', "#!/bin/sh\nprintf ' 77 501 ssh-agent -D -a /x/github-1.sock\\n'\n");
    const table = psAgentProcesses(spawn, {
      platform: 'darwin',
      systemPs: [`${folder}/missing`, `${folder}/a-folder`, notExecutable, good],
    });
    expect(await table.list()).toEqual([{ pid: 77, uid: 501, args: 'ssh-agent -D -a /x/github-1.sock' }]);
    expect(await table.read(77)).toEqual({ pid: 77, uid: 501, args: 'ssh-agent -D -a /x/github-1.sock' });
    expect(await table.read(78)).toBeUndefined();
  });

  test('a busy host whose command lines pass 1 MiB is still listed whole, down to its last process', async () => {
    const busy = script(
      scratch(),
      'busy',
      "#!/bin/sh\nhead -c 1200000 /dev/zero | tr '\\0' x | sed 's/^/ 76 501 /'\nprintf '\\n 77 501 ssh-agent -D -a /x/github-1.sock\\n'\n",
    );
    const listed = await psAgentProcesses(spawn, { platform: 'darwin', systemPs: [busy] }).list();
    expect(listed?.map(entry => entry.pid)).toEqual([76, 77]);
  });

  test('a ps that fails, or cannot even start, answers undefined', async () => {
    const folder = scratch();
    const failing = script(folder, 'failing', '#!/bin/sh\necho 77 501 x\nexit 3\n');
    const broken = script(folder, 'broken', '#!/nonexistent/interpreter\n');
    const failed = psAgentProcesses(spawn, { platform: 'darwin', systemPs: [failing] });
    expect(await failed.list()).toBeUndefined();
    expect(await failed.read(77)).toBeUndefined();
    const unstartable = psAgentProcesses(spawn, { platform: 'darwin', systemPs: [broken] });
    expect(await unstartable.list()).toBeUndefined();
  });

  test('no candidate at all answers undefined and nothing is run', async () => {
    const table = psAgentProcesses(spawn, { platform: 'darwin', systemPs: [`${scratch()}/nope`] });
    expect(await table.list()).toBeUndefined();
    expect(await table.read(77)).toBeUndefined();
  });
});

describe('ps parsing', () => {
  test('three columns with the whole command line; anything else is skipped', () => {
    expect(
      parsePsListing([' 12 1000 ssh-agent -D -a /my folder/x.sock ', 'header line', '', 'x 1 y'].join('\n')),
    ).toEqual([{ pid: 12, uid: 1000, args: 'ssh-agent -D -a /my folder/x.sock' }]);
  });
});
