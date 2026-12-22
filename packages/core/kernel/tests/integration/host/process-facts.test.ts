/**
 * The process facts a helper connection is judged on, read from the REAL `/proc` on Linux and, for the macOS path, from
 * a real fake `ps` program (a script the test writes and the adapter spawns, with an empty environment) — the same shape
 * `process-table.test.ts` uses. The real macOS `ps` is run by the same file on a Mac.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostProcessFacts } from '../../../host/adapters/process-facts.ts';

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-pf-'));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(process.platform !== 'linux')('Linux: /proc', () => {
  const facts = hostProcessFacts({ platform: 'linux' });

  test('this process: its parent, a start time, the file it runs and a clean environment', async () => {
    const own = await facts.read(process.pid);
    expect(own?.pid).toBe(process.pid);
    expect(own?.parent).toBe(process.ppid);
    expect(Number.isSafeInteger(own?.startedAt)).toBe(true);
    expect(own?.executable).toEqual(await facts.identityOf(process.execPath));
  });

  test('a child started with a loader variable carries it; one without does not', async () => {
    const clean = Bun.spawn(['/bin/sh', '-c', 'sleep 5'], { env: { PATH: process.env.PATH ?? '' } });
    const loaded = Bun.spawn(['/bin/sh', '-c', 'sleep 5'], { env: { PATH: process.env.PATH ?? '', LD_PRELOAD: '' } });
    const tuned = Bun.spawn(['/bin/sh', '-c', 'sleep 5'], { env: { GLIBC_TUNABLES: 'x' } });
    const almost = Bun.spawn(['/bin/sh', '-c', 'sleep 5'], { env: { MY_LD_PRELOAD: '1' } });
    try {
      expect((await facts.read(clean.pid))?.loader).toBe(false);
      expect((await facts.read(loaded.pid))?.loader).toBe(true);
      expect((await facts.read(tuned.pid))?.loader).toBe(true);
      expect((await facts.read(almost.pid))?.loader).toBe(false);
    } finally {
      for (const child of [clean, loaded, tuned, almost]) child.kill();
    }
  });

  test('a pid that is gone, or not a pid, is unknown', async () => {
    const gone = Bun.spawn(['/bin/true']);
    await gone.exited;
    expect(await facts.read(gone.pid)).toBeUndefined();
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(await facts.read(pid)).toBeUndefined();
  });

  test('a path that is not there has no identity', async () => {
    expect(await facts.identityOf(join(work, 'absent'))).toBeUndefined();
  });
});

describe('macOS: ps (run here through a fake ps program)', () => {
  const ps = (table: string, environment: string, code = 0): string => {
    const path = join(work, `ps-${Math.random().toString(16).slice(2)}`);
    writeFileSync(
      path,
      `#!/bin/sh\nif [ ${code} -ne 0 ]; then exit ${code}; fi\ncase "$*" in\n  *-E*) printf '%s\\n' '${environment}' ;;\n  *) printf '%s\\n' '${table}' ;;\nesac\n`,
    );
    chmodSync(path, 0o755);
    return path;
  };
  const sh = '/bin/sh';
  const row = (executable: string, started = 'Mon Dec 22 10:12:09 2026') => ` 4242 ${started} ${executable}`;
  const reader = (locatePs: () => Promise<string | undefined>) => hostProcessFacts({ platform: 'darwin', locatePs });

  test('parent, start time, the file and a clean environment', async () => {
    const found = await reader(async () => ps(row(sh), '/bin/sh HOME=/x PATH=/y')).read(7);
    expect(found?.pid).toBe(7);
    expect(found?.parent).toBe(4242);
    expect(found?.startedAt).toBe(Date.parse('Mon Dec 22 10:12:09 2026'));
    expect(found?.executable).toBeDefined();
    expect(found?.loader).toBe(false);
  });

  test('a loader variable in the environment is seen, whichever one', async () => {
    for (const variable of ['DYLD_INSERT_LIBRARIES=/x', 'LD_PRELOAD=/x', 'GLIBC_TUNABLES=y'])
      expect((await reader(async () => ps(row(sh), `/bin/sh A=1 ${variable}`)).read(7))?.loader).toBe(true);
  });

  test('an executable that is gone has no identity; a table that cannot be parsed is unknown', async () => {
    expect((await reader(async () => ps(row('/nonexistent/program'), 'x')).read(7))?.executable).toBeUndefined();
    expect(await reader(async () => ps(row(sh, 'not a date at all'), 'x')).read(7)).toBeUndefined();
    expect(await reader(async () => ps('garbage', 'x')).read(7)).toBeUndefined();
  });

  test('a ps that fails, is not absolute, is not found or cannot start makes everything unknown', async () => {
    expect(await reader(async () => ps(row(sh), 'x', 1)).read(7)).toBeUndefined();
    expect(await reader(async () => 'ps').read(7)).toBeUndefined();
    expect(await reader(async () => undefined).read(7)).toBeUndefined();
    expect(await reader(async () => '/nonexistent/ps').read(7)).toBeUndefined();
    expect(await hostProcessFacts({ platform: 'darwin' }).read(7)).toBeUndefined();
    expect(
      await reader(async () => {
        throw new Error('no ps');
      }).read(7),
    ).toBeUndefined();
  });
});

describe('macOS: the real ps', () => {
  test.skipIf(process.platform !== 'darwin')(
    'this process, read through the real ps, is what /proc would say',
    async () => {
      const facts = hostProcessFacts({
        platform: 'darwin',
        locatePs: async () => '/bin/ps',
      });
      const own = await facts.read(process.pid);
      expect(own?.parent).toBe(process.ppid);
      expect(own?.executable).toEqual(await facts.identityOf(process.execPath));
      expect(own?.loader).toBe(false);
    },
  );
});
