import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs, type HostFs } from '../../../host/adapters/node-fs.ts';
import { departedStore } from '../../../host/fence-departed.ts';
import { identityKey, type IndexedPlace } from '../../../host/fence-index.ts';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { defineState } from '../../../contract/define.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';

const homes: string[] = [];
const declarations = ['state/holder/tokens.json'];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function world() {
  const home = await mkdtemp(`${tmpdir()}/pf2-marker-`);
  homes.push(home);
  const fs = nodeFs(() => crypto.randomUUID());
  const file = `${home}/state/holder/tokens.json`;
  await mkdir(`${home}/state/holder`, { recursive: true, mode: 0o700 });
  await writeFile(file, 'FAKE-private');
  const id = await fs.identity(file);
  if (id === undefined) throw new Error('missing fixture');
  const row: IndexedPlace = { ...id, key: identityKey(id), path: file };
  return { home, fs, file, id, row, marker: `${home}/state/kernel/fence-departed.dirty` };
}
for (const existing of [false, true])
  test(`startup marker lookup error persists sightings and refuses until a restart can read it, existing=${existing}`, async () => {
    const w = await world();
    await mkdir(`${w.home}/state/kernel`, { recursive: true, mode: 0o700 });
    if (existing) await writeFile(w.marker, 'FAKE-unfinished-epoch', { mode: 0o600 });
    let failing = true;
    const disk: HostFs = {
      ...w.fs,
      identity: async path => {
        if (failing && path === w.marker) throw Object.assign(new Error('FAKE-lookup'), { code: 'EACCES' });
        return await w.fs.identity(path);
      },
    };
    const store = departedStore(disk, w.home);
    await expect(store.hold([w.row], declarations)).rejects.toThrow();
    const sides = (await readdir(`${w.home}/state/kernel/fence-departed`)).filter(n => n.includes('.seen-'));
    expect(sides.length).toBe(1);
    expect(await readFile(`${w.home}/state/kernel/fence-departed/${sides[0]}`, 'utf8')).toContain(String(w.row.inode));
    expect((await w.fs.identity(w.marker))?.mode).toBe(0o600);
    if (existing) expect(await readFile(w.marker, 'utf8')).toBe('FAKE-unfinished-epoch');
    await rename(w.file, `${w.home}/moved`);
    failing = false;
    await expect(store.hold([], declarations)).rejects.toThrow('Unfinished save');
    // A marker that reads now but is damaged still refuses; the one this process wrote itself is finished by the restart.
    if (existing) await expect(departedStore(w.fs, w.home).hold([], declarations)).rejects.toThrow('Unfinished save');
    // Simulate trusted-history inspection: the emergency side holds the exact moved identity independently.
    if (existing) await rm(w.marker);
    expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.has(w.row.key)).toBe(true);
  });
for (const removal of ['kernel deletion', 'unlink witness', 'path-only move'])
  test(`${removal} saves never arm the new-sighting marker, even when maintenance fails`, async () => {
    const w = await world();
    let maintaining = false,
      markers = 0;
    const disk: HostFs = {
      ...w.fs,
      writeAtomic: async (path, text, mode) => {
        if (maintaining && path === w.marker) markers += 1;
        if (maintaining && path.includes('/fence-departed/'))
          throw Object.assign(new Error('FAKE-maintenance'), { code: 'EIO' });
        await w.fs.writeAtomic(path, text, mode);
      },
      writeNew: async (path, text, mode) => {
        if (maintaining && path === w.marker) markers += 1;
        return await w.fs.writeNew(path, text, mode);
      },
    };
    const store = departedStore(disk, w.home);
    await store.hold([w.row], declarations);
    maintaining = true;
    if (removal === 'path-only move') {
      await rename(w.file, `${w.file}-moved`);
      await expect(store.hold([{ ...w.row, path: `${w.file}-moved` }], ['state/holder/*'])).rejects.toThrow();
    } else {
      await rm(w.file);
      if (removal === 'kernel deletion') await expect(store.forget({ ...w.id, links: 0 })).rejects.toThrow();
      else await expect(store.hold([], declarations)).rejects.toThrow();
    }
    expect(markers).toBe(0);
    expect(await w.fs.identity(w.marker)).toBeUndefined();
    // Stale history is conservative and does not require recovering unknown observations after a restart.
    expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.has(w.row.key)).toBe(true);
  });

test('a failed data save with a durable marker says restore storage in process, never restore a backup', async () => {
  const w = await world();
  const disk: HostFs = {
    ...w.fs,
    writeAtomic: async (path, text, mode) => {
      if (path !== w.marker) throw Object.assign(new Error('FAKE-data'), { code: 'EIO' });
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const failure = await departedStore(disk, w.home)
    .hold([w.row], declarations)
    .catch(error => error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain('Restore storage before restarting');
  expect((failure as Error).message).not.toContain('backup');
});

test('host stop waits for an in-flight private save before releasing its lock; routine restart stays clean', async () => {
  const w = await world();
  const real = realAdapters(w.home, () => undefined, { binary: 'fy' });
  let blocked = false,
    lockReleased = false,
    stopped = false;
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    onStop = Promise.withResolvers<void>();
  const disk: HostFs = {
    ...real.fs,
    writeAtomic: async (path, text, mode) => {
      if (blocked && path.endsWith('/fence-departed.json')) {
        entered.resolve();
        await release.promise;
      }
      await real.fs.writeAtomic(path, text, mode);
    },
  };
  const tokens = defineState({ name: 'tokens', path: 'tokens.json', store: 'json', format: 1 });
  // A public synthetic state file becomes private only through this fixture declaration.
  await rm(`${w.home}/state`, { recursive: true });
  const manifest = definePlugin({
    id: 'holder',
    title: 'Holder',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    data: { state: [tokens] },
    privacy: { private: ['tokens.json'] },
  });
  const boot = await bootHost({
    home: w.home,
    version: '5.0.0',
    enabled: () => true,
    adapters: {
      ...real,
      fs: disk,
      homeLock: async () => ({
        release: async () => {
          lockReleased = true;
        },
      }),
    },
    implementations: [
      implementDaemon(manifest, {
        build: ctx => {
          ctx.kernel.lifecycle.onStop(() => {
            onStop.resolve();
          });
          return {};
        },
      }),
    ],
  });
  if (boot.kind !== 'running') throw new Error(boot.sentence);
  blocked = true;
  const state = boot.host.plugins.get('holder')?.state;
  if (state === undefined) throw new Error('missing fixture state');
  const writing = state.port.write(tokens, { value: 'FAKE-private' });
  await entered.promise;
  const stopping = boot.host.stop().then(() => {
    stopped = true;
  });
  await onStop.promise;
  try {
    for (let at = 0; at < 20; at += 1) await Promise.resolve();
    expect(lockReleased).toBe(false);
    expect(stopped).toBe(false);
  } finally {
    release.resolve();
    await writing;
    await stopping;
  }
  expect(lockReleased).toBe(true);
  expect(await w.fs.identity(w.marker)).toBeUndefined();
  await expect(departedStore(w.fs, w.home).hold([], declarations)).resolves.toBeDefined();
}, 20_000);
