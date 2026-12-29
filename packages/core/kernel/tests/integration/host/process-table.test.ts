/**
 * The real machine's process table for `kernel.processes` (`host/adapters/process-table.ts`): today's Codex stopper's
 * `/proc` and `ps` reads, copied, with the daemon's own uid a rule. Linux over a fake `/proc` folder; macOS over a spy
 * that stands in for `ps` and records how it was run.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { renameSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { elapsedSeconds, hostProcessTable, type PsRun } from '../../../host/adapters/process-table.ts';

const UID = 501;
const HOME = '/home/owner/.ferretry/fleet/homes/codex-a';
const SECRET = 'sk-live-planted-secret-value';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

interface FakeProc {
  readonly pid: number;
  readonly uid?: number;
  readonly argv?: readonly string[];
  readonly environment?: readonly string[];
  readonly parent?: number;
  /** When it began, in hundredths of a second since the boot. */
  readonly began?: number;
  readonly state?: string;
  /** Where its variables begin and end. */
  readonly variablesAt?: readonly [number, number];
}

async function fakeProc(entries: readonly FakeProc[]) {
  const proc = await realpath(await mkdtemp(`${tmpdir()}/fy-proc-`));
  parents.push(proc);
  const owners = new Map<string, number>();
  for (const entry of entries) {
    const at = `${proc}/${entry.pid}`;
    await mkdir(at);
    owners.set(at, entry.uid ?? UID);
    if (entry.argv !== undefined) await writeFile(`${at}/cmdline`, `${entry.argv.join('\0')}\0`);
    if (entry.environment !== undefined) await writeFile(`${at}/environ`, `${entry.environment.join('\0')}\0`);
    const more = `1 1 0 ${'0 '.repeat(14)}${entry.began ?? 0} 0${' 0'.repeat(26)} ${(entry.variablesAt ?? [0, 0]).join(' ')} 0`;
    await writeFile(
      `${at}/stat`,
      `${entry.pid} (some (odd) name) ${entry.state ?? 'S'} ${entry.parent ?? 1} ${more}\n`,
    );
    await writeFile(`${at}/status`, `Name:\tone\nUid:\t${entry.uid ?? UID}\t0\t0\t0\n`);
  }
  await writeFile(`${proc}/uptime`, '7300.5 100.0\n');
  await mkdir(`${proc}/self`);
  await writeFile(`${proc}/meminfo`, 'MemTotal: 1 kB\n');
  return { proc, ownerOf: async (path: string) => owners.get(path) };
}

/** A process shows new variables whole or not at all: never one half of the old text and one of the new. */
const becomesWith = async (proc: string, pid: number, text: string) => {
  await writeFile(`${proc}/next-${pid}`, text);
  await rename(`${proc}/next-${pid}`, `${proc}/${pid}/environ`);
};

const linuxTable = async (entries: readonly FakeProc[], kill?: (pid: number, signal: 'SIGTERM') => void) => {
  const { proc, ownerOf } = await fakeProc(entries);
  return hostProcessTable({ platform: 'linux', uid: UID, self: 1000, parent: 999, procRoot: proc, ownerOf, kill });
};

describe('process table: Linux /proc', () => {
  test('a command line is the arguments joined by spaces, for this user’s process only', async () => {
    const table = await linuxTable([
      { pid: 4242, argv: [`${HOME}/packages/app-server-daemon/bin/codex`, 'app-server'] },
      { pid: 4400, uid: 0, argv: [`${HOME}/packages/app-server-daemon/bin/codex`] },
      { pid: 4500, argv: [] },
    ]);
    expect(await table.commandLine(4242)).toBe(`${HOME}/packages/app-server-daemon/bin/codex app-server`);
    expect(await table.commandLine(4400)).toBeUndefined();
    expect(await table.commandLine(4500)).toBeUndefined();
    expect(await table.commandLine(9999)).toBeUndefined();
  });

  test('another uid is never listed, even when its environment matches exactly', async () => {
    const table = await linuxTable([
      { pid: 4242, environment: [`CODEX_HOME=${HOME}`, `OPENAI_API_KEY=${SECRET}`] },
      { pid: 4400, uid: 0, environment: [`CODEX_HOME=${HOME}`] },
      { pid: 4500, environment: [`CODEX_HOME=${HOME}-other`] },
      { pid: 4600, environment: [`NOT_CODEX_HOME=${HOME}`, `CODEX_HOME_X=${HOME}`] },
      { pid: 4700 },
    ]);
    const found = await table.withEnvironment([`CODEX_HOME=${HOME}`]);
    expect(found).toEqual([4242]);
    // environ text never appears in the answer
    expect(JSON.stringify(found)).not.toContain(SECRET);
  });

  test('a table that cannot be listed is undefined', async () => {
    const table = hostProcessTable({
      platform: 'linux',
      uid: UID,
      self: 1,
      parent: 1,
      procRoot: '/nonexistent/fy-proc',
    });
    expect(await table.withEnvironment(['CODEX_HOME=/x'])).toBeUndefined();
  });

  test('the protected pids are 0, 1, the daemon and its whole line of parents', async () => {
    const table = await linuxTable([
      { pid: 999, parent: 700 },
      { pid: 700, parent: 300 },
      { pid: 300, parent: 1 },
    ]);
    expect([...(await table.protectedPids())].sort((a, b) => a - b)).toEqual([0, 1, 300, 700, 999, 1000]);
  });
});

describe('process table: the list', () => {
  test('every process of this user by its command line, with how long it is open', async () => {
    const table = await linuxTable([
      { pid: 4242, argv: ['claude', '--model', 'one two'], began: 10_050 },
      { pid: 4400, uid: 0, argv: ['claude'] },
      { pid: 4500, argv: [], state: 'Z' },
    ]);
    expect(await table.list()).toEqual([{ pid: 4242, words: ['claude', '--model', 'one two'], openForSeconds: 7200 }]);
  });

  test('a process whose folder belongs to root is still this user’s: that is how one looks whose variables nobody may read', async () => {
    const { proc } = await fakeProc([{ pid: 4242, argv: ['claude'] }]);
    const at = { platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf: async () => 0 } as const;
    expect((await hostProcessTable(at).list())?.map(({ pid }) => pid)).toEqual([4242]);
    expect(await hostProcessTable(at).folderIn(4242, 'CODEX_HOME')).toBe('none');
  });

  test('one that is just becoming another program is looked at again; without a clock nothing is said of its age', async () => {
    const { proc, ownerOf } = await fakeProc([{ pid: 4242 }]);
    await rm(`${proc}/uptime`);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    const asked = table.list();
    await Bun.sleep(8);
    await writeFile(`${proc}/4242/cmdline`, 'codex\0');
    expect(await asked).toEqual([{ pid: 4242, words: ['codex'] }]);
    await writeFile(`${proc}/4242/cmdline`, '');
    expect(await table.list()).toEqual([]);
    const gone = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: `${proc}/none` });
    expect(await gone.list()).toBeUndefined();
  });

  test('variables that read as empty for an instant are looked at again, and are nobody’s when the process ended', async () => {
    const { proc, ownerOf } = await fakeProc([
      { pid: 1, argv: ['claude'], environment: [] },
      { pid: 2, argv: ['claude'], environment: [], state: 'Z' },
      { pid: 3, argv: ['claude'], environment: [] },
      { pid: 4, argv: ['claude'], environment: [] },
      { pid: 5, argv: ['claude'], environment: [], variablesAt: [7001, 7001] },
      { pid: 6, argv: ['claude'], environment: [], variablesAt: [7001, 7900] },
    ]);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    const [becomes, ends] = [table.folderIn(1, 'CODEX_HOME'), table.folderIn(3, 'CODEX_HOME')];
    await Bun.sleep(8);
    await becomesWith(proc, 1, `CODEX_HOME=${HOME}\0`);
    await rm(`${proc}/3`, { recursive: true });
    expect(await becomes).toEqual({ real: HOME });
    expect(await ends).toBe('none');
    // Ended, and nobody asked for its end yet.
    expect(await table.folderIn(2, 'CODEX_HOME')).toBe('none');
    await chmod(`${proc}/2/environ`, 0o000);
    expect(await table.folderIn(2, 'CODEX_HOME')).toBe('none');
    // It runs and shows nothing, however often one looks: nobody can tell.
    expect(await table.folderIn(4, 'CODEX_HOME')).toBe('hidden');
    // Started with none, so it works in no folder a variable names; one that wrote over its own does not say so.
    expect(await table.folderIn(5, 'CODEX_HOME')).toBe('none');
    expect(await table.folderIn(6, 'CODEX_HOME')).toBe('hidden');
    // Closed to us for good, and closed only while it became another program.
    await chmod(`${proc}/4/environ`, 0o000);
    expect(await table.folderIn(4, 'CODEX_HOME')).toBe('hidden');
    await writeFile(`${proc}/6/environ`, `CODEX_HOME=${HOME}\0`);
    await chmod(`${proc}/6/environ`, 0o000);
    const opens = table.folderIn(6, 'CODEX_HOME');
    await Bun.sleep(8);
    await chmod(`${proc}/6/environ`, 0o600);
    expect(await opens).toEqual({ real: HOME });
    expect((await table.withEnvironment([`CODEX_HOME=${HOME}`]))?.toSorted()).toEqual([1, 6]);
  });

  test('one look that says "started with none" is not believed: the next one shows the folder', async () => {
    const { proc, ownerOf } = await fakeProc([
      { pid: 1, argv: ['claude'], environment: [], variablesAt: [7001, 7001] },
    ]);
    await writeFile(`${proc}/next`, `CODEX_HOME=${HOME}\0`);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    const asked = table.folderIn(1, 'CODEX_HOME');
    await Bun.sleep(1);
    renameSync(`${proc}/next`, `${proc}/1/environ`);
    expect(await asked).toEqual({ real: HOME });
  });

  test('many programs that show nothing for good are looked at side by side', async () => {
    const pids = [1, 2, 3];
    const { proc, ownerOf } = await fakeProc(pids.map(pid => ({ pid, argv: ['postgres'], environment: [] })));
    // Nobody is let on before all of them have been asked for: one after another would never end.
    const asked = new Set<string>();
    const all = Promise.withResolvers<void>();
    const table = hostProcessTable({
      platform: 'linux',
      uid: UID,
      self: 1000,
      parent: 999,
      procRoot: proc,
      ownerOf: async path => {
        if (asked.add(path).size === pids.length) all.resolve();
        await all.promise;
        return await ownerOf(path);
      },
    });
    expect(await table.withEnvironment([`CODEX_HOME=${HOME}`])).toEqual([]);
  });

  test('a number that went to another program between two looks does not lend it to the first', async () => {
    const { proc, ownerOf } = await fakeProc([
      { pid: 1, argv: ['claude'], environment: [], began: 100 },
      { pid: 2, argv: ['other'], environment: [`CODEX_HOME=${HOME}`], began: 900 },
    ]);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    const asked = table.folderIn(1, 'CODEX_HOME');
    await Bun.sleep(8);
    await rename(`${proc}/2/stat`, `${proc}/1/stat`);
    await rename(`${proc}/2/environ`, `${proc}/1/environ`);
    expect(await asked).toBe('none');
  });

  test('who has a variable: one that is just becoming another program is looked at again, one without any has it not', async () => {
    const { proc, ownerOf } = await fakeProc([
      { pid: 1, environment: [] },
      { pid: 2, environment: [] },
    ]);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    const asked = table.withEnvironment([`CODEX_HOME=${HOME}`]);
    await Bun.sleep(8);
    await becomesWith(proc, 1, `CODEX_HOME=${HOME}\0`);
    await becomesWith(proc, 2, '');
    expect(await asked).toEqual([1]);
  });

  test('the folder a variable leads to is its real path; a relative one and an empty table are nobody’s to say', async () => {
    const { proc, ownerOf } = await fakeProc([
      { pid: 1, environment: [`CODEX_HOME=${HOME}/`, `OPENAI_API_KEY=${SECRET}`] },
      { pid: 2, environment: ['CODEX_HOME=here/x'] },
      { pid: 3, environment: ['OTHER=1'] },
      { pid: 4, environment: [] },
    ]);
    await mkdir(`${proc}/real`);
    await symlink(`${proc}/real`, `${proc}/link`);
    await writeFile(`${proc}/3/environ`, `CODEX_HOME=${proc}/link/\0`);
    const table = hostProcessTable({ platform: 'linux', uid: UID, self: 1, parent: 1, procRoot: proc, ownerOf });
    expect(await table.folderIn(1, 'CODEX_HOME')).toEqual({ real: HOME });
    expect(await table.folderIn(2, 'CODEX_HOME')).toBe('hidden');
    expect(await table.folderIn(3, 'CODEX_HOME')).toEqual({ real: `${proc}/real` });
    expect(await table.folderIn(4, 'CODEX_HOME')).toBe('hidden');
    expect(await table.folderIn(1, 'CLAUDE_CONFIG_DIR')).toBe('none');
    expect(await table.folderIn(9, 'CODEX_HOME')).toBe('none');
  });

  test.each([
    ['05', undefined],
    ['01:05', 65],
    ['02:01:05', 7265],
    ['3-02:01:05', 266_465],
    ['soon', undefined],
  ])('ps says %s', (text, seconds) => {
    expect(elapsedSeconds(text)).toBe(seconds as number);
  });
});

describe('process table: the signal', () => {
  test('only SIGTERM is ever sent (spy); a gone process is gone and a forbidden one refused', async () => {
    const sent: { pid: number; signal: string }[] = [];
    const table = await linuxTable([], (pid, signal) => {
      sent.push({ pid, signal });
      if (pid === 2) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      if (pid === 3) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
    });
    expect(await table.sigterm(4242)).toBe('signalled');
    expect(await table.sigterm(2)).toBe('gone');
    expect(await table.sigterm(3)).toBe('refused');
    expect(sent).toEqual([
      { pid: 4242, signal: 'SIGTERM' },
      { pid: 2, signal: 'SIGTERM' },
      { pid: 3, signal: 'SIGTERM' },
    ]);
  });
});

describe('process table: macOS ps', () => {
  const macTable = (answer: (args: readonly string[]) => PsRun, ps: string | null = '/bin/ps') => {
    const runs: { argv: readonly string[]; environment: Readonly<Record<string, string>> }[] = [];
    const table = hostProcessTable({
      platform: 'darwin',
      uid: UID,
      self: 1000,
      parent: 999,
      locatePs: async () => ps ?? undefined,
      run: async (argv, environment) => {
        runs.push({ argv, environment });
        return answer(argv.slice(1));
      },
    });
    return { table, runs };
  };

  test('a value holding whitespace cannot be matched from ps -E output: the answer is "cannot tell", never "nobody"', async () => {
    const { table, runs } = macTable(() => ({ code: 0, stdout: `4242 ${UID} codex CODEX_HOME=/Users/a/My Home/x\n` }));
    expect(await table.withEnvironment(['CODEX_HOME=/Users/a/My Home/x'])).toBeUndefined();
    expect(runs).toEqual([]);
  });

  test('the list and one folder, as ps says them; what macOS keeps to itself is hidden, never absent', async () => {
    const lines: Record<string, string> = {
      '4242': `codex --search CODEX_HOME=/Users/a/My Home/x OPENAI_API_KEY=${SECRET}`,
      '4243': 'codex',
      '4244': 'codex HOME=/Users/a',
    };
    const { table } = macTable(args => {
      const pid = args.at(-1) as string;
      if (args.includes('pid=,uid=,etime=,command='))
        return {
          code: 0,
          stdout: ` 4242 ${UID} 01:05 codex --search\n 1 0 9-00:00:00 /sbin/launchd\n77 ${UID} ? sh\n`,
        };
      const line = lines[pid];
      if (line === undefined) return { code: 1, stdout: '' };
      return { code: 0, stdout: `${args.includes('-wwE') ? line : (line.split(/ (?:CODEX_)?HOME=/u)[0] as string)}\n` };
    });
    expect(await table.list()).toEqual([
      { pid: 4242, words: ['codex', '--search'], openForSeconds: 65 },
      { pid: 77, words: ['sh'] },
    ]);
    expect(await table.folderIn(4242, 'CODEX_HOME')).toEqual({ real: '/Users/a/My Home/x' });
    expect(await table.folderIn(4243, 'CODEX_HOME')).toBe('hidden');
    expect(await table.folderIn(4244, 'CODEX_HOME')).toBe('none');
    expect(await table.folderIn(4245, 'CODEX_HOME')).toBe('hidden');
    const { table: without } = macTable(() => ({ code: 0, stdout: '' }), null);
    expect(await without.list()).toBeUndefined();
  });

  test('ps is called with an empty env and an absolute path, and a relative ps is never run', async () => {
    const { table, runs } = macTable(() => ({ code: 0, stdout: `${UID} /usr/bin/true\n` }));
    expect(await table.commandLine(4242)).toBe('/usr/bin/true');
    expect(await table.withEnvironment(['CODEX_HOME=/x'])).toEqual([]);
    expect(runs.length).toBe(2);
    for (const run of runs) {
      expect(run.argv[0]).toBe('/bin/ps');
      expect(run.environment).toEqual({});
    }
    const relative = macTable(() => ({ code: 0, stdout: '' }), 'ps');
    expect(await relative.table.commandLine(4242)).toBeUndefined();
    expect(await relative.table.withEnvironment(['CODEX_HOME=/x'])).toBeUndefined();
    expect(relative.runs).toEqual([]);
    const missing = macTable(() => ({ code: 0, stdout: '' }), null);
    expect(await missing.table.withEnvironment(['CODEX_HOME=/x'])).toBeUndefined();
  });

  test('another uid is never listed or read, and a failed ps is unknown', async () => {
    const { table } = macTable(args =>
      args[0] === '-wwEx'
        ? {
            code: 0,
            stdout: [
              ` 4242 ${UID} ${HOME}/packages/app-server-daemon/bin/codex CODEX_HOME=${HOME} OPENAI_API_KEY=${SECRET}`,
              ` 4400 0 /bin/codex CODEX_HOME=${HOME}`,
              ` 4500 ${UID} /bin/codex CODEX_HOME=${HOME}-other`,
              'garbage',
            ].join('\n'),
          }
        : { code: 0, stdout: `0 ${HOME}/packages/app-server-daemon/bin/codex\n` },
    );
    expect(await table.withEnvironment([`CODEX_HOME=${HOME}`])).toEqual([4242]);
    expect(await table.commandLine(4400)).toBeUndefined();
    const failing = macTable(() => ({ code: 1, stdout: '' }));
    expect(await failing.table.withEnvironment([`CODEX_HOME=${HOME}`])).toBeUndefined();
    expect(await failing.table.commandLine(4242)).toBeUndefined();
  });

  test('the daemon’s line of parents is walked through ps', async () => {
    const parents: Record<string, string> = { '999': '700', '700': '1' };
    const { table } = macTable(args => ({ code: 0, stdout: `${parents[args[3] as string] ?? ''}\n` }));
    expect([...(await table.protectedPids())].sort((a, b) => a - b)).toEqual([0, 1, 700, 999, 1000]);
  });
});
