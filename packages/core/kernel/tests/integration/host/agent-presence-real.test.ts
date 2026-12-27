import { expect, test } from 'bun:test';
import { basename } from 'node:path';
import { agentMayRun, procTable } from '../../../host/agent-presence.ts';

// The real /proc, this process and the machine's own processes (nothing of any environment is printed).
const uid = process.getuid?.() ?? 0;

test('the real table lists this process, and one look at it answers owner, programs and HOME', async () => {
  expect(await procTable.pids()).toContain(process.pid);
  const home = process.env.HOME ?? '/made/up';
  const me = await procTable.look(process.pid, home);
  expect(me?.owner).toBe(uid);
  expect(me?.programs).toContain(basename(process.execPath));
  expect(me?.home).toBe('inside');
  expect((await procTable.look(process.pid, '/made/up/other'))?.home).toBe('elsewhere');
});

test('a process that is not there answers nothing', async () => {
  expect(await procTable.look(2 ** 22 + 12345, '/made/up')).toBeUndefined();
});

test('another user’s process (pid 1) can be looked at without throwing; unreadable parts are named as such', async () => {
  const one = await procTable.look(1, '/made/up');
  expect(one === undefined || typeof one.owner === 'number').toBe(true);
});

test('on this machine, with its own systemd and (sd-pam), no agy of a made-up home is found', async () => {
  const found = await agentMayRun({ table: procTable, uid, home: '/made/up/agent-homes/none', programs: ['agy'] });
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
        const look = await procTable.look(child.pid, home);
        if (look?.programs.includes(program)) break;
        await Bun.sleep(25);
      }
      return child;
    };
    const mine = '/made/up/agent-homes/real-a';
    const agy = await run('agy', `${mine}/home`);
    const found = await agentMayRun({ table: procTable, uid, home: mine, programs: ['agy'] });
    console.log(
      `TABLE|scan|${JSON.stringify(found)} pid=${agy.pid} listed=${(await procTable.pids()).includes(agy.pid)} look=${JSON.stringify(await procTable.look(agy.pid, mine))}`,
    );
    expect(found).toEqual({ kind: 'running', program: 'agy', pid: agy.pid });
    const other = await agentMayRun({ table: procTable, uid, home: '/made/up/agent-homes/real-b', programs: ['agy'] });
    expect(other).toEqual({ kind: 'clear' });
    agy.kill();
    await agy.exited;
    const server = await run('devserver', `${mine}/home`);
    const left = await agentMayRun({ table: procTable, uid, home: mine, programs: ['agy'] });
    expect(left).toEqual({ kind: 'clear' });
    server.kill();
  } finally {
    for (const child of children) child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});
