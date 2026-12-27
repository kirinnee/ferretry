import { expect, test } from 'bun:test';
import { basename } from 'node:path';
import { agentMayRun, procTable } from '../../../host/agent-presence.ts';

// The real /proc, this process and the machine's own processes (nothing of any environment is printed).
const uid = process.getuid?.() ?? 0;
const asking = (homes: string[], programs: string[] = ['agy'], folders: string[] = []) => ({
  uid,
  homes,
  programs,
  folders,
});

test('the real table lists this process, and one look at it answers owner, programs and HOME', async () => {
  expect(await procTable.pids()).toContain(process.pid);
  const home = process.env.HOME ?? '/made/up';
  const me = await procTable.look(process.pid, asking([home], [basename(process.execPath)]));
  expect(me?.owner).toBe(uid);
  expect(me?.programs).toContain(basename(process.execPath));
  expect(me?.home).toBe('inside');
  expect((await procTable.look(process.pid, asking(['/made/up/other'], [basename(process.execPath)])))?.home).toBe(
    'elsewhere',
  );
  // The environment is read only of the agent: of a process that is not, nothing (HOME matches here, and it still says "elsewhere").
  const notTheAgent = await procTable.look(process.pid, asking([home]));
  expect(notTheAgent?.home).toBe('elsewhere');
  expect(notTheAgent?.programs).toContain(basename(process.execPath));
});

test('a process that is not there answers nothing', async () => {
  expect(await procTable.look(2 ** 22 + 12345, asking(['/made/up']))).toBeUndefined();
});

test('another user’s process (pid 1) can be looked at without throwing; unreadable parts are named as such', async () => {
  const one = await procTable.look(1, asking(['/made/up']));
  expect(one === undefined || typeof one.owner === 'number').toBe(true);
  // A process of another user is not read further: no program, no path, no environment.
  if (one !== undefined && one.owner !== uid)
    expect(one).toEqual({ owner: one.owner, programs: [], home: 'elsewhere' });
});

test('on this machine, with its own systemd and (sd-pam), no agy of a made-up home is found', async () => {
  const found = await agentMayRun({
    table: procTable,
    uid,
    homes: ['/made/up/agent-homes/none'],
    programs: ['agy'],
    folders: [],
  });
  expect(found).toEqual({ kind: 'clear' });
});

test('a real process named agy with HOME inside the asked home is found, by program and number; one with another name is not', async () => {
  const { symlink, mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'agy-presence-'));
  const children: { kill(): void }[] = [];
  try {
    const run = async (program: string, home: string) => {
      // A program of this NAME that stays alive: a link to the test's own runtime (a copy of `sleep` is a multi-call binary that
      // refuses an unknown name and exits at once). Its name and command line are the link's; its program file is the runtime's.
      await symlink(process.execPath, join(dir, program));
      const child = Bun.spawn([join(dir, program), '-e', 'setTimeout(() => {}, 300000)'], {
        env: { HOME: home, PATH: '/nonexistent' },
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      children.push(child);
      for (let waited = 0; waited < 5_000; waited += 25) {
        const look = await procTable.look(child.pid, asking([home]));
        if (look?.programs.includes(program)) break;
        await Bun.sleep(25);
      }
      return child;
    };
    const mine = '/made/up/agent-homes/real-a';
    const agy = await run('agy', `${mine}/home`);
    const found = await agentMayRun({ table: procTable, uid, homes: [mine], programs: ['agy'], folders: [] });
    expect(found).toEqual({ kind: 'running', program: 'agy', pid: agy.pid });
    const other = await agentMayRun({
      table: procTable,
      uid,
      homes: ['/made/up/agent-homes/real-b'],
      programs: ['agy'],
      folders: [],
    });
    expect(other).toEqual({ kind: 'clear' });
    agy.kill();
    await agy.exited;
    const server = await run('devserver', `${mine}/home`);
    const left = await agentMayRun({ table: procTable, uid, homes: [mine], programs: ['agy'], folders: [] });
    expect(left).toEqual({ kind: 'clear' });
    server.kill();
  } finally {
    for (const child of children) child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a HOME spelled over a link is found when the real path is given too, and not by the link’s name alone', async () => {
  const { symlink, mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'agy-presence-link-'));
  let child: { kill(): void; pid: number; exited: Promise<number> } | undefined;
  try {
    await mkdir(join(dir, 'real-home', 'home'), { recursive: true });
    await symlink(join(dir, 'real-home'), join(dir, 'linked-home'));
    await symlink(process.execPath, join(dir, 'agy'));
    // The agent's HOME is spelled over the link; the kernel names the folder by its real path (or the other way round): both are given.
    child = Bun.spawn([join(dir, 'agy'), '-e', 'setTimeout(() => {}, 300000)'], {
      env: { HOME: join(dir, 'linked-home', 'home'), PATH: '/nonexistent' },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    for (let waited = 0; waited < 5_000; waited += 25) {
      if ((await procTable.look(child.pid, asking([join(dir, 'real-home')])))?.programs.includes('agy')) break;
      await Bun.sleep(25);
    }
    const spelled = [join(dir, 'real-home'), join(dir, 'linked-home')];
    expect(await agentMayRun({ table: procTable, uid, homes: spelled, programs: ['agy'], folders: [] })).toEqual({
      kind: 'running',
      program: 'agy',
      pid: child.pid,
    });
    expect(
      await agentMayRun({ table: procTable, uid, homes: [join(dir, 'real-home')], programs: ['agy'], folders: [] }),
    ).toEqual({
      kind: 'clear',
    });
  } finally {
    child?.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a REAL program of the install folder is the agent whatever its name, in any version, also once its file is gone; the same program elsewhere is not', async () => {
  const { copyFile, chmod, mkdtemp, mkdir, rm, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'agy-folder-'));
  const children: { kill(): void; exited: Promise<number> }[] = [];
  try {
    const bash = Bun.which('bash') as string;
    const spawnAs = async (at: string, home: string) => {
      await mkdir(join(at, '..'), { recursive: true });
      await copyFile(bash, at);
      await chmod(at, 0o755);
      // A shell of its own name that waits on its own input: the program is the copy, its path is the copy's.
      const child = Bun.spawn([at, '-c', 'read -t 300 line'], {
        env: { HOME: home, PATH: '/nonexistent' },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      children.push(child);
      return child;
    };
    const folder = join(dir, 'state', 'plugin', 'downloads', 'agy');
    const mine = join(dir, 'ferret', 'home');
    const ask = (homes: string[]) => ({ table: procTable, uid, homes, programs: ['agy'], folders: [folder] });
    const installed = await spawnAs(join(folder, '1.2.3', 'antigravity'), mine);
    const seen = async (pid: number) => {
      for (let waited = 0; waited < 5_000; waited += 25) {
        if ((await procTable.look(pid, asking([mine], ['agy'], [folder])))?.path?.endsWith('/antigravity')) return;
        await Bun.sleep(25);
      }
    };
    await seen(installed.pid);
    expect(await agentMayRun(ask([mine]))).toEqual({ kind: 'running', program: 'antigravity', pid: installed.pid });
    // Its file replaced by an update: /proc says "(deleted)" and it still is the agent.
    await unlink(join(folder, '1.2.3', 'antigravity'));
    expect(await agentMayRun(ask([mine]))).toEqual({ kind: 'running', program: 'antigravity', pid: installed.pid });
    installed.kill();
    await installed.exited;
    const editor = await spawnAs(join(dir, 'editor', 'antigravity'), mine);
    await seen(editor.pid);
    expect(await agentMayRun(ask([mine]))).toEqual({ kind: 'clear' });
    editor.kill();
  } finally {
    for (const child of children) child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});
