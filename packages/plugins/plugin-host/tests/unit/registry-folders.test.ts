import { describe, expect, test } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { RootPluginInstallFolders } from '../../daemon/adapters/registry-folders.ts';
import { RootSourceFolders } from '../../daemon/adapters/source-folders.ts';
import { RootApprovedCopies } from '../../daemon/adapters/approved-copies.ts';
import { fenced } from '../../daemon/adapters/roots.ts';
import { files, hashOf, sha256 } from './support.ts';

async function memoryRoot(id = 'plugin-host') {
  let root!: RootHandle;
  const manifest = definePlugin({
    id,
    title: id,
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    permissions: { roots: ['plugin-sources'] },
  });
  const host = await testHost({
    plugins: [
      implementDaemon(manifest, {
        build: ({ kernel }) => {
          root = kernel.roots.root('plugin-sources');
          return {};
        },
      }),
    ],
  });
  const source = root;
  root = wrapper(source, {
    openBytes: async path => {
      const stat = await source.lstat(path);
      if (stat === undefined) return undefined;
      const bytes = await source.readBytes(path);
      return {
        identity: { ...stat, device: 1, inode: 1 } as never,
        birthNs: undefined,
        read: async (offset, length) => bytes.slice(offset, offset + length),
        stat: async () => ({ size: bytes.length, mtimeMs: 0 }),
        stillNames: async () => true,
        close: async () => {},
      };
    },
  });
  return { root, host };
}
const wrapper = (root: RootHandle, overrides: Partial<RootHandle>): RootHandle =>
  new Proxy(root, {
    get(target, key) {
      return key in overrides ? Reflect.get(overrides, key) : Reflect.get(target, key);
    },
  });

test('approved-copy publication uses held strict reads and refuses a named unsafe copy', async () => {
  const { root, host } = await memoryRoot();
  const copies = new RootApprovedCopies(root);
  const original = files({ 'manifest.ts': 'source' });
  await new RootSourceFolders(root).create('plugins/standup/hash', original);
  expect(await copies.read('standup', 'hash', { strict: true })).toEqual(original);
  expect(await copies.read('standup', 'hash')).toEqual(original);
  expect(await copies.read('standup', 'missing', { strict: true })).toBeUndefined();
  const unsafe = wrapper(root, { openBytes: undefined });
  await expect(new RootApprovedCopies(unsafe).read('standup', 'hash', { strict: true })).rejects.toThrow('held');
  await host.stop();
});

describe('whole-folder registry writes through the fenced root', () => {
  test.each(['install', 'recover'])(
    'a local folder replacing an unsafe leaf during %s keeps it and the original backup',
    async phase => {
      const { root, host } = await memoryRoot();
      const source = new RootSourceFolders(root);
      const original = files({ 'manifest.ts': 'original' });
      const local = files({ 'mine.txt': 'saved after the leaf check' });
      await source.create(phase === 'recover' ? '.registry-stage/standup/before' : 'standup', original);
      let linked: string | undefined;
      let swapped = false;
      const racing = wrapper(root, {
        rename: async (from, to) => {
          await root.rename(from, to);
          if (!swapped && String(from).endsWith(phase === 'install' ? '/next' : '/before')) linked = String(to);
        },
        lstat: async path => {
          const stat = await root.lstat(path);
          if (stat !== undefined && String(path) === linked && !swapped) {
            swapped = true;
            // The stand-in linked leaf is replaced by an editor after classification, before cleanup.
            await root.remove(path);
            await source.create('standup', local);
            return { ...stat, kind: 'symlink' as const };
          }
          return stat;
        },
      });
      const store = new RootPluginInstallFolders(racing, sha256);
      await expect(
        phase === 'recover'
          ? store.recover()
          : store.replace('standup', await hashOf(original), files({ 'manifest.ts': 'new' })),
      ).rejects.toThrow();
      expect(await store.read('standup')).toEqual(local);
      expect(await source.read('.registry-stage/standup/before')).toMatchObject({ ok: true, files: original });
      await host.stop();
    },
  );

  test('placement is acknowledged before a failure to clean its stage', async () => {
    const { root, host } = await memoryRoot();
    const fault = wrapper(root, {
      remove: async (path, options) => {
        if (String(path).endsWith('/.registry-stage/standup')) throw new Error('cleanup failed');
        return await root.remove(path, options);
      },
    });
    const store = new RootPluginInstallFolders(fault, sha256);
    const next = files({ 'manifest.ts': 'restored registry source' });
    let placements = 0;
    await expect(
      store.replace('standup', undefined, next, () => {
        placements++;
      }),
    ).rejects.toThrow('cleanup failed');
    expect(placements).toBe(1);
    expect(await store.read('standup')).toEqual(next);
    await host.stop();
  });
  test.each(['capture', 'install', 'recover'])('refuses and repairs a late linked leaf during %s', async phase => {
    const { root, host } = await memoryRoot();
    const source = new RootSourceFolders(root);
    const original = files({ 'manifest.ts': 'original' });
    await source.create(phase === 'recover' ? '.registry-stage/standup/before' : 'standup', original);
    let linked: string | undefined;
    let swapped = false;
    let removed = false;
    const racing = wrapper(root, {
      rename: async (from, to) => {
        await root.rename(from, to);
        if (
          !swapped &&
          (phase === 'capture'
            ? String(to).endsWith('/before')
            : phase === 'install'
              ? String(from).endsWith('/next')
              : true)
        ) {
          swapped = true;
          linked = String(to);
        }
      },
      lstat: async path => {
        const stat = await root.lstat(path);
        return stat !== undefined && String(path) === linked ? { ...stat, kind: 'symlink' as const } : stat;
      },
      remove: async path => {
        if (String(path) === linked) {
          removed = true;
          linked = undefined;
        }
        await root.remove(path);
      },
    });
    const store = new RootPluginInstallFolders(racing, sha256);
    await expect(
      phase === 'recover'
        ? store.recover()
        : store.replace('standup', await hashOf(original), files({ 'manifest.ts': 'new' })),
    ).rejects.toThrow();
    expect(removed).toBe(true);
    expect(await store.read('standup')).toEqual(original);
    await host.stop();
  });
  test('a backup beside an unproven destination is retained instead of cleaned', async () => {
    const { root, host } = await memoryRoot();
    const source = new RootSourceFolders(root);
    await source.create('.registry-stage/standup/before', files({ 'manifest.ts': 'old' }));
    await source.create('standup', files({ 'manifest.ts': 'new local folder' }));
    await expect(new RootPluginInstallFolders(root, sha256).recover()).rejects.toThrow('backup was kept');
    expect((await source.read('.registry-stage/standup/before'))?.ok).toBe(true);
    await host.stop();
  });
  test('a save during capture is preserved and refuses the replacement', async () => {
    const { root, host } = await memoryRoot();
    const source = new RootSourceFolders(root);
    const original = files({ 'manifest.ts': 'original' });
    await source.create('standup', original);
    const saving = wrapper(root, {
      rename: async (from, to) => {
        await root.rename(from, to);
        if (String(to).endsWith('/before'))
          await root.writeText(fenced(root, '.registry-stage/standup/before/manifest.ts'), 'saved during capture');
      },
    });
    const store = new RootPluginInstallFolders(saving, sha256);
    await expect(store.replace('standup', await hashOf(original), files({ 'manifest.ts': 'new' }))).rejects.toThrow(
      'changed while it was captured',
    );
    expect(await store.read('standup')).toEqual(files({ 'manifest.ts': 'saved during capture' }));
    await host.stop();
  });
  test('a conflicting destination preserves the original backup through failure and recovery', async () => {
    const { root, host } = await memoryRoot();
    const source = new RootSourceFolders(root);
    const original = files({ 'manifest.ts': 'original' });
    await source.create('standup', original);
    const racing = wrapper(root, {
      rename: async (from, to) => {
        if (String(from).endsWith('/next')) {
          await source.create('standup', files({ 'mine.txt': 'new local folder' }));
          throw new Error('destination recreated');
        }
        await root.rename(from, to);
      },
    });
    const store = new RootPluginInstallFolders(racing, sha256);
    await expect(store.replace('standup', await hashOf(original), files({ 'manifest.ts': 'new' }))).rejects.toThrow();
    expect(await source.read('.registry-stage/standup/before')).toMatchObject({ ok: true, files: original });
    await expect(store.recover()).rejects.toThrow('backup');
    expect(await source.read('.registry-stage/standup/before')).toMatchObject({ ok: true, files: original });
    await host.stop();
  });
  test('recovery refuses a linked staged backup before moving or deleting anything', async () => {
    const { root, host } = await memoryRoot();
    await new RootSourceFolders(root).create('.registry-stage/standup/before', files({ 'manifest.ts': 'old' }));
    const linked = wrapper(root, {
      lstat: async path => {
        const stat = await root.lstat(path);
        return stat !== undefined && String(path).endsWith('/before') ? { ...stat, kind: 'symlink' as const } : stat;
      },
    });
    await expect(new RootPluginInstallFolders(linked, sha256).recover()).rejects.toThrow('plain');
    expect(await root.lstat(fenced(root, '.registry-stage/standup/before'))).toBeDefined();
    expect(await root.lstat(fenced(root, 'standup'))).toBeUndefined();
    await host.stop();
  });
  test('stages a whole folder, replaces it, enforces compare-and-swap, then removes it', async () => {
    const { root, host } = await memoryRoot();
    const store = new RootPluginInstallFolders(root, sha256);
    await store.recover();
    const one = files({ 'manifest.ts': 'first', 'daemon/index.ts': 'one' });
    const two = files({ 'manifest.ts': 'second', 'daemon/index.ts': 'two' });
    expect(await store.read('standup')).toBeUndefined();
    await store.replace('standup', undefined, one);
    expect(await store.read('standup')).toEqual(one);
    await expect(store.replace('standup', undefined, two)).rejects.toThrow('changed after review');
    await store.replace('standup', await hashOf(one), two);
    expect(await store.read('standup')).toEqual(two);
    await store.replace('standup', await hashOf(two), undefined);
    expect(await store.read('standup')).toBeUndefined();
    await host.stop();
  });
  test.each(['written-next', 'moved-before', 'moved-next'])(
    'recovers the %s crash point before the host reads plugin folders',
    async point => {
      const { root, host } = await memoryRoot();
      const source = new RootSourceFolders(root);
      const store = new RootPluginInstallFolders(root, sha256);
      const one = files({ 'manifest.ts': 'before' });
      const two = files({ 'manifest.ts': 'next' });
      await source.create('standup', one);
      await source.create('.registry-stage/standup/next', two);
      await root.writeText(fenced(root, '.registry-stage/standup/next-hash'), await hashOf(two));
      if (point !== 'written-next')
        await root.rename(fenced(root, 'standup'), fenced(root, '.registry-stage/standup/before'));
      if (point === 'moved-next')
        await root.rename(fenced(root, '.registry-stage/standup/next'), fenced(root, 'standup'));
      await store.recover();
      expect(await store.read('standup')).toEqual(point === 'moved-next' ? two : one);
      expect(await root.lstat(fenced(root, '.registry-stage/standup'))).toBeUndefined();
      expect((await source.ids()).filter(id => /^[a-z]/u.test(id))).toEqual(['standup']);
      await host.stop();
    },
  );
  test('a failed staged write or second rename preserves the exact original, including its generated listing', async () => {
    for (const phase of ['write', 'rename']) {
      const { root, host } = await memoryRoot();
      const source = new RootSourceFolders(root);
      const one = files({ 'manifest.ts': 'first', 'plugin.yaml': 'listing' });
      await source.create('standup', one);
      const fault = wrapper(
        root,
        phase === 'write'
          ? {
              publish: async () => {
                throw new Error('staging failed');
              },
            }
          : {
              rename: async (from, to) => {
                if (String(from).endsWith('/next')) throw new Error('rename failed');
                await root.rename(from, to);
              },
            },
      );
      const store = new RootPluginInstallFolders(fault, sha256);
      await expect(store.replace('standup', await hashOf(one), files({ 'manifest.ts': 'second' }))).rejects.toThrow(
        'failed',
      );
      expect(await store.read('standup')).toEqual(one);
      await host.stop();
    }
  });
  test('a save while staging is refused and kept', async () => {
    const { root, host } = await memoryRoot();
    const source = new RootSourceFolders(root);
    const before = files({ 'manifest.ts': 'first' });
    await source.create('standup', before);
    const fault = wrapper(root, {
      publish: async (...args) => {
        const result = await root.publish(...args);
        if (String(args[0]).includes('/next/')) await root.writeText(fenced(root, 'standup/manifest.ts'), 'edited');
        return result;
      },
    });
    const store = new RootPluginInstallFolders(fault, sha256);
    await expect(store.replace('standup', await hashOf(before), files({ 'manifest.ts': 'second' }))).rejects.toThrow(
      'while its replacement',
    );
    expect(new TextDecoder().decode((await store.read('standup'))!.get('manifest.ts'))).toBe('edited');
    await host.stop();
  });
  test('another plugin cannot open plugin-sources, and the root cannot link or move anything outside itself', async () => {
    await expect(memoryRoot('unrelated')).rejects.toThrow();
    const { root, host } = await memoryRoot();
    await root.writeText(fenced(root, 'standup/a.ts'), 'a');
    await expect(root.rename(fenced(root, 'standup/a.ts'), '/outside/a.ts' as never)).rejects.toThrow();
    await expect(
      root.linkTo(fenced(root, 'standup/link.ts'), { root, path: fenced(root, 'standup/a.ts') }),
    ).rejects.toThrow();
    await host.stop();
  });
  test('refuses a non-directory destination and named unsafe files without reading them', async () => {
    const { root, host } = await memoryRoot();
    await root.writeText(fenced(root, 'taken'), 'file');
    const store = new RootPluginInstallFolders(root, sha256);
    await expect(store.read('taken')).rejects.toThrow('not a plain plugin folder');
    await root.writeText(fenced(root, 'standup/a.ts'), 'file');
    const linked = wrapper(root, {
      entries: async path =>
        (await root.entries(path)).map(entry => (entry.name === 'a.ts' ? { ...entry, links: 2 } : entry)),
    });
    await expect(new RootPluginInstallFolders(linked, sha256).read('standup')).rejects.toThrow('a.ts');
    await root.makeDirectory(fenced(root, 'standup/node_modules'));
    await expect(store.read('standup')).rejects.toThrow('node_modules');
    await host.stop();
  });
  test('strict reads hold each file, refuse changed/unsupported descriptors and always close them', async () => {
    const { root, host } = await memoryRoot();
    await root.writeText(fenced(root, 'standup/a.ts'), 'a');
    const unsupported = wrapper(root, { openBytes: undefined });
    expect(await new RootSourceFolders(unsupported).read('standup', { strict: true })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('held'),
    });
    for (const phase of ['hardlink', 'renamed', 'grown']) {
      let closed = false;
      const fault = wrapper(root, {
        lstat: async path => {
          const value = await root.lstat(path);
          return value !== undefined && phase === 'hardlink' && String(path).endsWith('/a.ts')
            ? { ...value, links: 2 }
            : value;
        },
        openBytes: async path => {
          const held = (await root.openBytes!(path))!;
          return {
            ...held,
            identity: { ...held.identity, links: phase === 'hardlink' ? 2 : 1 },
            read: async (...args) => (phase === 'grown' ? new Uint8Array(1024 * 1024 + 1) : await held.read(...args)),
            stillNames: async () => phase !== 'renamed',
            close: async () => {
              closed = true;
              await held.close();
            },
          };
        },
      });
      expect(await new RootSourceFolders(fault).read('standup', { strict: true })).toMatchObject({ ok: false });
      expect(closed).toBe(true);
    }
    await host.stop();
  });
});

test('the shared folder reader lists, marks, reads and removes complete ordinary folders and names each refusal', async () => {
  const { root, host } = await memoryRoot();
  const source = new RootSourceFolders(root);
  expect(await source.ids()).toEqual([]);
  expect(await source.mark('missing')).toBeUndefined();
  expect(await source.read('missing')).toBeUndefined();
  expect(await source.create('standup', files({ 'manifest.ts': 'manifest', 'daemon/index.ts': 'code' }))).toBe(true);
  expect(await source.create('standup', files({ 'manifest.ts': 'again' }))).toBe(false);
  await source.writeGenerated('standup', 'plugin.yaml', 'generated');
  expect(await source.mark('standup')).toContain('manifest.ts:file:8:');
  expect((await source.read('standup'))?.ok).toBe(true);
  await root.makeDirectory(fenced(root, 'standup/node_modules'));
  expect((await source.read('standup'))?.ok).toBe(true);
  for (const mode of ['odd', 'link', 'count', 'large', 'total']) {
    const fake = wrapper(root, {
      entries: async () =>
        Array.from({ length: mode === 'count' ? 201 : mode === 'total' ? 9 : 1 }, (_, i) => ({
          name: mode === 'odd' ? 'bad\\path' : `file${i}.ts`,
          kind: mode === 'link' ? 'symlink' : 'file',
          size: mode === 'large' ? 1024 * 1024 + 1 : mode === 'total' ? 1024 * 1024 : 1,
          links: 1,
          mode: 0o600,
          modified: '2026-12-17T08:00:00.000Z' as never,
        })),
    });
    expect(await new RootSourceFolders(fake).read('standup')).toMatchObject({ ok: false });
  }
  await source.remove('standup');
  expect(await source.ids()).toEqual([]);
  await host.stop();
});

test('a taken staging name refuses without replacing the plugin', async () => {
  const { root, host } = await memoryRoot();
  const fault = wrapper(root, { publish: async () => ({ outcome: 'exists' }) });
  await expect(
    new RootPluginInstallFolders(fault, sha256).replace('standup', undefined, files({ 'manifest.ts': 'a' })),
  ).rejects.toThrow('staged plugin already exists');
  expect(await root.lstat(fenced(root, 'standup'))).toBeUndefined();
  await host.stop();
});

test('boot recovery waits in the same queue as an in-flight staged install', async () => {
  const { root, host } = await memoryRoot();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  let staged!: () => void;
  const arrived = new Promise<void>(resolve => {
    staged = resolve;
  });
  const fault = wrapper(root, {
    publish: async (...args) => {
      const result = await root.publish(...args);
      if (String(args[0]).includes('/next/')) {
        staged();
        await wait;
      }
      return result;
    },
  });
  const store = new RootPluginInstallFolders(fault, sha256);
  const installing = store.replace('standup', undefined, files({ 'manifest.ts': 'whole' }));
  await arrived;
  let recovered = false;
  const recovering = store.recover().then(() => {
    recovered = true;
  });
  await Promise.resolve();
  expect(recovered).toBe(false);
  release();
  await installing;
  await recovering;
  expect(await store.read('standup')).toEqual(files({ 'manifest.ts': 'whole' }));
  await host.stop();
});
