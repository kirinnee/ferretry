// Unit: the AEC rig's CPU load keeps its limits (docs: tests/realworld/aec-rig/README.md, "CPU load").
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_LOOPS, acquireLock, isAlive, loopCount, spawnStressor, tryLock } from '../realworld/aec-rig/load.ts';

const dirs: string[] = [];
const lockIn = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'aec-load-'));
  dirs.push(dir);
  return join(dir, 'load.lock');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A pid that is certainly not alive: a child that has already been reaped. */
async function deadPid(): Promise<number> {
  const child = Bun.spawn(['true']);
  await child.exited;
  return child.pid;
}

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
    const holder = Bun.spawn(['sleep', '60']);
    try {
      writeFileSync(path, `${String(holder.pid)}\n`);
      const lines: string[] = [];
      let taken = false;
      const waiting = acquireLock(path, line => lines.push(line), { pollMs: 20 }).then(release => {
        taken = true;
        return release;
      });
      await Bun.sleep(100);
      expect(taken).toBe(false);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(String(holder.pid));
      holder.kill();
      await holder.exited;
      (await waiting)();
      expect(taken).toBe(true);
    } finally {
      holder.kill();
    }
  });
});

describe('a stressor', () => {
  // The stressor is handed back only once it is niced: its pid names the `nice` wrapper first, which runs at the PARENT's
  // priority until it applies 19 and execs, so any read taken on a fixed delay can still see the wrapper's old value.
  test('is niced the moment it is handed back, with no delay to wait out', async () => {
    const child = await spawnStressor();
    try {
      const stat = readFileSync(`/proc/${String(child.pid)}/stat`, 'utf8');
      expect(Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[16])).toBe(19);
    } finally {
      child.kill();
    }
  });

  test('is niced to 19 whatever priority its parent runs at', async () => {
    const parent = Bun.spawn(['nice', '-n', '5', process.execPath, '-e', 'await Bun.sleep(30_000)'], {
      stdout: 'ignore',
    });
    try {
      const child = await spawnStressor(parent.pid);
      try {
        const stat = readFileSync(`/proc/${String(child.pid)}/stat`, 'utf8');
        expect(Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[16])).toBe(19);
      } finally {
        child.kill();
      }
    } finally {
      parent.kill();
    }
  });

  test('works while its parent is the one it was told', async () => {
    const child = await spawnStressor();
    try {
      await Bun.sleep(300);
      expect(isAlive(child.pid)).toBe(true);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill();
    }
  });

  test('is never handed back when it dies before it is niced', async () => {
    await expect(spawnStressor(1, { script: 'process.exit(3)' })).rejects.toThrow(/before it was niced/);
  });

  test('exits by itself when its parent is not the pid it was told', async () => {
    const fakeParent = await deadPid();
    const child = await spawnStressor(fakeParent);
    try {
      const outcome = await Promise.race([child.exited, Bun.sleep(2_000).then(() => 'still running' as const)]);
      expect(outcome).toBe(0);
    } finally {
      child.kill();
    }
  });
});

describe('a whole rig that is killed', () => {
  const rigScript = (lock: string): string =>
    `import { startLoad } from ${JSON.stringify(join(import.meta.dir, '../realworld/aec-rig/load.ts'))};
await startLoad(() => {}, { lockPath: ${JSON.stringify(lock)}, loops: 3 });
console.log('ready');
await Bun.sleep(60_000);`;
  const childrenOf = (pid: number): number[] =>
    readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, 'utf8')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);

  for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
    test(`leaves no loop behind after ${signal}${signal === 'SIGTERM' ? ' and frees the lock' : ''}`, async () => {
      const lock = lockIn();
      const rig = Bun.spawn([process.execPath, '-e', rigScript(lock)], { stdout: 'pipe', stderr: 'ignore' });
      try {
        const reader = rig.stdout.getReader();
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('ready');
        const loops = childrenOf(rig.pid);
        expect(loops).toHaveLength(3);
        rig.kill(signal);
        await rig.exited;
        for (let waited = 0; waited < 2_000 && loops.some(isAlive); waited += 50) await Bun.sleep(50);
        expect(loops.filter(isAlive)).toEqual([]);
        if (signal === 'SIGTERM') expect(typeof tryLock(lock)).toBe('function');
      } finally {
        rig.kill('SIGKILL');
      }
    });
  }
});
