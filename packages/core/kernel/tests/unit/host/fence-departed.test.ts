import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { nodeFs, type FileIdentity, type HostFs } from '../../../host/adapters/node-fs.ts';
import { departedStore } from '../../../host/fence-departed.ts';
import { privateGuardLookedAtNow, privateGuardOf } from '../../../host/fence-guard.ts';
import { identityKey, privateIndexOf, type IndexedPlace } from '../../../host/fence-index.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';

const boxes: string[] = [];
const declarations = ['state/ferrets/sessions/*/environment.json'];
const checkpoint = (places: readonly (readonly string[])[], closed: readonly string[] = []): string =>
  JSON.stringify({
    format: 1,
    places,
    closed,
    checksum: createHash('sha256').update(JSON.stringify({ places, closed })).digest('hex'),
  });
afterEach(async () => {
  for (const box of boxes.splice(0)) await rm(box, { recursive: true, force: true });
});

for (const fault of ['EACCES', 'corrupt checkpoint'])
  test(`${fault}: repeated refused opens add one side shard per bucket and recovery folds them`, async () => {
    const w = await world();
    await w.read(w.make());
    for (let at = 2; at < 35; at += 1) {
      const source = `${w.home}/state/ferrets/sessions/s${at}`;
      await mkdir(source);
      await writeFile(`${source}/environment.json`, 'FAKE-private');
    }
    await privateGuardLookedAtNow(w.fs, w.home, w.base, declarations, 5000);
    const trusted = await readFile(w.ledger, 'utf8');
    if (fault === 'corrupt checkpoint') await writeFile(w.ledger, 'FAKE-corrupt-checkpoint');
    let failing = true,
      writes = 0;
    const disk: HostFs = {
      ...w.fs,
      writeAtomic: async (path, text, mode) => {
        writes += 1;
        await w.fs.writeAtomic(path, text, mode);
      },
      openRead: async path => {
        if (failing && fault === 'EACCES' && path.includes('/fence-departed/'))
          throw Object.assign(new Error('FAKE-access'), { code: 'EACCES' });
        return await w.fs.openRead(path);
      },
    };
    const root = w.make(disk);
    const shards = `${w.home}/state/kernel/fence-departed`;
    const seen = async () => (await readdir(shards)).filter(name => name.includes('.seen-'));
    for (let at = 0; at < 10; at += 1) await expect(w.read(root)).rejects.toBeInstanceOf(RootError);
    const first = await seen();
    const buckets = new Set(first.map(name => name.split('.seen-')[0]));
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThanOrEqual(buckets.size);
    const firstWrites = writes;
    for (let at = 10; at < 60; at += 1) await expect(w.read(root)).rejects.toBeInstanceOf(RootError);
    expect(await seen()).toEqual(first);
    expect(writes).toBe(firstWrites);
    failing = false;
    if (fault === 'corrupt checkpoint') await writeFile(w.ledger, trusted);
    expect(await w.read(root)).toBe('FAKE-public');
    expect(await seen()).toEqual([]);
    expect(await w.read(w.make(nodeFs(() => crypto.randomUUID())))).toBe('FAKE-public');
  }, 120_000);

async function world() {
  // The home lives in a folder of its own: every root read lists the home's PARENT to find its `-before-` siblings, so
  // a home made straight in a shared /tmp would make each read cost as much as /tmp has entries (226k on a busy box).
  const box = await mkdtemp(`${tmpdir()}/pf2-ledger-`);
  boxes.push(box);
  const home = `${box}/home`;
  await mkdir(home);
  const base = `${home}/state/codex/agent-homes/f1`;
  const source = `${home}/state/ferrets/sessions/s1`;
  for (const folder of [base, source]) await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(`${base}/control.txt`, 'FAKE-public');
  await writeFile(`${source}/environment.json`, 'FAKE-private', { mode: 0o600 });
  const fs = nodeFs(() => crypto.randomUUID());
  const ledger = `${home}/state/kernel/fence-departed.json`;
  const make = (disk: HostFs = fs, files = declarations, failed: (error: Error) => void = () => undefined) =>
    rootsPortFor(disk, { home, plugin: 'codex', worktrees: `${home}-worktrees` }, ['agent-homes'], () => undefined, {
      privateFiles: files,
      privateRecheckMs: 5000,
      privateReport: { failed, looked: () => undefined },
    }).root('agent-homes', { subfolder: 'f1' });
  const read = async (root: ReturnType<typeof make>, name = 'control.txt') => {
    const at = root.resolve(name);
    if (!at.ok) throw new Error(at.error);
    return await root.readText(at.value);
  };
  return { home, base, source, fs, ledger, make, read };
}

const place = (
  home: string,
  inode: bigint,
  birthNs = 1n,
  path = `state/ferrets/sessions/s${inode}/environment.json`,
): IndexedPlace => ({ key: `1:${inode}`, device: 1n, inode, birthNs, path: `${home}/${path}` });

for (const loaded of [false, true])
  test(`read AND write failure retains observations with prior load=${loaded}; a restart takes them from the marker`, async () => {
    const w = await world();
    const seed = departedStore(w.fs, w.home);
    await seed.hold([place(w.home, 1n)], declarations);
    await seed.hold([place(w.home, 2n)], declarations);
    let failing = false;
    const disk: HostFs = {
      ...w.fs,
      openRead: async path => {
        if (failing && path.includes('/fence-departed/'))
          throw Object.assign(new Error('FAKE-read-fault'), { code: 'EACCES' });
        return await w.fs.openRead(path);
      },
      writeAtomic: async (path, text, mode) => {
        if (failing && !path.endsWith('/fence-departed.dirty'))
          throw Object.assign(new Error('FAKE-write-fault'), { code: 'EACCES' });
        await w.fs.writeAtomic(path, text, mode);
      },
    };
    const store = departedStore(disk, w.home);
    if (loaded) await store.hold([], declarations);
    const file = `${w.source}/environment.json`;
    const id = await w.fs.identity(file);
    if (id === undefined) throw new Error('missing fixture');
    const row = { ...id, key: identityKey(id), path: file };
    failing = true;
    await expect(store.hold([row], declarations)).rejects.toThrow('all fenced file reads');
    const marker = `${w.home}/state/kernel/fence-departed.dirty`;
    expect((await w.fs.identity(marker))?.mode).toBe(0o600);
    await rename(file, `${w.base}/moved`);
    await expect(store.hold([], declarations)).rejects.toThrow();
    // Simulated crash on a damaged marker: neither a healthy disk nor a declaration-only scan may erase missing sightings.
    const named = await readFile(marker, 'utf8');
    await writeFile(marker, named.slice(0, -9));
    const restarted = departedStore(
      nodeFs(() => crypto.randomUUID()),
      w.home,
    );
    for (let at = 0; at < 3; at += 1) await expect(restarted.hold([], declarations)).rejects.toThrow('Unfinished save');
    const failures: string[] = [];
    await expect(
      w.read(
        w.make(
          nodeFs(() => crypto.randomUUID()),
          declarations,
          error => failures.push(error.message),
        ),
        'moved',
      ),
    ).rejects.toBeInstanceOf(RootError);
    expect(failures.join()).toContain('state/kernel/fence-departed.dirty');
    expect(failures.join()).toContain('public work/project files');
    expect(failures.join()).toContain('quarantine all old served trees');
    expect(failures.join()).toContain('Only after that recovery remove');
    await expect(restarted.hold([], declarations)).rejects.toThrow('quarantine all old served trees');
    expect(await w.fs.identity(marker)).toBeDefined();
    // The whole marker names the sighting, so a start after the crash finishes the save itself (on a copy of the home).
    await writeFile(marker, named);
    const copy = `${w.home}-copy`;
    await cp(`${w.home}/state/kernel`, `${copy}/state/kernel`, { recursive: true });
    const told: string[] = [];
    const recovered = departedStore(w.fs, copy, sentence => void told.push(sentence));
    expect((await recovered.hold([], declarations)).departed.has(row.key)).toBe(true);
    expect(told.join()).toContain('none is lost');
    expect(await w.fs.identity(`${copy}/state/kernel/fence-departed.dirty`)).toBeUndefined();
    await rm(copy, { recursive: true, force: true });
    // The original process still has the exact sightings and can recover by fully saving their union.
    failing = false;
    expect((await store.hold([], declarations)).departed.has(row.key)).toBe(true);
    expect(await w.fs.identity(marker)).toBeUndefined();
    const healthy = nodeFs(() => crypto.randomUUID());
    await expect(w.read(w.make(healthy), 'moved')).rejects.toBeInstanceOf(RootError);
    expect(await w.read(w.make(healthy))).toBe('FAKE-public');
  });

test('a total marker-write fault reports the restart gap and retains sightings for in-process recovery', async () => {
  const w = await world();
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(w.home, 1n)], declarations);
  await seed.hold([place(w.home, 2n)], declarations);
  let failing = true;
  const disk: HostFs = {
    ...w.fs,
    openRead: async path => {
      if (failing && path.includes('/fence-departed/')) throw Object.assign(new Error('FAKE'), { code: 'EACCES' });
      return await w.fs.openRead(path);
    },
    writeAtomic: async (path, text, mode) => {
      if (failing) throw Object.assign(new Error('FAKE'), { code: 'EIO' });
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const store = departedStore(disk, w.home);
  const row = place(w.home, 3n);
  await expect(store.hold([row], declarations)).rejects.toThrow('total write fault followed by restart');
  await expect(store.hold([], declarations)).rejects.toThrow('retained only in memory');
  const failures: string[] = [];
  await expect(w.read(w.make(disk, declarations, error => failures.push(error.message)))).rejects.toBeInstanceOf(
    RootError,
  );
  expect(failures.join()).toContain('total write fault followed by restart');
  expect(failures.join()).toContain('check ownership and permissions');
  failing = false;
  expect((await store.hold([], declarations)).departed.has(row.key)).toBe(true);
  expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.has(row.key)).toBe(true);
});

test('a shard disappearing between list and identity is skipped without poisoning its bucket', async () => {
  const w = await world();
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(w.home, 1n)], declarations);
  await seed.hold([place(w.home, 2n)], declarations);
  let vanished = false;
  const disk: HostFs = {
    ...w.fs,
    identity: async path => {
      if (path.endsWith('/fence-departed/1-0.json')) {
        vanished = true;
        await rm(path);
        return undefined;
      }
      return await w.fs.identity(path);
    },
  };
  const store = departedStore(disk, w.home);
  expect((await store.hold([], declarations)).departed.has('1:63')).toBe(false);
  expect(vanished).toBe(true);
});

test('new sightings coalesce in one bounded side file and conflicting birth times survive folding', async () => {
  const w = await world();
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(w.home, 1n)], declarations);
  await seed.hold([place(w.home, 2n)], declarations);
  let failing = true;
  const disk: HostFs = {
    ...w.fs,
    openRead: async path => {
      if (failing && path.includes('/fence-departed/')) throw Object.assign(new Error('FAKE'), { code: 'EACCES' });
      return await w.fs.openRead(path);
    },
  };
  const store = departedStore(disk, w.home);
  for (let inode = 3n; inode < 64n; inode += 1n)
    await expect(store.hold([place(w.home, inode)], declarations)).rejects.toThrow();
  await expect(store.hold([place(w.home, 3n, 2n)], declarations)).rejects.toThrow();
  const unknown = { ...place(w.home, 4n), birthNs: 0n };
  await expect(store.hold([unknown], declarations)).rejects.toThrow();
  const shards = `${w.home}/state/kernel/fence-departed`;
  const sides = (await readdir(shards)).filter(name => name.includes('.seen-'));
  expect(sides.length).toBe(1);
  const page = JSON.parse(await readFile(`${shards}/${sides[0]}`, 'utf8'));
  expect(page.places.length).toBe(61);
  expect(page.places.length + page.removed.length).toBeLessThanOrEqual(64);
  expect(page.checksum).toBe(
    createHash('sha256')
      .update(JSON.stringify({ places: page.places, removed: page.removed }))
      .digest('hex'),
  );
  failing = false;
  const recovered = await store.hold([], declarations);
  for (let inode = 3n; inode < 64n; inode += 1n) expect(recovered.departed.has(`1:${inode}`)).toBe(true);
  expect(recovered.departed.get('1:3')?.birthNs).toBe(0n);
  expect(recovered.departed.get('1:4')?.birthNs).toBe(0n);
  expect((await readdir(shards)).filter(name => name.includes('.seen-'))).toEqual([]);
  expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.get('1:3')?.birthNs).toBe(0n);
});

test('an unreadable startup marker is never overwritten or cleared by an emergency save', async () => {
  const w = await world();
  await w.read(w.make());
  const marker = `${w.home}/state/kernel/fence-departed.dirty`;
  await writeFile(marker, 'FAKE-unfinished-epoch', { mode: 0o600 });
  let failing = true,
    writes = 0;
  const disk: HostFs = {
    ...w.fs,
    identity: async path => {
      if (failing && path === marker) throw Object.assign(new Error('FAKE'), { code: 'EACCES' });
      return await w.fs.identity(path);
    },
    writeAtomic: async (path, text, mode) => {
      writes += 1;
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const store = departedStore(disk, w.home);
  await expect(store.hold([place(w.home, 3n)], declarations)).rejects.toThrow();
  expect(writes).toBeGreaterThan(0);
  failing = false;
  await expect(store.hold([], declarations)).rejects.toThrow('Unfinished save');
  expect(await readFile(marker, 'utf8')).toBe('FAKE-unfinished-epoch');
});

test('the dirty marker is flushed before new history and absent after clean saves and ordinary restarts', async () => {
  const w = await world();
  const marker = `${w.home}/state/kernel/fence-departed.dirty`;
  const events: string[] = [];
  const disk: HostFs = {
    ...w.fs,
    writeAtomic: async (path, text, mode) => {
      events.push(path === marker ? 'marker' : 'data');
      await w.fs.writeAtomic(path, text, mode);
    },
    openDirectory: async path => {
      const folder = await w.fs.openDirectory(path);
      return {
        ...folder,
        sync: async () => {
          events.push('sync');
          await folder.sync();
        },
      };
    },
    unlink: async path => {
      if (path === marker) events.push('clean');
      await w.fs.unlink(path);
    },
  };
  const store = departedStore(disk, w.home);
  const row = place(w.home, 3n);
  await store.hold([row], declarations);
  expect(events.indexOf('marker')).toBeLessThan(events.indexOf('data'));
  expect(events.slice(events.indexOf('marker') + 1, events.indexOf('data'))).toContain('sync');
  expect(events.slice(events.indexOf('data') + 1, events.indexOf('clean'))).toContain('sync');
  expect(events.at(-1)).toBe('sync');
  expect(await w.fs.identity(marker)).toBeUndefined();
  events.length = 0;
  await store.hold([row], declarations);
  expect(events).toEqual([]);
  expect((await departedStore(w.fs, w.home).hold([], declarations)).departed.has(row.key)).toBe(true);
  expect(await w.fs.identity(marker)).toBeUndefined();
});

test('a failed marker-removal flush rearms the marker before the next failed save', async () => {
  const w = await world();
  const marker = `${w.home}/state/kernel/fence-departed.dirty`;
  let phase = 1,
    removed = false;
  const disk: HostFs = {
    ...w.fs,
    openDirectory: async path => {
      const folder = await w.fs.openDirectory(path);
      return {
        ...folder,
        sync: async () => {
          if (phase === 1 && removed) throw Object.assign(new Error('FAKE-clean-sync'), { code: 'EIO' });
          await folder.sync();
        },
      };
    },
    unlink: async path => {
      await w.fs.unlink(path);
      if (path === marker) removed = true;
    },
    writeAtomic: async (path, text, mode) => {
      if (phase === 2 && path !== marker) throw Object.assign(new Error('FAKE-data-save'), { code: 'EIO' });
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const store = departedStore(disk, w.home);
  await expect(store.hold([place(w.home, 1n)], declarations)).rejects.toThrow();
  phase = 2;
  await expect(store.hold([place(w.home, 2n)], declarations)).rejects.toThrow();
  expect(await w.fs.identity(marker)).toBeDefined();
  expect(await readFile(marker, 'utf8')).toContain('"2"');
  phase = 3;
  const recovered = await store.hold([], declarations);
  expect(recovered.departed.has('1:1')).toBe(true);
  expect(recovered.departed.has('1:2')).toBe(true);
  expect(await w.fs.identity(marker)).toBeUndefined();
});

for (const [soft, ceiling] of [
  [64, 8],
  [1024, 128],
  [8192, 256],
  [0, 0],
  [undefined, 8],
] as const)
  test(`witnesses use at most one eighth of the soft limit ${String(soft)}, capped at 256`, async () => {
    const w = await world();
    const rows: IndexedPlace[] = [];
    for (let at = 0; at < ceiling + 3; at += 1) {
      const path = `${w.source}/private-${at}`;
      await writeFile(path, 'FAKE-descriptor-budget');
      const id = await w.fs.identity(path);
      if (id === undefined) throw new Error('missing fixture');
      rows.push({ ...id, key: identityKey(id), path });
    }
    let held = 0,
      peak = 0,
      looks = 0;
    const disk: HostFs = {
      ...w.fs,
      descriptorLimit: async () => {
        looks += 1;
        return soft;
      },
      openRead: async path => {
        const file = await w.fs.openRead(path);
        if (!path.startsWith(`${w.source}/private-`)) return file;
        held += 1;
        peak = Math.max(peak, held);
        return {
          ...file,
          close: async () => {
            held -= 1;
            await file.close();
          },
        };
      },
    };
    const store = departedStore(disk, w.home);
    await store.hold(rows, declarations);
    expect(peak).toBe(ceiling);
    expect(held).toBeLessThanOrEqual(ceiling);
    expect((await store.hold([], declarations)).departed.size).toBe(rows.length);
    expect(looks).toBe(1);
  });

test('25 atomic private-file rewrites leave bounded history and bounded writes', async () => {
  const w = await world();
  let writes = 0,
    largest = 0;
  const disk: HostFs = {
    ...w.fs,
    writeAtomic: async (path, text, mode) => {
      writes += 1;
      largest = Math.max(largest, Buffer.byteLength(text));
      await w.fs.writeAtomic(path, text, mode);
    },
  };
  const store = departedStore(disk, w.home);
  const file = `${w.source}/environment.json`;
  const current = async (): Promise<IndexedPlace> => {
    const id = await w.fs.identity(file);
    if (id === undefined) throw new Error('missing fixture');
    return { ...id, key: identityKey(id), path: file };
  };
  for (let at = 0; at <= 25; at += 1) {
    await w.fs.writeAtomic(file, `FAKE-rewrite-${at}`, 0o600);
    const before = writes;
    expect((await store.hold([await current()], declarations)).departed.size).toBe(0);
    // Inodes may cross the checkpoint bucket: one marker plus the old and new bounded shards.
    expect(writes - before).toBeLessThanOrEqual(3);
  }
  const restarted = await departedStore(
    nodeFs(() => 'restart'),
    w.home,
  ).hold([], declarations);
  expect(restarted.departed.size).toBe(1);
  expect(restarted.closed.size).toBe(0);
  expect((await readdir(`${w.home}/state/kernel`)).length).toBeLessThan(5);
  expect((await readdir(`${w.home}/state/kernel/fence-departed`)).length).toBeLessThanOrEqual(2);
  expect(writes).toBeLessThanOrEqual(26 * 3);
  expect(largest).toBeLessThan(16 * 1024);
});

test('descriptor pressure releases witnesses without forgetting private identities or starving public reads', async () => {
  const w = await world();
  const rows: IndexedPlace[] = [];
  for (let at = 0; at < 8; at += 1) {
    const path = `${w.source}/private-${at}`;
    await writeFile(path, 'FAKE-fd-pressure');
    const id = await w.fs.identity(path);
    if (id === undefined) throw new Error('missing fixture');
    rows.push({ ...id, key: identityKey(id), path });
  }
  let held = 0,
    released = 0,
    pressure = 0;
  const disk: HostFs = {
    ...w.fs,
    openRead: async path => {
      if (!path.startsWith(`${w.source}/private-`)) return await w.fs.openRead(path);
      if (held >= 4) {
        pressure += 1;
        throw Object.assign(new Error('FAKE-descriptor-pressure'), { code: 'EMFILE' });
      }
      const file = await w.fs.openRead(path);
      held += 1;
      return {
        ...file,
        close: async () => {
          held -= 1;
          released += 1;
          await file.close();
        },
      };
    },
  };
  const store = departedStore(disk, w.home);
  await store.hold(rows, declarations);
  expect(pressure).toBe(1);
  expect(released).toBeGreaterThan(0);
  expect(held).toBeLessThan(4);
  expect((await store.hold([], declarations)).departed.size).toBe(rows.length);
  const restarted = await departedStore(
    nodeFs(() => 'restart'),
    w.home,
  ).hold([], declarations);
  for (const row of rows) expect(restarted.departed.has(row.key)).toBe(true);
  expect(await w.read(w.make(disk))).toBe('FAKE-public');
});

test('overflow retains every moved identity and serves public agent-home files across restart', async () => {
  const w = await world();
  const sources = [w.source, `${w.source}-two`, `${w.source}-three`];
  for (const source of sources.slice(1)) {
    await mkdir(source, { mode: 0o700 });
    await writeFile(`${source}/environment.json`, 'FAKE-private-overflow', { mode: 0o600 });
  }
  const id = await w.fs.identity(`${w.source}/environment.json`);
  if (id === undefined) throw new Error('missing fixture');
  const rows = Array.from({ length: 65_536 }, (_, at) => [
    String(id.device),
    String(1_000_000_000_000n + BigInt(at)),
    '1',
    `state/old/p${at}`,
  ]);
  await mkdir(`${w.home}/state/kernel`, { mode: 0o700 });
  await writeFile(w.ledger, checkpoint(rows), { mode: 0o600 });
  expect(await w.read(w.make())).toBe('FAKE-public');
  for (const [at, source] of sources.entries()) {
    await rename(source, `${w.base}/moved-${at}`);
    await expect(w.read(w.make(), `moved-${at}/environment.json`)).rejects.toBeInstanceOf(RootError);
  }
  await privateGuardLookedAtNow(w.fs, w.home, w.base, declarations, 5000);
  for (let at = 0; at < sources.length; at += 1)
    await expect(w.read(w.make(), `moved-${at}/environment.json`)).rejects.toBeInstanceOf(RootError);
  expect(await w.read(w.make())).toBe('FAKE-public');
  const disk = nodeFs(() => 'restart');
  for (let at = 0; at < sources.length; at += 1)
    await expect(w.read(w.make(disk), `moved-${at}/environment.json`)).rejects.toBeInstanceOf(RootError);
  expect(await w.read(w.make(disk))).toBe('FAKE-public');
  const history = await departedStore(disk, w.home).hold([], declarations);
  expect(history.departed.size).toBeGreaterThan(65_536);
  expect(history.departed.has(identityKey(id))).toBe(true);
  expect(history.closed.size).toBe(0);
});

test('ledger persists identities and relative paths only, in a 0600 file and 0700 folder', async () => {
  const w = await world(),
    store = departedStore(w.fs, w.home),
    row = place(w.home, 10n);
  await store.hold([row], declarations);
  const saved = await readFile(w.ledger, 'utf8');
  expect(saved).not.toContain(w.home);
  expect(saved).not.toContain('FAKE-private');
  expect((await w.fs.identity(w.ledger))?.mode).toBe(0o600);
  expect((await w.fs.identity(`${w.home}/state/kernel`))?.mode).toBe(0o700);
  expect(
    (
      await departedStore(
        nodeFs(() => 'restart'),
        w.home,
      ).hold([], declarations)
    ).departed.get(row.key),
  ).toEqual(row);
});

test('restart directly after a move retains the identities recorded while they were live', async () => {
  const w = await world();
  await w.read(w.make());
  await rename(w.source, `${w.base}/moved`);
  await expect(w.read(w.make(nodeFs(() => 'restart')), 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
});

test('an unlink proof removes a checkpoint identity durably without rewriting the checkpoint', async () => {
  const w = await world();
  const file = `${w.source}/environment.json`;
  const id = await w.fs.identity(file);
  if (id === undefined) throw new Error('missing fixture');
  const row: IndexedPlace = { ...id, key: identityKey(id), path: file };
  await mkdir(`${w.home}/state/kernel`, { mode: 0o700 });
  const saved = checkpoint([
    [String(id.device), String(id.inode), String(id.birthNs ?? 0n), 'state/ferrets/sessions/s1/environment.json'],
  ]);
  await writeFile(w.ledger, saved, { mode: 0o600 });
  const store = departedStore(w.fs, w.home);
  await store.hold([row], declarations);
  await rm(file);
  expect((await store.hold([], declarations)).departed.has(row.key)).toBe(false);
  expect(
    (
      await departedStore(
        nodeFs(() => 'restart'),
        w.home,
      ).hold([], declarations)
    ).departed.has(row.key),
  ).toBe(false);
  expect(await readFile(w.ledger, 'utf8')).toBe(saved);
  const names = await readdir(`${w.home}/state/kernel/fence-departed`);
  expect(names.length).toBe(1);
  expect((await w.fs.identity(`${w.home}/state/kernel/fence-departed/${names[0]}`))?.mode).toBe(0o600);
});

test('a corrupt shard refuses only its identity bucket across restart and leaves public controls available', async () => {
  const w = await world();
  const store = departedStore(w.fs, w.home);
  const device = (await w.fs.identity(w.base))!.device;
  // Fake rows on the REAL device must not name a real file: a freshly mounted tmpfs (CI's test base) numbers its inodes
  // from 2 upwards, so inodes 128-191 can be the home's own folders or the control file, which this shard then holds.
  // 2^40 is far above any inode a test box hands out and a multiple of the 64-row shard size.
  const far = 1n << 40n;
  const row = (inode: bigint, birthNs = 1n): IndexedPlace => ({
    ...place(w.home, far + inode, birthNs),
    device,
    inode: far + inode,
    key: `${device}:${far + inode}`,
  });
  await store.hold([row(10n)], declarations);
  await store.hold([row(128n), row(256n)], declarations);
  const shard = `${w.home}/state/kernel/fence-departed/${device}-${(far + 128n) / 64n}.json`;
  await writeFile(shard, 'FAKE-corrupt-shard');
  const restarted = nodeFs(() => 'restart');
  const guard = await privateGuardOf(restarted, w.home, w.base, declarations, 5000);
  for (let inode = far + 128n; inode < far + 192n; inode += 1n)
    expect(guard.holds?.({ device, inode, birthNs: 999n })).toBe(true);
  for (const inode of [far + 127n, far + 192n]) expect(guard.holds?.({ device, inode, birthNs: 1n })).toBe(false);
  expect(guard.holds?.({ device: device + 1n, inode: far + 128n, birthNs: 1n })).toBe(false);
  expect(guard.holds?.({ device, inode: far + 256n, birthNs: 1n })).toBe(true);
  expect(await w.read(w.make(restarted))).toBe('FAKE-public');
  // Later observations must neither overwrite the damaged shard nor weaken its unknown-birth refusal.
  const again = departedStore(
    nodeFs(() => 'second-restart'),
    w.home,
  );
  const history = await again.hold([row(129n, 999n)], declarations);
  expect(history.departed.get(`${device}:${far + 129n}`)?.birthNs).toBe(0n);
  expect(history.closed.size).toBe(0);
  expect(await readFile(shard, 'utf8')).toBe('FAKE-corrupt-shard');
  expect((await w.fs.identity(`${w.home}/state/kernel/fence-departed`))?.mode).toBe(0o700);
});

for (const code of ['EMFILE', 'EACCES', 'EIO'])
  test(`a ${code} shard read retries without losing 25 new departures across restart`, async () => {
    const w = await world();
    const seed = departedStore(w.fs, w.home);
    await seed.hold([place(w.home, 1n)], declarations);
    await seed.hold([place(w.home, 2n)], declarations);
    let failing = true;
    const disk: HostFs = {
      ...w.fs,
      openRead: async path => {
        if (failing && path.includes('/fence-departed/')) throw Object.assign(new Error('FAKE-transient'), { code });
        return await w.fs.openRead(path);
      },
    };
    const rows: IndexedPlace[] = [];
    for (let at = 0; at < 25; at += 1) {
      const path = `${w.source}/private-${at}`;
      await writeFile(path, 'FAKE-private');
      const id = await w.fs.identity(path);
      if (id === undefined) throw new Error('missing fixture');
      rows.push({ ...id, key: identityKey(id), path });
    }
    // Include identities in the unreadable bucket, independently of the filesystem's inode allocation.
    rows.push(...Array.from({ length: 25 }, (_, at) => place(w.home, BigInt(at + 3))));
    const store = departedStore(disk, w.home);
    const failed = await store.hold(rows, declarations).then(
      () => false,
      () => true,
    );
    for (const [at, row] of rows.slice(0, 25).entries()) await rename(row.path, `${w.base}/moved-${at}`);
    const refused = await w.read(w.make(disk)).then(
      () => false,
      () => true,
    );
    failing = false;
    const history = await store.hold([], declarations);
    for (const row of rows) expect(history.departed.has(row.key)).toBe(true);
    const restarted = nodeFs(() => 'restart');
    for (let at = 0; at < 25; at += 1)
      await expect(w.read(w.make(restarted), `moved-${at}`)).rejects.toBeInstanceOf(RootError);
    expect(await w.read(w.make(restarted))).toBe('FAKE-public');
    expect(failed).toBe(true);
    expect(refused).toBe(true);
  });

test('observations in a corrupt bucket survive restoration of its trusted original shard', async () => {
  const w = await world();
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(w.home, 1n)], declarations);
  await seed.hold([place(w.home, 2n)], declarations);
  const shard = `${w.home}/state/kernel/fence-departed/1-0.json`;
  const trusted = await readFile(shard, 'utf8');
  await writeFile(shard, 'FAKE-damage');
  const observed = place(w.home, 3n);
  const during = await departedStore(w.fs, w.home).hold([observed], declarations);
  expect(during.departed.get(observed.key)?.birthNs).toBe(0n);
  expect(await readFile(shard, 'utf8')).toBe('FAKE-damage');
  await writeFile(shard, trusted);
  const repaired = await departedStore(w.fs, w.home).hold([], declarations);
  expect(repaired.departed.has(observed.key)).toBe(true);
  expect(repaired.departed.has('1:2')).toBe(true);
  expect(repaired.departed.has('1:63')).toBe(false);
});

test('stray and noncanonical ledger entries are ignored; a canonical directory refuses only its bucket', async () => {
  const w = await world();
  await w.read(w.make());
  const shards = `${w.home}/state/kernel/fence-departed`;
  for (const name of ['.DS_Store', 'foo.tmp', '007-1.json']) await writeFile(`${shards}/${name}`, 'FAKE-stray');
  await mkdir(`${shards}/subdir`);
  await mkdir(`${shards}/1-0.json`);
  const disk = nodeFs(() => 'restart');
  expect(await w.read(w.make(disk))).toBe('FAKE-public');
  const history = await departedStore(disk, w.home).hold([], declarations);
  expect(history.departed.get('1:10')?.birthNs).toBe(0n);
  expect(history.departed.has('1:64')).toBe(false);
});

test('shard checksum detects valid-JSON corruption without refusing unrelated buckets', async () => {
  const w = await world();
  const seed = departedStore(w.fs, w.home);
  await seed.hold([place(w.home, 1n)], declarations);
  await seed.hold([place(w.home, 128n)], declarations);
  const shard = `${w.home}/state/kernel/fence-departed/1-2.json`;
  const trusted = await readFile(shard, 'utf8');
  expect(JSON.parse(trusted).checksum).toMatch(/^[0-9a-f]{64}$/u);
  await writeFile(shard, trusted.replace('"128"', '"129"'));
  const history = await departedStore(w.fs, w.home).hold([], declarations);
  expect(history.departed.get('1:128')?.birthNs).toBe(0n);
  expect(history.departed.get('1:129')?.birthNs).toBe(0n);
  expect(history.departed.has('1:192')).toBe(false);
  expect(await w.read(w.make(nodeFs(() => 'restart')))).toBe('FAKE-public');
});

test('removing a private declaration cannot declassify its live identity or its moved name', async () => {
  const w = await world();
  await w.read(w.make());
  await privateGuardLookedAtNow(w.fs, w.home, w.base, [], 5000);
  const id = await w.fs.identity(`${w.source}/environment.json`);
  if (id === undefined) throw new Error('missing fixture');
  expect((await privateGuardOf(w.fs, w.home, w.base, [], 5000)).holds?.(id)).toBe(true);
  await rename(w.source, `${w.base}/moved`);
  await expect(w.read(w.make(w.fs, []), 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
  await expect(
    w.read(
      w.make(
        nodeFs(() => 'restart'),
        [],
      ),
      'moved/environment.json',
    ),
  ).rejects.toBeInstanceOf(RootError);
  expect(await w.read(w.make(w.fs, []))).toBe('FAKE-public');
});

test('a member parent replaced around the same private file keeps the file private', async () => {
  const w = await world();
  await w.read(w.make());
  await rename(w.source, `${w.source}-old`);
  await mkdir(w.source, { mode: 0o700 });
  await rename(`${w.source}-old/environment.json`, `${w.source}/environment.json`);
  await privateGuardLookedAtNow(w.fs, w.home, w.base, declarations, 5000);
  const id = await w.fs.identity(`${w.source}/environment.json`);
  if (id === undefined) throw new Error('missing fixture');
  expect((await privateGuardOf(w.fs, w.home, w.base, declarations, 5000)).holds?.(id)).toBe(true);
});

test('checkpoint checksum detects valid-JSON corruption, names the wider refusal and remedy, and allows repair', async () => {
  const w = await world();
  await mkdir(`${w.home}/state/kernel`, { mode: 0o700 });
  const trusted = checkpoint([['1', '10', '1', 'state/FAKE-corruption']]);
  await writeFile(w.ledger, trusted.replace('"10"', '"11"'));
  const failed: string[] = [];
  const root = rootsPortFor(
    w.fs,
    { home: w.home, plugin: 'codex', worktrees: `${w.home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    {
      privateFiles: declarations,
      privateReport: { failed: error => failed.push(error.message), looked: () => undefined },
    },
  ).root('agent-homes', { subfolder: 'f1' });
  await expect(w.read(root)).rejects.toBeInstanceOf(RootError);
  expect(failed.join()).toContain('state/kernel/fence-departed.json');
  expect(failed.join()).toContain('public work/project files');
  expect(failed.join()).toContain('restore this checkpoint from a trusted backup with its shards');
  expect(failed.join()).not.toContain('FAKE-corruption');
  await writeFile(w.ledger, trusted);
  expect(await w.read(root)).toBe('FAKE-public');
});

test('redeclaration inside the same collection adds no departed identity, including after restart', async () => {
  const w = await world();
  await w.read(w.make());
  await rename(w.source, `${w.source}-renamed`);
  await privateGuardLookedAtNow(w.fs, w.home, w.base, declarations, 5000);
  const store = departedStore(
    nodeFs(() => 'restart'),
    w.home,
  );
  const folder = await w.fs.identity(`${w.source}-renamed`);
  const file = await w.fs.identity(`${w.source}-renamed/environment.json`);
  if (folder === undefined || file === undefined) throw new Error('missing fixture');
  const live = [folder, file].map(
    (id, at): IndexedPlace => ({
      key: identityKey(id),
      device: id.device,
      inode: id.inode,
      birthNs: id.birthNs,
      path: `${w.source}-renamed${at === 0 ? '' : '/environment.json'}`,
    }),
  );
  const answer = await store.hold(live, declarations);
  expect(answer.departed.has(identityKey(folder))).toBe(false);
  expect(answer.departed.has(identityKey(file))).toBe(false);
});

test('a newly declared own subtree cannot exempt a departed identity from another collection', async () => {
  const w = await world();
  await w.read(w.make());
  await rename(w.source, `${w.base}/moved`);
  const files = [...declarations, 'state/codex/agent-homes'];
  await privateGuardLookedAtNow(w.fs, w.home, w.base, files, 5000);
  const guard = await privateGuardOf(w.fs, w.home, w.base, files, 5000);
  const id = await w.fs.identity(`${w.base}/moved/environment.json`);
  if (id === undefined) throw new Error('missing fixture');
  expect(guard.keys.has(identityKey(id))).toBe(true);
  await expect(w.read(w.make(w.fs, files), 'moved/environment.json')).rejects.toBeInstanceOf(RootError);
});

for (const birthNs of [0n, undefined])
  test(`unknown birth time ${String(birthNs)} never proves a recorded inode was reused`, async () => {
    const w = await world(),
      store = departedStore(w.fs, w.home);
    const before = { ...place(w.home, 42n), birthNs };
    await store.hold([before], declarations);
    const current = place(w.home, 42n, 100n, 'state/codex/agent-homes/f1/file');
    expect((await store.hold([current], declarations)).departed.get(before.key)?.path).toBe(before.path);
  });

test('known different birth times permit reuse and kernel deletion forgets only the removed last link', async () => {
  const w = await world(),
    store = departedStore(w.fs, w.home);
  const before = place(w.home, 42n);
  await store.hold([before], declarations);
  const reused = place(w.home, 42n, 2n);
  expect((await store.hold([reused], declarations)).departed.size).toBe(0);
  const base = await w.fs.identity(w.source);
  if (base === undefined) throw new Error('missing fixture');
  const id: FileIdentity = { ...base, kind: 'file', device: 1n, inode: 42n, birthNs: 2n, links: 2 };
  await store.forget(id);
  expect((await store.hold([], declarations)).departed.size).toBe(1);
  await store.forget({ ...id, links: 1 });
  expect(
    (
      await departedStore(
        nodeFs(() => 'restart'),
        w.home,
      ).hold([], declarations)
    ).departed.size,
  ).toBe(0);
});

test('a kernel root deletion shrinks the persisted identity history', async () => {
  const w = await world();
  const root = rootsPortFor(
    w.fs,
    { home: w.home, plugin: 'ferrets', worktrees: `${w.home}-worktrees` },
    ['sessions'],
    () => undefined,
    { privateFiles: declarations },
  ).root('sessions', { subfolder: 's1' });
  const at = root.resolve('environment.json');
  if (!at.ok) throw new Error(at.error);
  await root.readText(at.value);
  const identity = await w.fs.identity(at.value);
  if (identity === undefined) throw new Error('missing fixture');
  await root.remove(at.value);
  const saved = await departedStore(
    nodeFs(() => 'restart'),
    w.home,
  ).hold([], declarations);
  expect(saved.departed.has(identityKey(identity))).toBe(false);
});

for (const contents of [
  'not json',
  'null',
  '{"format":2,"places":[],"closed":[]}',
  '{"format":1,"places":[["1","2","3","../outside"]],"closed":[]}',
])
  test(`a corrupt ledger refuses openings without echoing its bytes: ${contents.slice(0, 12)}`, async () => {
    const w = await world();
    await mkdir(`${w.home}/state/kernel`, { mode: 0o700 });
    await writeFile(w.ledger, contents, { mode: 0o600 });
    await expect(departedStore(w.fs, w.home).hold([], declarations)).rejects.toThrow(
      'state/kernel/fence-departed.json',
    );
    await expect(w.read(w.make())).rejects.toBeInstanceOf(RootError);
    // Unrelated state reads do not go through an opening or depend on this ledger.
    expect(await w.fs.readText(`${w.source}/environment.json`)).toBe('FAKE-private');
  });

test('an unreadable ledger and an unwritable ledger both refuse openings', async () => {
  for (const method of ['openRead', 'writeAtomic'] as const) {
    const w = await world();
    const fs: HostFs = {
      ...w.fs,
      [method]: async () => {
        throw Object.assign(new Error('FAKE-I/O'), { code: 'EACCES' });
      },
    };
    await expect(w.read(w.make(fs))).rejects.toBeInstanceOf(RootError);
  }
});

test('overflow announces its ledger once per transition through the existing truncation watcher', async () => {
  const w = await world();
  const index = privateIndexOf(
    w.fs,
    w.home,
    { pins: () => [], private: declarations },
    {
      departed: { hold: async () => ({ departed: new Map(), closed: new Set([1n]) }) },
    },
  );
  const notices: string[][] = [];
  index.watch(budgets => notices.push(budgets.map(budget => budget.path)));
  await index.snapshot();
  await index.renew();
  expect(notices).toEqual([[w.ledger]]);
});

test('a history-closed device refuses even the scoped opening itself, including metadata', async () => {
  const w = await world();
  const id = await w.fs.identity(w.base);
  if (id === undefined) throw new Error('missing fixture');
  await mkdir(`${w.home}/state/kernel`, { mode: 0o700 });
  await writeFile(w.ledger, checkpoint([], [String(id.device)]), { mode: 0o600 });
  const root = w.make(),
    at = root.resolve('.');
  if (!at.ok) throw new Error(at.error);
  await expect(root.stat(at.value)).rejects.toBeInstanceOf(RootError);
  await expect(root.entries(at.value)).rejects.toBeInstanceOf(RootError);
  await expect(w.read(root)).rejects.toBeInstanceOf(RootError);
});
