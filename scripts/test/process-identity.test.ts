/** A process is a pid AND a start time; an owner that cannot be read is not a dead owner. */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Lookup,
  lookup,
  namespaceToken,
  ownerStatus,
  processTable,
  provenDescendants,
  signalIfSame,
  startOf,
  stillRuns,
  type TableRow,
} from './process-identity.ts';
import { socketOf, tmuxServersUnder } from './tmux-sweep.ts';

const children: number[] = [];

afterEach(() => {
  for (const pid of children.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
});

const sleeper = (): number => {
  const child = spawn('sleep', ['300'], { stdio: 'ignore' });
  if (child.pid === undefined) throw new Error('sleep did not start');
  children.push(child.pid);
  return child.pid;
};

const running = (start: string): Lookup => ({ state: 'running', start });

describe('lookup', () => {
  test('says running with a start time for a live process, gone for one that is not there', () => {
    const found = lookup(process.pid);
    expect(found.state).toBe('running');
    expect(startOf(process.pid)).toBe(found.state === 'running' ? found.start : undefined);
    expect(lookup(999_999_999)).toEqual({ state: 'gone' });
    expect(lookup(0)).toEqual({ state: 'gone' });
    expect(lookup(-3)).toEqual({ state: 'gone' });
  });

  test('says a process that ended is gone as soon as it is a zombie', async () => {
    const pid = sleeper();
    process.kill(pid, 'SIGKILL');
    for (let waited = 0; waited < 5_000 && lookup(pid).state === 'running'; waited += 50) await Bun.sleep(50);
    expect(lookup(pid)).toEqual({ state: 'gone' });
  });
});

describe('signalling by identity', () => {
  test('signals the process it was found as, and never one that holds the same pid with another start time', () => {
    const sent: [number, string][] = [];
    const send = (pid: number, name: string) => void sent.push([pid, name]);
    const found = { pid: 4242, start: 'a' };
    expect(signalIfSame(found, 'SIGTERM', () => running('a'), send)).toBe('sent');
    // The pid was reused while the sweep waited: another process runs under it now.
    expect(signalIfSame(found, 'SIGKILL', () => running('b'), send)).toBe('changed');
    expect(signalIfSame(found, 'SIGKILL', () => ({ state: 'gone' }), send)).toBe('changed');
    // A table that cannot be read proves nothing, so nothing is sent.
    expect(signalIfSame(found, 'SIGKILL', () => ({ state: 'unknown' }), send)).toBe('unknown');
    expect(sent).toEqual([[4242, 'SIGTERM']]);
  });

  test('never signals init, a group, or a pid below them', () => {
    const sent: number[] = [];
    for (const pid of [1, 0, -1, -4242, 1.5])
      expect(
        signalIfSame(
          { pid, start: 'a' },
          'SIGTERM',
          () => running('a'),
          p => void sent.push(p),
        ),
      ).toBe('changed');
    expect(sent).toEqual([]);
  });

  test('a real process with a wrong start time is left running, the right one is ended', async () => {
    const pid = sleeper();
    const start = startOf(pid) ?? '';
    expect(start).not.toBe('');
    expect(signalIfSame({ pid, start: `${start}0` }, 'SIGKILL')).toBe('changed');
    expect(stillRuns({ pid, start })).toBe(true);
    expect(signalIfSame({ pid, start }, 'SIGKILL')).toBe('sent');
    for (let waited = 0; waited < 5_000 && stillRuns({ pid, start }); waited += 50) await Bun.sleep(50);
    expect(stillRuns({ pid, start })).toBe(false);
  });
});

describe('one snapshot', () => {
  test('gives each process its identity, its parent and its own arguments together', () => {
    const pid = sleeper();
    const row = processTable().find(each => each.pid === pid);
    expect(row).toMatchObject({ pid, ppid: process.pid, start: startOf(pid) });
    expect(row?.args).toContain('sleep 300');
  });

  const row = (pid: number, ppid: number, start: string): TableRow => ({ pid, ppid, start, args: '' });
  /** A table read later: every pid with its start and parent as they are NOW. */
  const now =
    (rows: Record<number, [string, number]>) =>
    (pid: number): Lookup => {
      const found = rows[pid];
      return found === undefined ? { state: 'gone' } : { state: 'running', start: found[0], parent: found[1] };
    };
  const table = [row(10, 1, 'a'), row(11, 10, 'b'), row(12, 11, 'c'), row(20, 1, 'd')];
  const top = { pid: 10, start: 'a' };
  const pids = (look: (pid: number) => Lookup) => provenDescendants(table, top, look).map(each => each.pid);

  test('accepts the descendants of a server that is still the same process', () => {
    expect(pids(now({ 10: ['a', 1], 11: ['b', 10], 12: ['c', 11], 20: ['d', 1] }))).toEqual([11, 12]);
  });

  test('accepts NOTHING when the server changed: its number is another process, whose children are not its own', () => {
    expect(pids(now({ 10: ['z', 1], 11: ['b', 10], 12: ['c', 11] }))).toEqual([]);
    expect(pids(now({ 11: ['b', 10], 12: ['c', 11] }))).toEqual([]);
  });

  test('drops a child that changed or moved to another parent, and everything under it', () => {
    expect(pids(now({ 10: ['a', 1], 11: ['z', 10], 12: ['c', 11] }))).toEqual([]);
    expect(pids(now({ 10: ['a', 1], 11: ['b', 1], 12: ['c', 11] }))).toEqual([]);
    expect(pids(now({ 10: ['a', 1], 11: ['b', 10], 12: ['z', 11] }))).toEqual([11]);
  });

  test('drops what was read while the server changed under it', () => {
    let reads = 0;
    const look = now({ 10: ['a', 1], 11: ['b', 10], 12: ['c', 11] });
    // The server answers as itself at first, and as another process from its third read on.
    expect(pids(pid => (pid === 10 && ++reads > 2 ? { state: 'running', start: 'z', parent: 1 } : look(pid)))).toEqual(
      [],
    );
  });
});

describe('the socket a tmux argument list names', () => {
  test('is the `-S` among tmux’s own options, and nothing after its command', () => {
    expect(socketOf(['tmux', '-S', '/tmp/r/s', 'new-session'])).toBe('/tmp/r/s');
    expect(socketOf(['/usr/bin/tmux', '-f', '/dev/null', '-u', '-S/tmp/r/s'])).toBe('/tmp/r/s');
    expect(socketOf(['tmux', 'send-keys', 'x -S /tmp/r/s'])).toBeUndefined();
    expect(socketOf(['tmux', 'new-session', '-S', '/tmp/r/s'])).toBeUndefined();
    expect(socketOf(['tmux', '-Z', '-S', '/tmp/r/s'])).toBeUndefined();
    expect(socketOf(['bash', '-S', '/tmp/r/s'])).toBeUndefined();
    expect(socketOf(['tmux', '-S'])).toBeUndefined();
  });
});

describe('a tmux server found in a snapshot', () => {
  const row = (words: readonly string[] | undefined, args: string): TableRow => ({
    pid: 4242,
    ppid: 1,
    start: 'Sun_Dec_20_10:00:00_2026',
    args,
    ...(words === undefined ? {} : { words }),
  });

  test('is named only by a NATIVE argument list: a flattened `ps` line (macOS) names no socket and is never swept', () => {
    const root = mkdtempSync(join(tmpdir(), 'tmux-sweep-native-'));
    try {
      const socket = join(root, 'tmux.sock');
      const native = row(['tmux', '-S', socket, 'new-session'], `tmux -S ${socket} new-session`);
      expect(tmuxServersUnder([root], [], [native]).map(server => server.pid)).toEqual([4242]);
      // The same line as `ps` prints it: no argument boundaries, so `-S` cannot be proven.
      const flattened = row(undefined, `tmux -S ${socket} new-session`);
      expect(tmuxServersUnder([root], [], [flattened])).toEqual([]);
      // A value with spaces would read as a socket under the root if split on whitespace.
      const spaced = row(undefined, `tmux -f /dev/null -S ${socket} -u`);
      expect(tmuxServersUnder([root], [], [spaced])).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the process table token', () => {
  const linux = { platform: 'linux', namespace: () => 'pid:[4026531836]', boot: () => 'ab12-cd' };
  const unreadable = () => {
    throw new Error('EACCES');
  };

  test('names a table only when both its parts were read', () => {
    expect(namespaceToken(linux)).toBe('pid:[4026531836]/ab12-cd');
    expect(namespaceToken({ ...linux, platform: 'darwin', namespace: unreadable })).toBe('darwin/ab12-cd');
    expect(namespaceToken({ ...linux, namespace: unreadable })).toBeUndefined();
    expect(namespaceToken({ ...linux, boot: unreadable })).toBeUndefined();
    expect(namespaceToken({ ...linux, boot: () => '' })).toBeUndefined();
    expect(namespaceToken({ ...linux, platform: 'freebsd' })).toBeUndefined();
  });

  test('two records nobody could read are never the same table', () => {
    const owner = { pid: 77, start: 's', space: 'none/none' };
    const gone = () => ({ state: 'gone' }) as const;
    expect(ownerStatus(owner, gone, 'none/none')).toBe('unknown');
    expect(ownerStatus({ ...owner, space: 'host' }, gone, 'host')).toBe('unknown');
    expect(ownerStatus({ ...owner, space: 'pid:[1]/ab12' }, gone, '')).toBe('unknown');
  });
});

describe('an owner', () => {
  const space = namespaceToken() ?? '';
  const boot = space.slice(space.lastIndexOf('/') + 1);
  const owner = { pid: 77, start: 's', space };

  test('is running only when this table says its pid has that start time', () => {
    expect(ownerStatus(owner, () => running('s'), space)).toBe('running');
    expect(ownerStatus(owner, () => running('other'), space)).toBe('gone');
    expect(ownerStatus(owner, () => ({ state: 'gone' }), space)).toBe('gone');
  });

  test('is UNKNOWN, never dead, when the table cannot be read', () => {
    expect(ownerStatus(owner, () => ({ state: 'unknown' }), space)).toBe('unknown');
  });

  test('is unknown when it was recorded in another pid namespace of this boot, and gone when the boot is another', () => {
    const elsewhere = { ...owner, space: `pid:[1]/${boot}` };
    // Neither table's answer about the pid is read: it would be the wrong table's.
    expect(ownerStatus(elsewhere, () => ({ state: 'gone' }), space)).toBe('unknown');
    expect(ownerStatus({ ...owner, space: 'pid:[1]/0000-earlier' }, () => running('s'), space)).toBe('gone');
  });
});
