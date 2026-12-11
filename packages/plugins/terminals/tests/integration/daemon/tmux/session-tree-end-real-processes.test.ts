/**
 * Ending a stopped ferret's processes, on REAL processes: each doomed process is a child this test started, named by its real
 * start from the host, and ended by the real signal. The host reads processes the way a daemon on a machine WITHOUT a
 * procfs identity does (no `processOf`), and the kernel's refusals (a process that left first, a signal it may not send)
 * are made at the one outside edge, the signal itself, after the real delivery or instead of it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { bunSpawn } from '@ferretry/kernel/host';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { endDoomed, nameDoomed } from '../../../../daemon/adapters/tmux/session-tree-end.ts';
import type { PaneProcessHost } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const children: Array<ReturnType<typeof Bun.spawn>> = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

/**
 * A process that ignores SIGTERM, so only SIGKILL ends it. The shell `exec`s the sleep (an ignored signal stays ignored
 * across exec), so the tree is exactly this one pid: a looping shell forks a new `sleep` child every second.
 */
function stubborn(): ReturnType<typeof Bun.spawn> {
  const child = Bun.spawn(['sh', '-c', 'trap "" TERM; exec sleep 1000000'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  children.push(child);
  return child;
}

/** The real host of this machine, minus the procfs identity reads a macOS daemon has no use for. */
function bareHost(): PaneProcessHost {
  const {
    processOf: _processOf,
    ownedProcess: _ownedProcess,
    scopeMembers: _scopeMembers,
    ...bare
  } = paneProcessHost(bunSpawn({ PATH: process.env['PATH'] ?? '/usr/bin:/bin' }), 'linux');
  return bare;
}

// A step is waited out whole before each signal, and a killed child stays a zombie until this process reaps it (a loaded
// machine can delay that): a wait returns the moment its process is gone, and no sooner.
const quick = { stepMs: 1_500, pollMs: 20 };
const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => setTimeout(resolve, ms));
};
const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('endDoomed on real processes', () => {
  test('ends a process that ignores SIGTERM with SIGKILL, identified by its real start', async () => {
    const child = stubborn();
    const host = bareHost();
    const named = await nameDoomed(host, [child.pid]);
    expect(named.map(process => process.pid)).toEqual([child.pid]);

    await endDoomed(host, named, 'fy-real', sleep, quick);

    await child.exited;
    expect(running(child.pid)).toBe(false);
  });

  test('a signal that finds the process already gone is the stop already made', async () => {
    const child = stubborn();
    const host = bareHost();
    const named = await nameDoomed(host, [child.pid]);
    const refusing: PaneProcessHost = {
      ...host,
      signal: pid => {
        process.kill(pid, 'SIGKILL');
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      },
    };

    await endDoomed(refusing, named, 'fy-real', sleep, quick);

    await child.exited;
    expect(running(child.pid)).toBe(false);
  });

  test('a signal the kernel refuses (EPERM) leaves the process running, and the stop says so instead of reporting it stopped', async () => {
    const child = stubborn();
    const host = bareHost();
    const named = await nameDoomed(host, [child.pid]);
    const refusing: PaneProcessHost = {
      ...host,
      signal: () => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      },
    };

    // The process really stays, so each wait runs its whole (short) step.
    await expect(endDoomed(refusing, named, 'fy-real', sleep, { stepMs: 100, pollMs: 20 })).rejects.toThrow(
      new RegExp(
        `could not end every process of fy-real \\(pid ${child.pid} still runs\\), so it was not stopped`,
        'u',
      ),
    );

    expect(running(child.pid)).toBe(true);
  });

  test('any other failure of the signal is thrown as it is', async () => {
    const child = stubborn();
    const host = bareHost();
    const named = await nameDoomed(host, [child.pid]);
    const refusing: PaneProcessHost = {
      ...host,
      signal: () => {
        throw Object.assign(new Error('invalid signal'), { code: 'EINVAL' });
      },
    };

    await expect(endDoomed(refusing, named, 'fy-real', sleep, quick)).rejects.toThrow('invalid signal');
  });
});
