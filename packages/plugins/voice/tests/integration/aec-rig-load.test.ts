// Integration: the AEC rig's load runs real processes (a niced stressor, a rig that is killed) and leaves none behind.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAlive, spawnStressor, tryLock } from '../realworld/aec-rig/load.ts';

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
