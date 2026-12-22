/**
 * The registry's whole-folder writes, the shared no-follow folder reader and the import scanner, over the kernel's own
 * `plugin-sources` root (the test host's real roots port). Each fault is injected by wrapping one root call, never by
 * replacing the adapter under test. The unit tier proves the same rules; this tier is what the int coverage ledger
 * judges the three adapters by, so each adapter must reach every line here, inside one int group.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { RootPluginInstallFolders } from '../../daemon/adapters/registry-folders.ts';
import { fenced } from '../../daemon/adapters/roots.ts';
import { sourceImports } from '../../daemon/adapters/source-imports.ts';
import { RootSourceFolders } from '../../daemon/adapters/source-folders.ts';
import { files, hashOf, sha256 } from '../unit/support.ts';

const hosts: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});
const pluginSourcesRoot = async (): Promise<RootHandle> => {
  let root!: RootHandle;
  const manifest = definePlugin({
    id: 'plugin-host',
    title: 'plugin-host',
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
  hosts.push(host);
  const source = root;
  // The held-bytes handle a strict read needs, answered over the same root.
  return new Proxy(source, {
    get(target, key) {
      if (key !== 'openBytes') return Reflect.get(target, key);
      return async (path: Parameters<RootHandle['lstat']>[0]) => {
        const stat = await source.lstat(path);
        if (stat === undefined) return undefined;
        const bytes = await source.readBytes(path);
        return {
          identity: { ...stat, device: 1, inode: 1 } as never,
          birthNs: undefined,
          read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
          stat: async () => ({ size: bytes.length, mtimeMs: 0 }),
          stillNames: async () => true,
          close: async () => {},
        };
      };
    },
  });
};
const wrapper = (root: RootHandle, overrides: Partial<RootHandle>): RootHandle =>
  new Proxy(root, {
    get(target, key) {
      return key in overrides ? Reflect.get(overrides, key) : Reflect.get(target, key);
    },
  });

describe('whole-folder registry writes over the plugin-sources root', () => {
  test.each(['install', 'recover'])(
    'a local folder replacing an unsafe leaf during %s keeps it and the original backup',
    async phase => {
      const root = await pluginSourcesRoot();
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
    },
  );

  test('placement is acknowledged before a failure to clean its stage', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test.each(['capture', 'install', 'recover'])('refuses and repairs a late linked leaf during %s', async phase => {
    const root = await pluginSourcesRoot();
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
  });

  test('a backup beside an unproven destination is retained instead of cleaned', async () => {
    const root = await pluginSourcesRoot();
    const source = new RootSourceFolders(root);
    await source.create('.registry-stage/standup/before', files({ 'manifest.ts': 'old' }));
    await source.create('standup', files({ 'manifest.ts': 'new local folder' }));
    await expect(new RootPluginInstallFolders(root, sha256).recover()).rejects.toThrow('backup was kept');
    expect((await source.read('.registry-stage/standup/before'))?.ok).toBe(true);
  });

  test('a save during capture is preserved and refuses the replacement', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test('a conflicting destination preserves the original backup through failure and recovery', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test('recovery refuses a linked staged backup before moving or deleting anything', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test('stages a whole folder, replaces it, enforces compare-and-swap, then removes it', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test.each(['written-next', 'moved-before', 'moved-next'])(
    'recovers the %s crash point before the host reads plugin folders',
    async point => {
      const root = await pluginSourcesRoot();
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
    },
  );

  test.each(['write', 'rename'])(
    'a failed staged %s preserves the exact original, including its generated listing',
    async phase => {
      const root = await pluginSourcesRoot();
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
    },
  );

  test('a save while staging is refused and kept', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test('refuses a non-directory destination and named unsafe files without reading them', async () => {
    const root = await pluginSourcesRoot();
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
  });

  test('a taken staging name refuses without replacing the plugin', async () => {
    const root = await pluginSourcesRoot();
    const fault = wrapper(root, { publish: async () => ({ outcome: 'exists' }) });
    await expect(
      new RootPluginInstallFolders(fault, sha256).replace('standup', undefined, files({ 'manifest.ts': 'a' })),
    ).rejects.toThrow('staged plugin already exists');
    expect(await root.lstat(fenced(root, 'standup'))).toBeUndefined();
  });

  test('boot recovery waits in the same queue as an in-flight staged install', async () => {
    const root = await pluginSourcesRoot();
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
  });
});

describe('the strict folder reader over the plugin-sources root', () => {
  test('holds each file, refuses changed or unsupported descriptors and always closes them', async () => {
    const root = await pluginSourcesRoot();
    await root.writeText(fenced(root, 'standup/a.ts'), 'a');
    expect(await new RootSourceFolders(root).read('standup', { strict: true })).toMatchObject({ ok: true });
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
  });
});

describe('the import scanner', () => {
  test('reads import specifiers without evaluating, treats data files as data and refuses unreadable source', () => {
    expect(sourceImports('file.ts', "import value from '\\u006eot-carried';")).toEqual(['not-carried']);
    expect(sourceImports('view.tsx', 'export const View=()=> <span />')).toEqual([]);
    expect(sourceImports('settings.json', '{"name":"standup"}')).toEqual([]);
    expect(sourceImports('settings.toml', 'name = "standup"')).toEqual([]);
    // A json or toml file that is not data can still be code loaded with an explicit source loader.
    expect(sourceImports('code.json', "import value from 'carried'; export default value;")).toEqual(['carried']);
    expect(() => sourceImports('bad.ts', 'export import ???')).toThrow('imports could not be read');
  });
});
