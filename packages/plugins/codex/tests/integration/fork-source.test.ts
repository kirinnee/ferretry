/**
 * The held source of a fork over the REAL kernel root in a temp folder: the one descriptor the no-link proof keeps open,
 * and the head/tail windows read through it. What is proved is what each read answers when the file under the held
 * descriptor is replaced (a different file now carries the name) or the descriptor is gone: nothing, never the other
 * file's bytes. Synthetic bytes only; no `~/.codex`, no sign-in.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, FerretId, RootHandle } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { forkSource, forkWindow, holdForkSource } from '../../daemon/adapters/fork-source.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const SOURCE = 'sessions/rollout-source.jsonl';

/** A ferret's own home root over a real folder holding one source file. */
async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-codex-fork-source-'));
  parents.push(parent);
  const home = join(parent, 'fy');
  for (const folder of ['', 'state', 'state/codex'])
    await mkdir(join(home, folder), { recursive: true, mode: 0o700 }).then(() => chmod(join(home, folder), 0o700));
  await mkdir(join(home, 'state/codex/agent-homes'), { recursive: true, mode: 0o700 });
  await chmod(join(home, 'state/codex/agent-homes'), 0o700);
  await ensureInternalRootBases(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'codex' },
    ['agent-homes'],
  );
  const folder = join(home, 'state/codex/agent-homes/f1');
  await mkdir(join(folder, 'sessions'), { recursive: true, mode: 0o700 });
  await writeFile(join(folder, SOURCE), 'one\ntwo\nthree\n');
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'codex', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
  );
  const root = roots.root('agent-homes', { subfolder: 'f1' as FerretId });
  const file = root.resolve(SOURCE);
  if (!file.ok) throw new Error('the source could not be placed');
  /** Another file takes the name, as a rename over it would in the middle of a proof. */
  const replaceOnDisk = async () => {
    await writeFile(join(folder, 'sessions/other.jsonl'), 'a different file\n');
    await rename(join(folder, 'sessions/other.jsonl'), join(folder, SOURCE));
  };
  return { root, file: file.value as FencedPath, replaceOnDisk };
}

/** A root that runs `between` right after the file is opened and before the proof asks whether the name still leads to it. */
const racing = (root: RootHandle, between: () => Promise<void>): RootHandle =>
  ({
    ...root,
    openBytes: async (file: FencedPath) => {
      const opened = await root.openBytes?.(file);
      await between();
      return opened;
    },
  }) as RootHandle;

describe('the held source of a fork', () => {
  test('a file whose name still leads to the descriptor is held, read in windows and as one snapshot', async () => {
    const w = await world();

    const held = await holdForkSource(w.root, w.file);

    expect(held).toBeDefined();
    expect(await forkWindow(held, 0, 4)).toBe('one\n');
    expect(await forkWindow(held, 8, 6)).toBe('three\n');
    expect(await forkSource(held, 1_000)).toBe('one\ntwo\nthree\n');
  });

  test('a name that now leads to a different file holds nothing, and the descriptor it opened is closed', async () => {
    const w = await world();
    let opened: Awaited<ReturnType<NonNullable<RootHandle['openBytes']>>> | undefined;
    const root = racing(
      {
        ...w.root,
        openBytes: async (file: FencedPath) => {
          opened = await w.root.openBytes?.(file);
          return opened;
        },
      } as RootHandle,
      w.replaceOnDisk,
    );

    expect(await holdForkSource(root, w.file)).toBeUndefined();

    expect(opened).toBeDefined();
    await expect(opened?.read(0, 4)).rejects.toThrow();
  });

  test('a file that cannot be opened holds nothing', async () => {
    const w = await world();
    const missing = w.root.resolve('sessions/not-there.jsonl');
    if (!missing.ok) throw new Error('could not place the missing file');

    expect(await holdForkSource(w.root, missing.value as FencedPath)).toBeUndefined();
    expect(await forkWindow(undefined, 0, 4)).toBeUndefined();
  });

  test('a window of a descriptor whose name now leads elsewhere, or that is closed, reads nothing', async () => {
    const w = await world();
    const replaced = await holdForkSource(w.root, w.file);
    await w.replaceOnDisk();
    expect(await forkWindow(replaced, 0, 4)).toBeUndefined();
    await replaced?.close();

    const w2 = await world();
    const closed = await holdForkSource(w2.root, w2.file);
    await closed?.close();
    expect(await forkWindow(closed, 0, 4)).toBeUndefined();
  });

  test('a window the descriptor cannot read reads nothing, however the name still leads to it', async () => {
    const w = await world();
    const held = await holdForkSource(w.root, w.file);
    if (held === undefined) throw new Error('the source was not held');
    const failing = new Proxy(held, {
      get: (target, key) => {
        if (key === 'read')
          return async () => {
            throw new Error('input/output error');
          };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    expect(await forkWindow(failing, 0, 4)).toBeUndefined();
    await held.close();
  });
});
