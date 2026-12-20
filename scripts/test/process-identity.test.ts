/** A process is a pid AND a start time; an owner that cannot be read is not a dead owner. */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  type Lookup,
  lookup,
  namespaceToken,
  ownerStatus,
  signalIfSame,
  startOf,
  stillRuns,
} from './process-identity.ts';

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

describe('an owner', () => {
  const space = namespaceToken();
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
    expect(ownerStatus({ ...owner, space: 'pid:[1]/an-earlier-boot' }, () => running('s'), space)).toBe('gone');
  });
});
