import { afterAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';
import { saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

// This restore refusal is the only shard-1 case that reaches trash-status.ts's "retained checkout identity changed" throw,
// so it lives in a shard-1 file while the rest of trash-m runs in shard-4.

function withJournalProbe(f: Awaited<ReturnType<typeof fixture>>, inspect: (row: ManagedWorktree) => void) {
  const port = f.state.port([WorktreesFile]);
  const wrapped = Object.create(port) as typeof port;
  wrapped.update = (async (file: Parameters<typeof port.update>[0], change: (current: never) => unknown) =>
    await port.update(file, ((current: never) => {
      const next = change(current) as { worktrees: readonly ManagedWorktree[] };
      inspect(next.worktrees[0]!);
      return next;
    }) as never)) as typeof port.update;
  return buildWorktrees({
    state: wrapped,
    clock: f.clock,
    io: f.io,
    sessions: async () => [],
    terminalRoots: async () => [],
    trashKept: (_path, reason) => f.kept.push(reason),
    stateHomeHolding: async () => undefined,
    processInUse: async () => false,
    newId: () => 'unused-token',
    withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await f.folders.move(folder, move),
  });
}

test.concurrent('a pending restore whose checkout identity changed at the pin refuses as incomplete', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let allowed = true;
  await withJournalProbe(f, row => {
    if (row.trash?.phase === 'purge-pending') allowed = false;
  }).trash!.purge(saying(() => allowed));
  expect(f.row().trash?.phase).toBe('purge-pending');
  const pin = f.io.pinner.pin;
  f.io.pinner.pin = async folder => ({ ...(await pin(folder)), identity: '0:0' });
  await expect(f.build().trash!.restore(f.target)).rejects.toThrow('may be incomplete');
  expect(f.row().trash?.phase).toBe('purge-pending');
  expect(existsSync(f.target)).toBe(false);
});
