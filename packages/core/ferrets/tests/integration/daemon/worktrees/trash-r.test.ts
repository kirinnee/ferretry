import { afterAll, expect, test } from 'bun:test';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each(['live', 'shared', 'recent', 'missing', 'unknown'] as const)('keeps a %s ferret checkout', async kind => {
  const f = await fixture();
  const owner: WorktreeSessionFact = {
    id: 'ended',
    cwd: f.target,
    status: 'stopped',
    finishedAt: '2026-11-01T00:00:00.000Z',
    mode: 'auto',
    birth: 'agent',
  };
  const reviewed = await f.request();
  f.setSessions(
    kind === 'unknown'
      ? undefined
      : kind === 'missing'
        ? []
        : kind === 'shared'
          ? [owner, { ...owner, id: 'second', status: 'running' }]
          : [
              {
                ...owner,
                ...(kind === 'live' ? { status: 'running' as const } : {}),
                ...(kind === 'recent' ? { finishedAt: '2026-11-16T00:00:00.000Z' } : {}),
              },
            ],
  );
  await expect(f.built.trash!.trash(reviewed, yes)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
  // Positive control: the ended owner alone, the same review: the checkout IS trashed.
  f.setSessions([owner]);
  await f.built.trash!.trash(reviewed, yes);
  expect(f.row().trash).toBeDefined();
});
