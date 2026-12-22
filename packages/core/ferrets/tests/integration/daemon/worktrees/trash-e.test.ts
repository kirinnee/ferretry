import { afterAll, expect, test } from 'bun:test';
import { cleanupTempDirectories } from '../support/repository.ts';

afterAll(cleanupTempDirectories);

test.concurrent('a failed checkout identity read releases both the child and held directory descriptors', async () => {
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
