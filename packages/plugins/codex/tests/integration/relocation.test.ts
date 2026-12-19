/**
 * Packing a Codex conversation on one machine and unpacking it into a new ferret's home on another: the REAL kernel roots
 * over a temp folder and the real harness. Proved: the unpacked conversation reads as identical turns through the
 * transcript reader; nothing of the source's folder or home is left in it; an untested writer is refused with nothing
 * written; and the source is never touched.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FerretId, KernelPorts, RootHandle, RootOpenedBytes } from '@ferretry/kernel/contract';
import {
  SOURCE_FOLDER,
  SOURCE_ID,
  TARGET_FOLDER,
  relocationWorld,
  rolloutPath,
  syntheticRollout,
} from '../support/relocation-world.ts';

const worlds: { cleanup(): Promise<void> }[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.cleanup();
});
const build = async (options: Parameters<typeof relocationWorld>[0] = {}) => {
  const world = await relocationWorld(options);
  worlds.push(world);
  return world;
};
const f2 = 'f2' as FerretId;
/** Every conversation file under a folder: what a move writes (the home's own links and databases are not it). */
const rolloutFiles = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true }).catch(() => []))
    .filter(name => /rollout-[^/]*\.jsonl$/u.test(name))
    .sort();
const allFiles = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true }).catch(() => [])).sort();

/** Both machines' view of one conversation: its turns as the transcript reader shows them. */
const turns = async (world: Awaited<ReturnType<typeof build>>, ferret: FerretId, id: string) => {
  await world.harness.resume(
    world.specOf(ferret, ferret === f2 ? TARGET_FOLDER : SOURCE_FOLDER),
    world.runner,
    {} as never,
    id,
  );
  const read = await world.harness.transcript.read(ferret);
  // `data.source` names the file on THIS machine, which differs by machine and is not a turn.
  return read.map(entry => ({ ...entry, data: { ...(entry.data as object), source: undefined } }));
};

describe('a destination that cannot hold the conversation honestly', () => {
  const packedFrom = async () => {
    const a = await build();
    await a.source();
    const packed = await a.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    return packed.value;
  };
  /** A ferret whose `sessions` is a link left over from elsewhere: it leads to an empty folder that is not the pool. */
  const staleLink = async (w: Awaited<ReturnType<typeof build>>) => {
    const elsewhere = join(w.parent, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await mkdir(w.agent('f2'), { recursive: true, mode: 0o700 });
    await symlink(elsewhere, join(w.agent('f2'), 'sessions'));
    return elsewhere;
  };

  test('a sessions link that leads to some other folder is refused with nothing written', async () => {
    const packed = await packedFrom();
    const w = await build();
    const elsewhere = await staleLink(w);
    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({ ok: false, error: { reason: expect.stringContaining('history pool') } });
    expect(await rolloutFiles(w.home)).toEqual([]);
    expect(await allFiles(elsewhere)).toEqual([]);
  });

  test('a refused move over a stale sessions link also leaves the ferret’s own history where it was', async () => {
    const packed = await packedFrom();
    const w = await build();
    const elsewhere = await staleLink(w);
    // History the ferret already holds in its own home: pooling it would move it into the shared pool.
    const archive = join(
      w.agent('f2'),
      'archived_sessions',
      `rollout-2025-11-01T01-00-00-${crypto.randomUUID()}.jsonl`,
    );
    await mkdir(join(archive, '..'), { recursive: true });
    await writeFile(archive, 'SYNTHETIC_ARCHIVED\n');
    await writeFile(join(w.agent('f2'), 'history.jsonl'), 'SYNTHETIC_HISTORY\n');
    const homeBefore = await allFiles(w.agent('f2'));
    const poolBefore = await allFiles(w.pool());

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({ ok: false, error: { reason: expect.stringContaining('history pool') } });
    expect(await allFiles(w.agent('f2'))).toEqual(homeBefore);
    expect(await allFiles(w.pool())).toEqual(poolBefore);
    expect(await readFile(archive, 'utf8')).toBe('SYNTHETIC_ARCHIVED\n');
    expect(await allFiles(elsewhere)).toEqual([]);
  });

  test('a conversation in the pool is not one a ferret with a stale sessions link has', async () => {
    const w = await build();
    await w.source();
    await staleLink(w);
    expect(await w.harness.hasConversation?.(w.specOf('f1', SOURCE_FOLDER), SOURCE_ID)).toBe(true);
    expect(await w.harness.hasConversation?.(w.specOf('f2', TARGET_FOLDER), SOURCE_ID)).toBe(false);
  });

  test('a conversation of that id already filed under another name is refused, and the one there stays the only one', async () => {
    const packed = await packedFrom();
    const w = await build();
    const other = `sessions/2026/11/15/rollout-2026-11-15T01-00-00-${SOURCE_ID}.jsonl`;
    await mkdir(w.pool('sessions/2026/11/15'), { recursive: true });
    const held = syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: w.agent('f1') });
    await writeFile(w.pool(other), held);
    const before = await rolloutFiles(w.pool());

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({ ok: false, error: { reason: expect.stringContaining('already holds') } });
    expect(await readFile(w.pool(other), 'utf8')).toBe(held);
    expect(await rolloutFiles(w.pool())).toEqual(before);
  });

  test('a conversation that points outside its worktree is refused on both sides, with nothing written', async () => {
    const outside = (id: string, home: string) =>
      syntheticRollout({
        id,
        folder: SOURCE_FOLDER,
        home,
        extra: [
          JSON.stringify({
            type: 'response_item',
            payload: {
              type: 'function_call',
              name: 'exec_command',
              call_id: 'c1',
              arguments: JSON.stringify({ cmd: 'pwd', workdir: '/local/original-checkout' }),
            },
          }),
        ],
      });
    const w = await build();
    await w.source(outside);
    expect(await w.harness.packConversation?.('f1' as FerretId)).toMatchObject({
      ok: false,
      error: { reason: expect.stringContaining('/local/original-checkout') },
    });
    const before = await allFiles(w.home);
    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
      bytes: new TextEncoder().encode(outside(SOURCE_ID, w.agent('f1'))),
      relPath: rolloutPath(SOURCE_ID),
    });
    expect(unpacked).toMatchObject({
      ok: false,
      error: { reason: expect.stringContaining('/local/original-checkout') },
    });
    expect(await allFiles(w.home)).toEqual(before);
  });
});

describe('packing and unpacking a Codex conversation', () => {
  test('pack gives the rollout byte for byte and the path it is filed under, and writes nothing', async () => {
    const w = await build();
    const { file } = await w.source();
    const before = { bytes: await readFile(file), stat: await stat(file), tree: await allFiles(w.home) };

    const packed = await w.harness.packConversation?.('f1' as FerretId);

    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    expect(packed.value.relPath).toBe(rolloutPath(SOURCE_ID));
    expect(Buffer.from(packed.value.bytes).equals(before.bytes)).toBe(true);
    expect(await readFile(file)).toEqual(before.bytes);
    expect((await stat(file)).ino).toBe(before.stat.ino);
    expect(await allFiles(w.home)).toEqual(before.tree);
  });

  test('pack then unpack on another machine gives identical turns, keeps the id, and proves hasConversation', async () => {
    const a = await build();
    const w = await build();
    await a.source();
    const packed = await a.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    const before = await turns(a, 'f1' as FerretId, SOURCE_ID);
    expect(before.map(entry => entry.text).filter(Boolean)).toContain('SYNTHETIC_ANSWER_2');

    const spec = w.specOf('f2', TARGET_FOLDER);
    const unpacked = await w.harness.unpackConversation?.(spec, packed.value);

    expect(unpacked).toEqual({ ok: true, value: { conversation: SOURCE_ID } });
    expect(await w.harness.hasConversation?.(spec, SOURCE_ID)).toBe(true);
    const after = await turns(w, f2, SOURCE_ID);
    // The same turns, the same words and the same moments; only the work folder is the new one.
    expect(JSON.stringify(after)).toBe(JSON.stringify(before).replaceAll(SOURCE_FOLDER, TARGET_FOLDER));
    expect(after.length).toBe(before.length);
  });

  test('no source folder, source home or source marker is left anywhere in the unpacked file', async () => {
    const a = await build();
    const w = await build();
    await a.source();
    const packed = await a.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed.value);

    const text = await readFile(join(w.agent('f2'), rolloutPath(SOURCE_ID)), 'utf8');
    expect(text).not.toContain(SOURCE_FOLDER);
    expect(text).not.toContain(a.agent('f1'));
    expect(text).not.toContain('codex-correlation/unreachable');
    expect(text).toContain(`"cwd":"${TARGET_FOLDER}"`);
    expect(text).toContain(`${w.agent('f2')}/codex-correlation/relocated`);
    // The file is in the shared pool, reached through the new ferret's own `sessions` link.
    expect(await readFile(w.pool(rolloutPath(SOURCE_ID)), 'utf8')).toBe(text);
  });

  test.each(['0.144.0', '0.167.0'])(
    'a Codex %s conversation is refused on both sides and nothing is written',
    async version => {
      const w = await build();
      await w.source((id, home) => syntheticRollout({ id, folder: SOURCE_FOLDER, home, version }));
      const sourceSide = await w.harness.packConversation?.('f1' as FerretId);
      expect(sourceSide).toEqual({ ok: false, error: { reason: expect.stringContaining(`Codex ${version}`) } });

      // The other machine judges for itself, whatever the source let through.
      const text = syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: w.agent('f1'), version });
      const beforeHome = await allFiles(w.home);
      const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
        bytes: new TextEncoder().encode(text),
        relPath: rolloutPath(SOURCE_ID),
      });
      expect(unpacked).toEqual({ ok: false, error: { reason: expect.stringContaining(`Codex ${version}`) } });
      expect(await allFiles(w.home)).toEqual(beforeHome);
    },
  );

  test('a conversation with no turn yet is refused on both sides, with nothing written', async () => {
    const w = await build();
    const bare = (id: string, home: string) =>
      syntheticRollout({ id, folder: SOURCE_FOLDER, home })
        .split('\n')
        .filter(row => !row.includes('SYNTHETIC_QUESTION'))
        .join('\n');
    await w.source(bare);
    expect(await w.harness.packConversation?.('f1' as FerretId)).toMatchObject({
      ok: false,
      error: { reason: expect.stringContaining('no turn yet') },
    });
    const beforeHome = await allFiles(w.home);
    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
      bytes: new TextEncoder().encode(bare(SOURCE_ID, w.agent('f1'))),
      relPath: rolloutPath(SOURCE_ID),
    });
    expect(unpacked).toMatchObject({ ok: false, error: { reason: expect.stringContaining('no turn yet') } });
    expect(await allFiles(w.home)).toEqual(beforeHome);
  });

  test('a conversation that uses a subagent is refused with nothing written', async () => {
    const w = await build();
    const spawn = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'spawn_agent', call_id: 'c1', arguments: '{}' },
    });
    await w.source((id, home) => syntheticRollout({ id, folder: SOURCE_FOLDER, home, extra: [spawn] }));
    const beforeHome = await allFiles(w.home);
    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
      bytes: new TextEncoder().encode(
        syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: w.agent('f1'), extra: [spawn] }),
      ),
      relPath: rolloutPath(SOURCE_ID),
    });
    expect(unpacked).toMatchObject({ ok: false, error: { reason: expect.stringContaining('subagent') } });
    expect(await allFiles(w.home)).toEqual(beforeHome);
    expect(await w.harness.packConversation?.('f1' as FerretId)).toMatchObject({ ok: false });
  });

  test.each([
    ['a path that climbs out', '../../outside.jsonl'],
    ['the sign-in file', 'auth.json'],
    ['a path naming another conversation', rolloutPath('019fab95-0000-7000-8000-000000000009')],
  ])('%s is refused with nothing written', async (_label, relPath) => {
    const w = await build();
    await w.source();
    const beforeHome = await allFiles(w.home);
    const text = syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: w.agent('f1') });
    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
      bytes: new TextEncoder().encode(text),
      relPath,
    });
    expect(unpacked?.ok).toBe(false);
    expect(await allFiles(w.home)).toEqual(beforeHome);
  });

  test('a machine that already holds a conversation of that id files the move under a new one, with the old id nowhere', async () => {
    const w = await build();
    const { file } = await w.source();
    const original = await readFile(file);
    const packed = await w.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed.value);

    if (unpacked?.ok !== true) throw new Error(JSON.stringify(unpacked));
    const id = unpacked.value.conversation;
    expect(id).not.toBe(SOURCE_ID);
    expect(await w.harness.hasConversation?.(w.specOf('f2', TARGET_FOLDER), id)).toBe(true);
    const text = await readFile(join(w.agent('f2'), rolloutPath(id)), 'utf8').catch(
      async () =>
        await readFile(
          join(
            w.pool('sessions/2026/11/16'),
            (await readdir(w.pool('sessions/2026/11/16'))).find(name => name.endsWith(`${id}.jsonl`)) ?? '',
          ),
          'utf8',
        ),
    );
    expect(text).not.toContain(SOURCE_ID);
    expect(text).not.toContain(SOURCE_FOLDER);
    expect(text).toContain(`"id":"${id}"`);
    // The conversation that was already here is exactly as it was.
    expect(await readFile(file)).toEqual(original);
    expect(await turns(w, f2, id)).toHaveLength((await turns(w, 'f1' as FerretId, SOURCE_ID)).length);
  });

  test('a machine with no shared pool files the conversation into the ferret’s own sessions, and still proves it', async () => {
    const source = await build();
    await source.source();
    const packed = await source.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    const w = await build({ pooled: false });
    await mkdir(w.agent('f2'), { recursive: true, mode: 0o700 });

    const spec = w.specOf('f2', TARGET_FOLDER);
    const unpacked = await w.harness.unpackConversation?.(spec, packed.value);

    expect(unpacked).toEqual({ ok: true, value: { conversation: SOURCE_ID } });
    expect(await w.harness.hasConversation?.(spec, SOURCE_ID)).toBe(true);
    expect(await readFile(join(w.agent('f2'), rolloutPath(SOURCE_ID)), 'utf8')).toContain(`"cwd":"${TARGET_FOLDER}"`);
  });

  test('a ferret with no conversation of its own has nothing to pack', async () => {
    const w = await build();
    await writeFile(join(w.parent, 'unused'), '');
    expect(await w.harness.packConversation?.('f1' as FerretId)).toMatchObject({ ok: false });
  });
});

/** `target` with some members replaced; every other member is the real one, called on the real object. */
const overriding = <T extends object>(real: T, replaced: Partial<T>): T =>
  // The proxy's own target is a bare object: the real roots port is frozen, and a frozen target forbids a `get` that
  // answers a different value than the target holds.
  new Proxy({} as T, {
    get: (_bare, key) => {
      if (key in replaced) return replaced[key as keyof T];
      const value = Reflect.get(real, key, real);
      return typeof value === 'function' ? value.bind(real) : value;
    },
  });

/** The roots port with a fault at its edge: every root it hands out (the ferret's own and the pool) passes through `wrap`. */
const faulty =
  (wrap: (root: RootHandle) => RootHandle) =>
  (roots: KernelPorts['roots']): KernelPorts['roots'] =>
    overriding(roots, {
      root: (...args: Parameters<KernelPorts['roots']['root']>) => wrap(roots.root(...args)),
      historyPool: () => wrap(roots.historyPool()),
    });

/** A root whose opened byte handles answer through `change`, with every other member of the handle and the root as it is. */
const handlesThrough =
  (change: (handle: RootOpenedBytes) => Partial<RootOpenedBytes>) =>
  (root: RootHandle): RootHandle =>
    overriding(root, {
      openBytes: async file => {
        const handle = await root.openBytes?.(file);
        return handle === undefined ? undefined : overriding(handle, change(handle));
      },
    });

describe('a conversation that is not what it says it is, or cannot be read whole', () => {
  test('a file whose first lines name no session is not the conversation its path names, and nothing is written', async () => {
    const w = await build();
    const before = await allFiles(w.home);

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), {
      bytes: new TextEncoder().encode('this is not json\n{"type":"session_meta","payload":{"id":\n'),
      relPath: rolloutPath(SOURCE_ID),
    });

    expect(unpacked).toEqual({
      ok: false,
      error: { reason: 'the conversation file does not belong to the conversation it names' },
    });
    expect(await allFiles(w.home)).toEqual(before);
  });

  test('a rollout whose file name carries another id than its header is one no other machine could place', async () => {
    const w = await build();
    const other = '019fab95-0000-7000-8000-000000000042';
    await w.source((_id, home) => syntheticRollout({ id: other, folder: SOURCE_FOLDER, home }));

    expect(await w.harness.packConversation?.('f1' as FerretId)).toEqual({
      ok: false,
      error: { reason: 'the conversation file is not one Ferretry can place on another machine' },
    });
  });

  test('a conversation that grows while it is being read is refused, not handed over half-read', async () => {
    const w = await build({
      wrapRoots: faulty(
        handlesThrough(handle => ({
          // The size the handle was opened at is the real one; every later look finds the file longer.
          stat: (() => {
            let looks = 0;
            return async () => {
              const real = await handle.stat();
              looks += 1;
              return looks === 1 ? real : { ...real, size: real.size + 1 };
            };
          })(),
        })),
      ),
    });
    await w.source();

    expect(await w.harness.packConversation?.('f1' as FerretId)).toEqual({
      ok: false,
      error: { reason: 'the conversation changed while it was being read' },
    });
  });

  test('a conversation whose bytes cannot be read says so, and the handle it held is closed', async () => {
    let closed = 0;
    const w = await build({
      wrapRoots: faulty(
        handlesThrough(handle => ({
          // The proof's ownership check reads the head once, through this handle; the pack's read after it fails.
          read: (() => {
            let reads = 0;
            return async (offset: number, length: number) => {
              reads += 1;
              if (reads === 1) return await handle.read(offset, length);
              throw new Error('input/output error');
            };
          })(),
          close: async () => {
            closed += 1;
            await handle.close();
          },
        })),
      ),
    });
    await w.source();

    expect(await w.harness.packConversation?.('f1' as FerretId)).toEqual({
      ok: false,
      error: { reason: 'the conversation could not be read' },
    });
    expect(closed).toBeGreaterThan(0);
  });
});

describe('an unpack that cannot be completed honestly', () => {
  const packedFrom = async () => {
    const a = await build();
    await a.source();
    const packed = await a.harness.packConversation?.('f1' as FerretId);
    if (packed?.ok !== true) throw new Error(JSON.stringify(packed));
    return packed.value;
  };

  test('a conversation that another file of the same id shadows after the write is taken back, and the other file stays', async () => {
    const packed = await packedFrom();
    let pool = '';
    const w = await build({
      wrapRoots: roots =>
        overriding(roots, {
          historyPool: () => {
            const root = roots.historyPool();
            return overriding(root, {
              writeBytes: async (path, bytes, options) => {
                await root.writeBytes(path, bytes, options);
                // Another writer files the same conversation under another name, in the instant after this one landed.
                await writeFile(
                  join(pool, `sessions/2026/11/16/rollout-2026-11-16T09-30-00-${SOURCE_ID}.jsonl`),
                  syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: '/somewhere/else' }),
                );
              },
            });
          },
        }),
    });
    pool = w.pool('.');

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({
      ok: false,
      error: {
        reason:
          'the conversation was written, but Codex would not find it from this ferret’s home, so it was taken back',
      },
    });
    expect(await rolloutFiles(w.pool('.'))).toEqual([
      `sessions/2026/11/16/rollout-2026-11-16T09-30-00-${SOURCE_ID}.jsonl`,
    ]);
    expect(await readFile(w.pool(`sessions/2026/11/16/rollout-2026-11-16T09-30-00-${SOURCE_ID}.jsonl`), 'utf8')).toBe(
      syntheticRollout({ id: SOURCE_ID, folder: SOURCE_FOLDER, home: '/somewhere/else' }),
    );
  });

  test('a day folder that cannot be made in the pool refuses the unpack with nothing written', async () => {
    const packed = await packedFrom();
    const w = await build();
    // A plain file stands where the month folder must be.
    await mkdir(w.pool('sessions/2026'), { recursive: true });
    await writeFile(w.pool('sessions/2026/11'), 'in the way\n');

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({
      ok: false,
      error: { reason: 'the conversation could not be written into this ferret’s home' },
    });
    expect(await rolloutFiles(w.pool('.'))).toEqual([]);
  });

  test('a home whose history cannot be searched refuses the unpack before anything is written', async () => {
    const packed = await packedFrom();
    const w = await build({
      pooled: false,
      wrapRoots: roots =>
        overriding(roots, {
          // The root a walk of an unpooled home starts in cannot place its own folder.
          root: (...args: Parameters<KernelPorts['roots']['root']>) => {
            const root = roots.root(...args);
            if (!String(args[1]?.subfolder).endsWith('/sessions')) return root;
            return overriding(root, {
              resolve: () => {
                throw new Error('the root could not place its own folder');
              },
            });
          },
        }),
    });
    await mkdir(w.agent('f2'), { recursive: true, mode: 0o700 });

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({
      ok: false,
      error: { reason: 'this ferret’s history could not be searched, so nothing was written' },
    });
    expect(await rolloutFiles(w.home)).toEqual([]);
  });

  test('a link left in a home that has no pool at all is not followed: the history cannot be searched, so nothing is written', async () => {
    const packed = await packedFrom();
    const w = await build({ pooled: false, spawn: false });
    const elsewhere = join(w.parent, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await mkdir(w.agent('f2'), { recursive: true, mode: 0o700 });
    await symlink(elsewhere, join(w.agent('f2'), 'sessions'));

    const unpacked = await w.harness.unpackConversation?.(w.specOf('f2', TARGET_FOLDER), packed);

    expect(unpacked).toEqual({
      ok: false,
      error: { reason: 'this ferret’s history could not be searched, so nothing was written' },
    });
    expect(await allFiles(elsewhere)).toEqual([]);
  });
});
