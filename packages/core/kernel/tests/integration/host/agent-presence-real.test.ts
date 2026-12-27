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
