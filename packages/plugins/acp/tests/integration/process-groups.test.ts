import { afterEach, describe, expect, test } from 'bun:test';
import { hostProcessGroups } from '../../daemon/adapters/process-groups.ts';

/**
 * The host's process groups over REAL processes (the unit tier starts none): a detached `sleep` leads its own group, the way
 * a child the ACP runner spawns does, and is read and signalled the way a daemon does. The answers of each platform (`ps` on
 * macOS, a platform with no way to tell) are in `adapter-edges.test.ts`; the parsers and the ledger over a stub table are the
 * unit file of this name.
 */
describe('the host process groups (real processes)', () => {
  const started: ReturnType<typeof Bun.spawn>[] = [];
  afterEach(() => {
    for (const child of started.splice(0)) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill();
      }
    }
  });
  const groups = hostProcessGroups();
  const lead = () => {
    const child = Bun.spawn(['sleep', '60'], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    started.push(child);
    return child;
  };

  test('a group leader has a stable start mark; a process that leads no group, or is not there, has none', async () => {
    const leader = lead();
    const mark = await groups.startOf(leader.pid);
    expect(mark).toMatch(/^(linux|darwin):/u);
    expect(await groups.startOf(leader.pid)).toBe(mark);
    // Not a group leader: a plain child of this test shares the test runner\'s group.
    const follower = Bun.spawn(['sleep', '60'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    started.push(follower);
    expect(await groups.startOf(follower.pid)).toBeUndefined();
    expect(await groups.startOf(2 ** 22 - 3)).toBeUndefined();
    expect(await groups.startOf(1)).toBeUndefined();
    expect(await groups.startOf(-5)).toBeUndefined();
  });

  test('killGroup ends the group a leader leads, and answers false when nothing is there', async () => {
    const leader = lead();
    expect(await groups.killGroup(leader.pid)).toBe(true);
    await leader.exited;
    expect(await groups.killGroup(2 ** 22 - 3)).toBe(false);
    expect(await groups.killGroup(1)).toBe(false);
  });
});
