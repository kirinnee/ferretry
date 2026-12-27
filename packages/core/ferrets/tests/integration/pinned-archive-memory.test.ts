import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A pinned install in a process of its own (`fixtures/pinned-install/install.ts`): how much memory it takes, and what a daemon
 * killed half way leaves behind. Real `tar`, real disk, the production spawn adapter and downloads root.
 */
const INSTALL = join(import.meta.dir, '../fixtures/pinned-install/install.ts');
const parents: string[] = [];
afterAll(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function run(
  cmd: readonly string[],
): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const child = Bun.spawn([...cmd], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, err };
}

/** A home, and an archive whose one program is `make`'s. */
async function world(make: (path: string) => Promise<void>) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-pinned-memory-'));
  parents.push(parent);
  const home = join(parent, 'home');
  const version = join(home, 'state/tool/downloads/tool/1.0');
  await mkdir(join(home, 'state/tool/downloads'), { recursive: true, mode: 0o700 });
  await mkdir(join(parent, 'tree/pkg'), { recursive: true });
  await make(join(parent, 'tree/pkg/tool'));
  const archive = join(parent, 'tool.tar.gz');
  expect((await run(['tar', '-czf', archive, '-C', join(parent, 'tree'), 'pkg'])).code).toBe(0);
  const install = async (version = '1.0', killAt = '') =>
    await run([process.execPath, INSTALL, home, archive, 'pkg/tool', version, killAt]);
  return { version, install, program: join(version, 'bin/tool') };
}
const answer = (out: string): { outcome: unknown; grewMb: number } => JSON.parse(out.trim().split('\n').at(-1) ?? '');

describe('the memory of a pinned install', () => {
  // `VmHWM` is Linux's. The way through `tar`'s stdout raised it by more than twice the program: 256 MB of it came back whole.
  test.skipIf(process.platform !== 'linux')(
    'a 256 MB program is installed with less than a quarter of its size of extra memory',
    async () => {
      const w = await world(async path => {
        await writeFile(path, '');
        await truncate(path, 256 * 1024 * 1024);
      });
      const done = await w.install();
      expect(done.err).toBe('');
      const { outcome, grewMb } = answer(done.out);
      expect(outcome).toEqual({ installed: true });
      expect((await stat(w.program)).size).toBe(256 * 1024 * 1024);
      expect(grewMb).toBeLessThan(64);
    },
  );
});

describe('a daemon killed while it installs', () => {
  test.each([
    ['tar', 'the old program'],
    ['check', 'the old program'],
    ['move', 'the new program'],
  ])(
    'after %s: the program at its place is whole, and the next install, of another version, clears what was left',
    async (step, now) => {
      const w = await world(async path => await writeFile(path, 'the new program', { mode: 0o755 }));
      await mkdir(join(w.version, 'bin'), { recursive: true, mode: 0o700 });
      await writeFile(w.program, 'the old program', { mode: 0o700 });
      const killed = await w.install('1.0', step);
      expect([killed.code, killed.out]).toEqual([137, '']);
      expect(await readFile(w.program, 'utf8')).toBe(now);
      const stages = async () => await readdir(join(w.version, '../../.unpacking'));
      expect(await stages()).toHaveLength(1);
      const again = await w.install('2.0');
      expect(answer(again.out).outcome).toEqual({ installed: true });
      expect(await readFile(join(w.version, '../2.0/bin/tool'), 'utf8')).toBe('the new program');
      expect(await readFile(w.program, 'utf8')).toBe(now);
      expect(await stages()).toEqual([]);
      expect([await readdir(w.version), await readdir(join(w.version, '../2.0'))]).toEqual([['bin'], ['bin']]);
    },
  );
});
