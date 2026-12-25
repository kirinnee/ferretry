import { afterEach, describe, expect, test } from 'bun:test';
import { link, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneRelease } from '../../../src/adapters/update/standalone-release.ts';
import { StandaloneTransaction } from '../../../src/adapters/update/standalone-transaction.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const JOURNAL = '.update-transaction.json';

/** A swap cut short: `fy` is already new (its backup kept), `fyd` is still old with its new file staged. */
async function mixed(phase: 'swapping' | 'activated' = 'swapping') {
  const directory = await mkdtemp(join(tmpdir(), 'fy-settle-'));
  dirs.push(directory);
  await writeFile(join(directory, 'fy'), 'new fy');
  await writeFile(join(directory, 'fy.previous'), 'old fy');
  await writeFile(join(directory, 'fyd'), 'old fyd');
  await writeFile(join(directory, 'fyd.new'), 'new fyd');
  await writeFile(
    join(directory, JOURNAL),
    JSON.stringify({
      attempt: '0b2c8a3e-6a39-4a32-9d52-0f1d2e3a4b5c',
      phase,
      daemon: { running: true, home: '/home/x/.ferretry' },
      targets: [
        { name: 'fy', existed: true },
        { name: 'fyd', existed: true },
      ],
    }),
  );
  return directory;
}

describe('StandaloneTransaction.settle — the new set stays, never a mixed one', () => {
  test('finishes a half-swapped set FORWARD from the staged files and makes it final', async () => {
    const directory = await mixed();
    const result = await new StandaloneTransaction().settle(directory);
    expect(result).toEqual({ ok: true });
    expect(await readFile(join(directory, 'fy'), 'utf8')).toBe('new fy');
    expect(await readFile(join(directory, 'fyd'), 'utf8')).toBe('new fyd');
    // The backup of the old one is kept for the next swap, as in any activation.
    expect(await readFile(join(directory, 'fyd.previous'), 'utf8')).toBe('old fyd');
    expect(JSON.parse(await readFile(join(directory, JOURNAL), 'utf8')).phase).toBe('committed');
    // A later run finds nothing to put back.
    expect(await new StandaloneTransaction().recover(directory)).toBe(false);
  });

  test('a program cut between its backup and its move is finished too', async () => {
    const directory = await mixed();
    await link(join(directory, 'fyd'), join(directory, 'fyd.previous'));
    expect(await new StandaloneTransaction().settle(directory)).toEqual({ ok: true });
    expect(await readFile(join(directory, 'fyd'), 'utf8')).toBe('new fyd');
  });

  test('says which program cannot be finished when its staged file is gone, and changes nothing', async () => {
    const directory = await mixed();
    await rm(join(directory, 'fyd.new'));
    const result = await new StandaloneTransaction().settle(directory);
    expect(result).toEqual({ ok: false, why: 'the staged fyd is gone and fyd is still the old one' });
    expect(await readFile(join(directory, 'fyd'), 'utf8')).toBe('old fyd');
    expect(JSON.parse(await readFile(join(directory, JOURNAL), 'utf8')).phase).toBe('swapping');
  });

  test('an activation that was complete just becomes final; a restored or absent journal needs nothing', async () => {
    const complete = await mixed('activated');
    await rm(join(complete, 'fyd.new'));
    await rm(join(complete, 'fyd'));
    await writeFile(join(complete, 'fyd'), 'new fyd');
    await link(join(complete, 'fyd'), join(complete, 'fyd.previous')).catch(() => undefined);
    expect(await new StandaloneTransaction().settle(complete)).toEqual({ ok: true });
    const none = await mkdtemp(join(tmpdir(), 'fy-settle-none-'));
    dirs.push(none);
    expect(await new StandaloneTransaction().settle(none)).toEqual({ ok: true });
  });
});

describe('StandaloneRelease.settle — the same finish, under the install folder’s lock', () => {
  test('finishes a half-swapped set forward and lets go of the lock', async () => {
    const directory = await mixed();
    const release = new StandaloneRelease({
      clientName: 'fy',
      platform: 'linux',
      arch: 'x64',
      binaries: ['fy', 'fyd'],
      alongside: [],
      keys: [],
      rename,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
    });
    expect(await release.settle(directory)).toEqual({ ok: true });
    expect(await readFile(join(directory, 'fyd'), 'utf8')).toBe('new fyd');
    // The lock was released: the next holder gets it at once.
    (await release.lock(directory))();
  });
});
