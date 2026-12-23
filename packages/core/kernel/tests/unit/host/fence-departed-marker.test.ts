import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs, type HostFs } from '../../../host/adapters/node-fs.ts';
import { departedStore } from '../../../host/fence-departed.ts';
import { forgetPrivateRemoved, openPrivateSaves, settlePrivateSaves } from '../../../host/fence-guard.ts';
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

/** A disk whose ledger can be neither read nor saved while `failing`; the marker still can. */
const failingLedger = (fs: HostFs, state: { failing: boolean }): HostFs => ({
  ...fs,
  openRead: async path => {
    if (state.failing && path.includes('/fence-departed/')) throw Object.assign(new Error('FAKE'), { code: 'EACCES' });
    return await fs.openRead(path);
  },
  writeAtomic: async (path, text, mode) => {
    if (state.failing && !path.endsWith('.dirty')) throw Object.assign(new Error('FAKE'), { code: 'EIO' });
    await fs.writeAtomic(path, text, mode);
  },
});

for (const [restart, birth] of [
  [true, 'unknown'],
  [true, 'the same'],
  [false, 'unknown'],
  [false, 'the same'],
] as const)
  test(`a sighting kept from a refused look never replaces a stricter entry, birth ${birth}, ${restart ? 'after a crash' : 'in the same process'}`, async () => {
    const w = await world();
    const birthNs = birth === 'unknown' ? 0n : (w.row.birthNs ?? 0n);
    const stricter: IndexedPlace = { ...w.row, birthNs, path: `${w.home}/state/holder/first-origin.json` };
    const seed = departedStore(w.fs, w.home);
    await seed.hold([{ ...w.row, key: '1:1', device: 1n, inode: 1n }], declarations);
    await seed.hold([stricter], declarations);
    const state = { failing: true };
    const store = departedStore(failingLedger(w.fs, state), w.home);
    await expect(store.hold([w.row], declarations)).rejects.toThrow();
    expect(await readFile(w.marker, 'utf8')).toContain(String(w.row.inode));
    state.failing = false;
    const after = await (restart ? departedStore(w.fs, w.home) : store).hold([], declarations);
    expect(after.departed.get(w.row.key)).toMatchObject({ birthNs, path: stricter.path });
    const again = await departedStore(w.fs, w.home).hold([], declarations);
    expect(again.departed.get(w.row.key)).toMatchObject({ birthNs, path: stricter.path });
  });

test('a reused inode number after a crash is the new file: its owner is not refused for the one that is gone', async () => {
  const w = await world();
  const gone: IndexedPlace = { ...w.row, birthNs: 5n, path: `${w.home}/state/gone/old.json` };
  const seed = departedStore(w.fs, w.home);
  await seed.hold([{ ...w.row, key: '1:1', device: 1n, inode: 1n }], declarations);
  await seed.hold([gone], declarations);
  const live: IndexedPlace = { ...w.row, birthNs: 9n };
  await expect(
    departedStore(failingLedger(w.fs, { failing: true }), w.home).hold([live], declarations),
  ).rejects.toThrow();
  for (let at = 0; at < 2; at += 1)
    expect((await departedStore(w.fs, w.home).hold([live], declarations)).departed.has(live.key)).toBe(false);
});

test('a marker grows with every refused look, and an entry that cannot be written never costs the others', async () => {
  const w = await world();
  const place = (inode: bigint, path = `state/holder/p${inode}`): IndexedPlace => ({
    ...w.row,
    key: `1:${inode}`,
    device: 1n,
    inode,
    path: `${w.home}/${path}`,
  });
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(1n)], declarations);
  await seed.hold([place(2n)], declarations);
  const store = departedStore(failingLedger(w.fs, { failing: true }), w.home);
  await expect(store.hold([place(1000n)], declarations)).rejects.toThrow();
  await expect(store.hold([place(2000n)], declarations)).rejects.toThrow();
  await expect(store.hold([place(3000n, 'x'.repeat(20_000))], declarations)).rejects.toThrow();
  // A start that meets the marker and then sees such an entry itself keeps every name the marker had.
  await expect(departedStore(w.fs, w.home).hold([place(4000n, 'y'.repeat(20_000))], declarations)).rejects.toThrow();
  const told: { sentence: string; limited: boolean }[] = [];
  const after = await departedStore(w.fs, w.home, (sentence, limited) => void told.push({ sentence, limited })).hold(
    [],
    declarations,
  );
  expect(['1:1000', '1:2000'].map(key => after.departed.has(key))).toEqual([true, true]);
  // The one entry no ledger can hold is named as a limit, in the log and on disk, never dropped in silence.
  expect(told).toEqual([{ sentence: expect.stringContaining('The limit:'), limited: true }]);
  expect(await readFile(`${w.home}/state/kernel/fence-departed.limit.txt`, 'utf8')).toContain('The limit:');
});

test('a marker with two names (a crash while it was being named) is read, not called damaged', async () => {
  const w = await world();
  await expect(
    departedStore(failingLedger(w.fs, { failing: true }), w.home).hold([w.row], declarations),
  ).rejects.toThrow();
  await w.fs.link(w.marker, `${w.marker}.FAKE.tmp`);
  await rename(w.file, `${w.home}/moved`);
  expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.has(w.row.key)).toBe(true);
});

test('a stop waits for saves queued while it waits, then none begins: a late look is refused and writes nothing', async () => {
  const w = await world();
  const gate = Promise.withResolvers<void>();
  let writes = 0;
  const disk: HostFs = {
    ...w.fs,
    writeAtomic: async (path, text, mode) => {
      writes += 1;
      await gate.promise;
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const store = departedStore(disk, w.home);
  const other = { ...w.row, key: '1:7', device: 1n, inode: 7n };
  const first = store.hold([w.row], declarations);
  const settled = store.settle();
  const second = store.hold([w.row, other], declarations);
  gate.resolve();
  await Promise.all([first, second, settled]);
  const before = writes;
  await expect(store.hold([{ ...other, key: '1:8', inode: 8n }], declarations)).rejects.toThrow('stopping');
  await expect(store.forget(w.id)).rejects.toThrow('stopping');
  expect(writes).toBe(before);
  expect(await w.fs.identity(w.marker)).toBeUndefined();
  store.reopen();
  expect((await store.hold([w.row], declarations)).departed.has('1:7')).toBe(true);
});

for (const existing of [false, true])
  test(`a start that could not read its marker leaves the limit on disk before it keeps anything, existing=${existing}`, async () => {
    const w = await world();
    const older = departedStore(failingLedger(w.fs, { failing: true }), w.home);
    if (existing) {
      await departedStore(w.fs, w.home).hold([{ ...w.row, key: '1:1', device: 1n, inode: 1n }], declarations);
      await departedStore(w.fs, w.home).hold([{ ...w.row, key: '1:2', device: 1n, inode: 2n }], declarations);
      await expect(older.hold([w.row], declarations)).rejects.toThrow();
    }
    const limit = `${w.home}/state/kernel/fence-departed.limit.txt`;
    const sides: boolean[] = [];
    const disk: HostFs = {
      ...w.fs,
      identity: async path => {
        if (path === w.marker) throw Object.assign(new Error('FAKE-lookup'), { code: 'EACCES' });
        return await w.fs.identity(path);
      },
      writeAtomic: async (path, text, mode) => {
        if (path.includes('.seen-')) sides.push((await w.fs.identity(limit)) !== undefined);
        await w.fs.writeAtomic(path, text, mode);
      },
    };
    await expect(
      departedStore(disk, w.home).hold([{ ...w.row, key: '1:9', device: 1n, inode: 9n }], declarations),
    ).rejects.toThrow();
    expect(sides).toEqual([true]);
    expect(await readFile(limit, 'utf8')).toContain('The limit:');
    // The marker it had to create says by itself that entries may be missing; one that was there is not touched.
    const limits: boolean[] = [];
    const after = await departedStore(w.fs, w.home, (_sentence, limited) => void limits.push(limited)).hold(
      [],
      declarations,
    );
    expect(limits).toEqual([!existing]);
    expect(after.departed.has('1:9')).toBe(true);
    expect(after.departed.has(w.row.key)).toBe(existing);
  });

test('a new path that cannot be written never costs the entry the marker already named', async () => {
  const w = await world();
  const all = ['state/holder/*'];
  await departedStore(w.fs, w.home).hold([{ ...w.row, key: '1:1', device: 1n, inode: 1n }], all);
  await departedStore(w.fs, w.home).hold([{ ...w.row, key: '1:2', device: 1n, inode: 2n }], all);
  await expect(departedStore(failingLedger(w.fs, { failing: true }), w.home).hold([w.row], all)).rejects.toThrow();
  const longer = { ...w.row, path: `${w.home}/state/holder/${'z'.repeat(20_000)}` };
  const failingData: HostFs = {
    ...w.fs,
    writeAtomic: async (path, text, mode) => {
      if (path !== w.marker) throw Object.assign(new Error('FAKE'), { code: 'EIO' });
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  await expect(departedStore(failingData, w.home).hold([longer], all)).rejects.toThrow();
  expect(await readFile(w.marker, 'utf8')).toContain('"unnamed":false');
  expect((await departedStore(w.fs, w.home).hold([], all)).departed.has(w.row.key)).toBe(true);
});

test('a look that first asks for its store during the shutdown gets one that saves nothing, until the next start', async () => {
  const w = await world();
  const real = await w.fs.realpath(w.home);
  await settlePrivateSaves(w.fs);
  await expect(forgetPrivateRemoved(w.fs, real, w.id)).rejects.toThrow('stopping');
  openPrivateSaves(w.fs, () => undefined);
  await forgetPrivateRemoved(w.fs, real, w.id);
});

test('a home an older build broke in its first save keeps the newest file under a reused number, also after a plain restart', async () => {
  const w = await world();
  const older: IndexedPlace = { ...w.row, birthNs: 10n };
  const newer: IndexedPlace = { ...w.row, birthNs: 11n };
  // The older build: killed in its first save (a marker, no ledger yet), then a start that refuses and keeps a side file.
  const blind: HostFs = {
    ...w.fs,
    identity: async path => {
      if (path === w.marker) throw Object.assign(new Error('FAKE-lookup'), { code: 'EACCES' });
      return await w.fs.identity(path);
    },
  };
  await expect(departedStore(blind, w.home).hold([older], declarations)).rejects.toThrow();
  await writeFile(w.marker, '{"format":1}', { mode: 0o600 });
  expect(await w.fs.identity(`${w.home}/state/kernel/fence-departed.json`)).toBeUndefined();
  // This build finishes it; the private file was written anew meanwhile and got the same number.
  await departedStore(w.fs, w.home).hold([newer], declarations);
  await rename(w.file, `${w.home}/moved`);
  for (let at = 0; at < 2; at += 1)
    expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.get(w.row.key)?.birthNs).toBe(11n);
});
