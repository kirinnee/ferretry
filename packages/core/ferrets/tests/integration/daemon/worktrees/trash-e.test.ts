import { afterAll, expect, test } from 'bun:test';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

// One trashed world: a refused purge deletes nothing, and only the pinner it is handed differs between the rows.
test('purge refuses a changed checkout, git, common or string metadata pin', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const pin = f.io.pinner.pin;
  for (const kind of ['checkout', 'git', 'common', 'string'] as const) {
    let closed = 0;
    f.io.pinner.pin = async folder => {
      const held = await pin(folder);
      return {
        ...held,
        identity:
          kind === 'checkout' ||
          (kind === 'git' && folder === f.row().gitDir) ||
          (kind === 'common' && folder === f.row().commonDir)
            ? '0:0'
            : held.identity,
        ...(kind === 'string' && folder === f.row().gitDir ? { policyCwd: folder } : {}),
        close: async () => {
          closed++;
          await held.close();
        },
      };
    };
    await f.built.trash!.purge();
    expect(closed, kind).toBe(kind === 'checkout' ? 1 : 3);
    expect(await f.io.fileSystem.type(quarantinePath(f.row())), kind).toBe('directory');
  }
  f.io.pinner.pin = pin;
  // Positive control: with the real pinner the same purge removes what it refused above.
  await f.built.trash!.purge();
  expect(f.row().removedAt).toBeString();
});

test('automatic trash refuses a Git status that errors or is truncated', async () => {
  const f = await fixture();
  const request = await f.request();
  const run = f.io.git.runBytes;
  for (const kind of ['error', 'truncated'] as const) {
    f.io.git.runBytes = async (program, args, options) => {
      if (!args.includes('status')) return await run(program, args, options);
      if (kind === 'error') throw new Error('Git cannot answer');
      return { ...(await run(program, args, options)), stdoutTruncated: true };
    };
    await expect(f.built.trash!.trash(request), kind).rejects.toThrow();
  }
  f.io.git.runBytes = run;
  expect(f.row().trash).toBeUndefined();
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  // Positive control: with Git answering again, the same review IS trashed.
  await f.built.trash!.trash(request);
  expect(f.row().trash).toBeDefined();
});

test('a failed checkout identity read releases both the child and held directory descriptors', async () => {
  const { createKernelWorktreeHostIo } = await import('../../../../daemon/adapters/worktrees/kernel-host-io.ts');
  for (const broken of ['open', 'identity'] as const) {
    let heldClosed = 0;
    let childClosed = 0;
    const root = {
      resolve: (name: string) => ({ ok: true, value: name === '.' ? '/managed' : name }),
      pin: async () => ({
        rootReal: '/managed/tree',
        policyCwd: '/managed/tree',
        close: async () => {
          heldClosed++;
        },
        open: async () => {
          if (broken === 'open') throw new Error('open failed');
          return {
            metadata: { type: 'dir' },
            identities: [],
            close: async () => {
              childClosed++;
            },
          };
        },
      }),
    };
    const io = createKernelWorktreeHostIo({
      worktrees: root,
      work: () => root,
      ferrets: () => [],
      spawn: {},
    } as unknown as Parameters<typeof createKernelWorktreeHostIo>[0])!;
    await expect(io.pinner.pin('/managed/tree')).rejects.toThrow();
    expect(heldClosed).toBe(1);
    expect(childClosed).toBe(broken === 'open' ? 0 : 1);
  }
  let identityRead = 0;
  let vetoes = 0;
  const changed = {
    resolve: (name: string) => ({ ok: true, value: name === '.' ? '/managed' : name }),
    lstat: async () => ({ kind: 'file' }),
    fileIdentity: async () => ({ device: 1n, inode: BigInt(++identityRead) }),
    remove: async (_name: string, options: { beforeDelete: () => Promise<void> }) => {
      await options.beforeDelete();
    },
  };
  const io = createKernelWorktreeHostIo({
    worktrees: changed,
    work: () => changed,
    ferrets: () => [],
    spawn: {},
  } as unknown as Parameters<typeof createKernelWorktreeHostIo>[0])!;
  await expect(
    io.fileSystem.removeFile!('/managed/locked', async () => {
      vetoes++;
    }),
  ).rejects.toThrow('metadata file changed');
  expect(vetoes).toBe(0);
});
