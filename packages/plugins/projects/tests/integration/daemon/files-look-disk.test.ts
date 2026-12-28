/** The daemon's own look at names another program listed, over the kernel's real `imports` root and a temp disk. */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ProjectFolderRefused } from '../../../daemon/features/files/build.ts';
import { lookAtNames } from '../../../daemon/features/files/look.ts';
import { cleanUp, put, world } from './files-support.ts';

afterEach(cleanUp);

async function looking() {
  const w = await world();
  const clock = { ...w.kernel.clock, nowMs: () => Date.now() };
  const look = lookAtNames({ ...w.kernel, clock });
  const passed = async (paths: readonly string[], folders: readonly string[] = [], showHidden = false) => {
    const shown = await look(w.project, { paths, folders, showHidden });
    return { files: shown.files.map(file => file.path), folders: [...shown.folders] };
  };
  return { ...w, look, passed };
}

describe('the daemon’s own look at listed names', () => {
  test('plain files pass in their order; what is gone, a folder, a link or never was there is left out', async () => {
    const w = await looking();
    await put(w.project, { 'b.ts': '', 'src/a.ts': '' });
    await symlink('/etc/hostname', join(w.project, 'src', 'link.ts'));
    expect((await w.passed(['src/a.ts', 'b.ts', 'src', 'src/link.ts', 'gone.ts', 'no/where.ts'])).files).toEqual([
      'src/a.ts',
      'b.ts',
    ]);
  });

  test('a private folder the list program MISSED never shows, nor what is beneath it, nor its name among the folders', async () => {
    const w = await looking();
    // A folder holding a sign-in file, a key store by its name, and secret-looking names: a correct program names none of them.
    await put(w.project, {
      'ok/a.ts': '',
      'store/auth.json': '{}',
      'store/deep/b.ts': '',
      'store/c.ts': '',
      '.ssh/config': '',
      'ok/.env': '',
      'ok/server.key': '',
    });
    const got = await w.passed(
      ['ok/a.ts', 'store/c.ts', 'store/deep/b.ts', 'store/auth.json', '.ssh/config', 'ok/.env', 'ok/server.key'],
      ['store', 'ok', 'store/deep', '.ssh'],
      true,
    );
    expect(got).toEqual({ files: ['ok/a.ts'], folders: ['ok'] });
  });

  test('a folder made private a second ago is dropped at once, also from an old list', async () => {
    const w = await looking();
    await put(w.project, { 'team/a.ts': '', 'b.ts': '' });
    expect((await w.passed(['b.ts', 'team/a.ts'], ['team'])).files).toEqual(['b.ts', 'team/a.ts']);
    await put(w.project, { 'team/auth.json': '{}' });
    expect(await w.passed(['b.ts', 'team/a.ts'], ['team'])).toEqual({ files: ['b.ts'], folders: [] });
  });

  test('a dot-file passes only when hidden files are asked for', async () => {
    const w = await looking();
    await put(w.project, { '.profile': '', 'a.ts': '' });
    expect((await w.passed(['.profile', 'a.ts'])).files).toEqual(['a.ts']);
    expect((await w.passed(['.profile', 'a.ts'], [], true)).files).toEqual(['.profile', 'a.ts']);
  });

  test('the project folder itself is judged each time: private or gone is refused, not answered', async () => {
    const w = await looking();
    await put(w.project, { 'a.ts': '' });
    const refused = async () =>
      await w.passed(['a.ts']).then(
        () => 'answered',
        (error: unknown) => (error instanceof ProjectFolderRefused ? error.reason : 'other'),
      );
    expect(await refused()).toBe('answered');
    await put(w.project, { 'auth.json': '{}' });
    expect(await refused()).toBe('private');
    await rm(w.project, { recursive: true });
    expect(await refused()).toBe('unavailable');
  });

  test('a folder that cannot be read is not shown', async () => {
    const w = await looking();
    await put(w.project, { 'shut/a.ts': '', 'b.ts': '' });
    await mkdir(join(w.project, 'open'));
    await chmod(join(w.project, 'shut'), 0o000);
    try {
      expect(await w.passed(['shut/a.ts', 'b.ts'], ['shut', 'open'])).toEqual({ files: ['b.ts'], folders: ['open'] });
    } finally {
      await chmod(join(w.project, 'shut'), 0o700);
    }
  });
});
