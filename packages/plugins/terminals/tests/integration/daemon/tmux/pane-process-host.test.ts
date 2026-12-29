/**
 * The machine reads behind `TmuxRunner.identify` and a stop: who owns a process, which processes sit in a ferret's scope, and what a
 * host without a procfs offers. The procfs and cgroup trees are REAL files in a temp folder (the host reads them through its own
 * `open`/`readFile`); only the user manager's answer to `systemctl --user show` is fixed, at the outside edge.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { ownedScopePath, paneProcessHost, scopeMembersOf } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { ferretSliceName } from '../../../../daemon/lib/cgroups/scope.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const unit = 'ferretry-agent-own-1.scope';
const slice = ferretSliceName('own');
const path = `/fleet/${slice}/${unit}`;
const metadata = `Id=${unit}\nSlice=${slice}\nControlGroup=${path}\n`;
const stat = (pid: number, start: number, state = 'S') =>
  `${pid} (a b) ${state} 1 ${Array(17).fill('0').join(' ')} ${start}\n`;

async function folder(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** A procfs with one process per row: `stat` and `cgroup` files, the way the kernel lays them out. */
async function procfs(rows: Readonly<Record<number, { start: number; scope: string; state?: string }>>) {
  const root = await folder('fy-int-proc-');
  for (const [pid, row] of Object.entries(rows)) {
    await mkdir(join(root, pid), { recursive: true });
    await writeFile(join(root, pid, 'stat'), stat(Number(pid), row.start, row.state));
    await writeFile(join(root, pid, 'cgroup'), `0::${row.scope}\n`);
  }
  return root;
}

const manager = (reply: { exitCode: number; stdout?: string; stderr?: string }) =>
  ({
    run: async () => ({ signal: null, stdout: '', stderr: '', ...reply }),
  }) as unknown as SpawnPort;

describe.skipIf(process.platform !== 'linux')('a ferret scope on a host with a procfs', () => {
  test('a scope metadata record that is not the ferret’s own exact cgroup path owns nothing', () => {
    expect(ownedScopePath(unit, metadata, 'own')).toBe(path);
    for (const controlGroup of [`${path}/nested`, `/fleet/${slice}/other-${unit}`, '', '/fleet//' + unit]) {
      expect(
        ownedScopePath(unit, metadata.replace(`ControlGroup=${path}`, `ControlGroup=${controlGroup}`), 'own'),
      ).toBeUndefined();
    }
  });

  test('a process that is a zombie, or one whose files cannot be read, is no member of anything', async () => {
    const proc = await procfs({ 70: { start: 700, scope: path }, 71: { start: 710, scope: path, state: 'Z' } });
    await mkdir(join(proc, '72'), { recursive: true });
    const host = paneProcessHost(manager({ exitCode: 0, stdout: metadata }), 'linux', proc);

    expect(await host.processOf?.(70)).toEqual({ pid: 70, start: 700, ppid: 1, scope: path });
    expect(await host.processOf?.(71)).toBeUndefined();
    // The directory exists but holds no `stat`: the read fails inside the pinned directory, and that is "not there".
    expect(await host.processOf?.(72)).toBeUndefined();
    expect(await host.processOf?.(1)).toBeUndefined();
  });

  test('a read that fails for another reason than "no such process" is thrown, never read as gone', async () => {
    const proc = await procfs({ 70: { start: 700, scope: path } });
    // A stat that cannot be read as a file (EISDIR stands for EMFILE and EACCES here), and one that makes no sense.
    await mkdir(join(proc, '73', 'stat'), { recursive: true });
    await mkdir(join(proc, '74'), { recursive: true });
    await writeFile(join(proc, '74', 'stat'), 'nothing a kernel writes\n');
    const host = paneProcessHost(manager({ exitCode: 0, stdout: metadata }), 'linux', proc);

    await expect(host.processOf?.(73)).rejects.toThrow('EISDIR');
    await expect(host.processOf?.(74)).rejects.toThrow('could not read process 74');
    await expect(host.ownedProcess?.(73, 'own')).rejects.toThrow('EISDIR');
    expect(await host.processOf?.(75)).toBeUndefined();
  });

  test('a group this daemon cannot place (cgroup v1) is nobody’s, and the process still runs', async () => {
    const proc = await procfs({ 70: { start: 700, scope: path } });
    await writeFile(join(proc, '70', 'cgroup'), '4:memory:/user.slice\n');
    const host = paneProcessHost(manager({ exitCode: 0, stdout: metadata }), 'linux', proc);

    expect(await host.processOf?.(70)).toEqual({ pid: 70, start: 700, ppid: 1, scope: '' });
    expect(await host.ownedProcess?.(70, 'own')).toBeUndefined();
  });

  test('a scope the manager does not know is empty; one it cannot ask about is thrown, never read as empty', async () => {
    const unknown = paneProcessHost(
      manager({ exitCode: 1, stderr: `Unit ${unit} could not be found.` }),
      'linux',
      await folder('fy-int-empty-'),
    );
    expect(await unknown.scopeMembers?.(unit, 'own')).toEqual([]);
    expect(await unknown.ownedProcess?.(70, 'own')).toBeUndefined();

    const refused = paneProcessHost(manager({ exitCode: 1, stderr: 'Failed to connect to bus' }), 'linux');
    await expect(refused.scopeMembers?.(unit, 'own')).rejects.toThrow(`could not read the recorded scope ${unit}`);
  });

  test('a unit asked about with no ferret, or one that is another ferret’s, has no members and the manager is not asked', async () => {
    let asked = 0;
    const host = paneProcessHost(
      {
        run: async () => {
          asked += 1;
          return { exitCode: 0, signal: null, stdout: metadata, stderr: '' };
        },
      } as unknown as SpawnPort,
      'linux',
    );

    expect(await host.scopeMembers?.(unit)).toEqual([]);
    expect(await host.scopeMembers?.(unit, 'other')).toEqual([]);
    expect(asked).toBe(0);
  });

  test('a well-formed scope the manager knows but the machine holds no cgroup for has no members', async () => {
    const host = paneProcessHost(manager({ exitCode: 0, stdout: metadata }), 'linux', await folder('fy-int-none-'));

    expect(await host.scopeMembers?.(unit, 'own')).toEqual([]);
  });
});

describe.skipIf(process.platform !== 'linux')('the members of a scope, read from cgroup.procs', () => {
  const own = '/user.slice/fleet.slice/ferretry-agent-own-1.scope';
  const other = '/user.slice/fleet.slice/ferretry-agent-other-1.scope';

  async function world(procs: string) {
    const proc = await procfs({
      10: { start: 100, scope: own },
      22: { start: 220, scope: other },
      23: { start: 230, scope: own, state: 'X' },
    });
    const cgroup = await folder('fy-int-cg-');
    await mkdir(join(cgroup, own), { recursive: true });
    await writeFile(join(cgroup, own, 'cgroup.procs'), procs);
    return { proc, cgroup };
  }

  test('lists each member by pid, start and scope, skipping blanks, foreign scopes, exited and dead ones', async () => {
    const { proc, cgroup } = await world('10\n\n22\n23\n9999\n');

    expect(await scopeMembersOf(own, proc, cgroup)).toEqual([{ pid: 10, ppid: 1, start: 100, scope: own }]);
  });

  test('a scope whose cgroup is gone is empty, and any other read failure is thrown, never read as empty', async () => {
    const { proc, cgroup } = await world('10\n');
    expect(await scopeMembersOf('/user.slice/fleet.slice/ferretry-agent-gone-1.scope', proc, cgroup)).toEqual([]);

    // `cgroup.procs` is a directory: reading it fails with EISDIR, which proves nothing about who is in the scope.
    await rm(join(cgroup, own, 'cgroup.procs'));
    await mkdir(join(cgroup, own, 'cgroup.procs'));
    await expect(scopeMembersOf(own, proc, cgroup)).rejects.toThrow();
  });

  test('a path that is not exactly one product scope lists nothing and reads nothing', async () => {
    const { proc, cgroup } = await world('10\n');

    for (const bad of [own + '/nested', '/user.slice/other.service', '/../etc/ferretry-agent-x-1.scope'])
      expect(await scopeMembersOf(bad, proc, cgroup)).toEqual([]);
  });
});

describe('a host that is not Linux', () => {
  test('offers no procfs identity, scope or ownership read: only the portable ones', () => {
    const host = paneProcessHost(manager({ exitCode: 0 }), 'darwin');

    expect(host.processOf).toBeUndefined();
    expect(host.ownedProcess).toBeUndefined();
    expect(host.scopeMembers).toBeUndefined();
    expect(typeof host.startOf).toBe('function');
    expect(typeof host.tree).toBe('function');
    expect(typeof host.signal).toBe('function');
    expect(typeof host.protectedPids).toBe('function');
  });
});

test('without a procfs, a `ps` that fails says nothing about a process that runs, and an end only of one that is gone', async () => {
  const host = paneProcessHost(manager({ exitCode: 1 }), 'darwin');
  await expect(host.startOf(process.pid)).rejects.toThrow(`could not read process ${String(process.pid)}`);
  expect(await host.startOf(4_194_305)).toBeUndefined();
});

test.skipIf(process.platform !== 'linux')(
  'the command of a process is its words, and nothing for one that is gone',
  async () => {
    const host = paneProcessHost({} as SpawnPort);
    expect(await host.commandOf?.(process.pid)).toContain('bun');
    expect(await host.commandOf?.(2 ** 22 + 5)).toBeUndefined();
  },
);

test.skipIf(process.platform !== 'linux')(
  'of a command that is megabytes long only its first 64 KiB are read, and one that cannot be read is no "gone"',
  async () => {
    const proc = await folder('fy-int-command-');
    for (const pid of ['80', '81/cmdline']) await mkdir(join(proc, pid), { recursive: true });
    await writeFile(join(proc, '80', 'cmdline'), `chrome\0--headless\0${'x'.repeat(2 * 1024 * 1024)}\0--last\0`);
    const host = paneProcessHost({} as SpawnPort, 'linux', proc);
    const command = await host.commandOf?.(80);
    expect(command).toStartWith('chrome --headless xxx');
    expect(command).toHaveLength(64 * 1024);
    await expect(host.commandOf?.(81)).rejects.toThrow('EISDIR');
  },
);
