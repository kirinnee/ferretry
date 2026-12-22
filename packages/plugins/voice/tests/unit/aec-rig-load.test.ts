// Unit: the AEC rig's CPU load keeps its limits (docs: tests/realworld/aec-rig/README.md, "CPU load").
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_LOOPS, acquireLock, isAlive, loopCount, tryLock } from '../realworld/aec-rig/load.ts';

const dirs: string[] = [];
const lockIn = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'aec-load-'));
  dirs.push(dir);
  return join(dir, 'load.lock');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A pid that is certainly not alive: above any kernel's pid limit. */
const deadPid = async (): Promise<number> => 2_147_000_000;

describe('loopCount', () => {
  test('defaults to the maximum and clamps to 1..8', () => {
    expect(MAX_LOOPS).toBe(8);
    expect(loopCount(undefined)).toBe(8);
    expect(loopCount('')).toBe(8);
    expect(loopCount('nope')).toBe(8);
    expect(loopCount('16')).toBe(8);
    expect(loopCount('0')).toBe(1);
    expect(loopCount('-3')).toBe(1);
    expect(loopCount('3')).toBe(3);
    expect(loopCount('2.9')).toBe(2);
  });
});

describe('the one-loaded-rig lock', () => {
  test('is exclusive, records the holder and frees on release', () => {
    const path = lockIn();
    const release = tryLock(path);
    expect(typeof release).toBe('function');
    expect(readFileSync(path, 'utf8').trim()).toBe(String(process.pid));
    expect(tryLock(path)).toBe(process.pid);
    (release as () => void)();
    expect(typeof tryLock(path)).toBe('function');
  });

  test('takes over a lock whose holder is gone', async () => {
    const path = lockIn();
    writeFileSync(path, `${String(await deadPid())}\n`);
    expect(typeof tryLock(path)).toBe('function');
    expect(readFileSync(path, 'utf8').trim()).toBe(String(process.pid));
  });

  test('takes over a lock with no readable pid', () => {
    const path = lockIn();
    writeFileSync(path, 'garbage');
    expect(typeof tryLock(path)).toBe('function');
  });

  test('never frees a lock somebody else holds now', async () => {
    const path = lockIn();
    const release = tryLock(path) as () => void;
    writeFileSync(path, `${String(await deadPid())}\n`);
    release();
    expect(readFileSync(path, 'utf8').trim()).not.toBe(String(process.pid));
  });

  test('a second taker waits, says who holds it, and gets it when the holder is gone', async () => {
    const path = lockIn();
    // A holder that is alive until the test says it is gone: a pid number and a fake liveness, no process.
    const holder = 4242;
    let holderGone = false;
    const alive = (pid: number): boolean => (pid === holder ? !holderGone : isAlive(pid));
    writeFileSync(path, `${String(holder)}\n`);
    const lines: string[] = [];
    let taken = false;
    const waiting = acquireLock(path, line => lines.push(line), { pollMs: 1, alive }).then(release => {
      taken = true;
      return release;
    });
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
    expect(taken).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(String(holder));
    holderGone = true;
    (await waiting)();
    expect(taken).toBe(true);
  });
});
