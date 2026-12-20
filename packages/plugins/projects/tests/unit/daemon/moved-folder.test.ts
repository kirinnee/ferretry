import { describe, expect, test } from 'bun:test';
import type { ProjectId } from '../../../contract/index.ts';
import { afterMove } from '../../../daemon/features/folders/moved.ts';

const ID = '00000000-0000-4000-8000-0000000000aa' as ProjectId;

const world = (relocate?: (from: string, to: string) => Promise<void>) => {
  const said: string[] = [];
  const errors: string[] = [];
  const follow = afterMove({
    refresh: () => ({ registered: id => void said.push(`index ${id}`) }),
    kernel: {
      jobs: { kick: (job: string) => void said.push(`kick ${job}`) },
      log: { error: (message: string) => void errors.push(message) },
    } as never,
    ferrets: () => (relocate === undefined ? undefined : { relocateWorktrees: relocate }),
  });
  return { follow, said, errors };
};

describe('what follows a project’s folder when it moves', () => {
  test('refreshes the held index, runs the suggestion scan again and carries the worktree records old → new', async () => {
    const asked: string[][] = [];
    const { follow, said } = world(async (from, to) => void asked.push([from, to]));
    await follow(ID, '/work/old', '/work/new');
    expect(said[0]).toBe(`index ${ID}`);
    expect(said).toHaveLength(2);
    expect(asked).toEqual([['/work/old', '/work/new']]);
  });

  test('with Ferrets off, only the held index and the scan are refreshed', async () => {
    const { follow, said, errors } = world();
    await follow(ID, '/work/old', '/work/new');
    expect(said).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test('records that cannot follow are logged and never turn the move into a failure', async () => {
    const { follow, errors } = world(async () => Promise.reject(new Error('unreadable')));
    await follow(ID, '/work/old', '/work/new');
    expect(errors).toEqual(['a moved project’s worktree records could not follow it']);
  });
});
