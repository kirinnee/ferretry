import { expect, test } from 'bun:test';
import { bootHost, realAdapters } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { keychainFinder } from '../../../../daemon/adapters/secrets/keychain-finder.ts';
import { KeyPlacement } from '../../../../daemon/lib/secrets/key-placement.ts';
import type { KeychainLookup } from '../../../../daemon/lib/secrets/key-source.ts';

test.each(['missing', 'unprovable', 'EACCES', 'EIO', 'ENOTDIR', 'dangling'] as const)(
  'production kernel binding keeps %s helpers distinct when choosing a new key placement',
  async mode => {
    const root = await mkdtemp(`${tmpdir()}/keychain-bind-`);
    const home = `${root}/home`;
    const helper = `${root}/gjs`;
    if (mode === 'dangling') await symlink(`${root}/missing`, helper);
    else await writeFile(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const adapters = realAdapters(home, () => {}, { binary: 'fy' });
    const candidate = (path: string) => path === '/usr/bin/security' || path.endsWith('/bin/gjs');
    const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
    let find: (() => Promise<KeychainLookup>) | undefined;
    let children = 0;
    const plugin = implementDaemon(
      definePlugin({
        id: 'binding-proof',
        title: 'Binding proof',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        permissions: { which: true },
      }),
      {
        build: ({ kernel }) => {
          find = keychainFinder({
            paths: kernel.paths,
            spawn: {
              run: async () => {
                children++;
                throw new Error('unproved helper must not run');
              },
            },
            daemonId: 'binding-proof',
          });
          return {};
        },
      },
    );
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [plugin],
      adapters: {
        ...adapters,
        homeLock: async () => ({ release: async () => {} }),
        fs: {
          ...adapters.fs,
          realpath: async path => {
            if (!candidate(path)) return await adapters.fs.realpath(path);
            if (path === '/usr/bin/security' || mode === 'missing') throw missing();
            if (mode === 'EACCES' || mode === 'EIO' || mode === 'ENOTDIR')
              throw Object.assign(new Error(mode), { code: mode });
            return await adapters.fs.realpath(helper);
          },
          identity: async path =>
            candidate(path)
              ? path === '/usr/bin/security' || mode === 'missing'
                ? undefined
                : await adapters.fs.identity(helper)
              : await adapters.fs.identity(path),
        },
      },
    });
    try {
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      if (find === undefined) throw new Error('plugin did not build');
      expect((await find()).kind).toBe(mode === 'missing' ? 'absent' : 'unavailable');
      let key: string | undefined;
      const placement = new KeyPlacement({
        files: {
          readText: async file => (file === 'key' ? key : undefined),
          writeText: async (_file, text) => {
            key = text;
          },
        },
        keychain: find,
      });
      if (mode === 'missing') {
        await placement.writeKey('new key');
        expect(key).toBe('new key');
      } else {
        await expect(placement.writeKey('new key')).rejects.toThrow("can't open");
        expect(key).toBeUndefined();
      }
      expect(children).toBe(0);
    } finally {
      if (outcome.kind === 'running') await outcome.host.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);
