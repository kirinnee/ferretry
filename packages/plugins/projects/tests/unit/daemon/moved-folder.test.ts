import { describe, expect, test } from 'bun:test';
import type { ProjectId } from '../../../contract/index.ts';
import { afterMove, MoveConfirmations, type MovedHow } from '../../../daemon/features/folders/moved.ts';

const ID = '00000000-0000-4000-8000-0000000000aa' as ProjectId;

const SAME = { confirmedDifferent: false } as const;

const world = (
  relocate?: (from: string, to: string) => Promise<void>,
  isFolder: () => Promise<boolean> = async () => true,
) => {
  const said: string[] = [];
  const errors: string[] = [];
  const confirmations = new MoveConfirmations();
  const after = afterMove({
    confirmations,
    refresh: () => ({ registered: id => void said.push(`index ${id}`) }),
    kernel: {
      jobs: { kick: (job: string) => void said.push(`kick ${job}`) },
      log: { error: (message: string) => void errors.push(message) },
    } as never,
    ferrets: () => (relocate === undefined ? undefined : { relocateWorktrees: relocate }),
    isFolder,
  });
  // The route notes how the move was confirmed before the registry moves; what follows reads it.
  const follow = async (id: ProjectId, from: string, to: string, how: MovedHow) => {
    confirmations.note(id, how);
    await after(id, from, to);
  };
  return { follow, said, errors, confirmations };
};

describe('what follows a project’s folder when it moves', () => {
  test('refreshes the held index, runs the suggestion scan again and carries the worktree records old → new', async () => {
    const asked: string[][] = [];
    const { follow, said } = world(async (from, to) => void asked.push([from, to]));
    await follow(ID, '/work/old', '/work/new', SAME);
    expect(said[0]).toBe(`index ${ID}`);
    expect(said).toHaveLength(2);
    expect(asked).toEqual([['/work/old', '/work/new']]);
  });

  test('with Ferrets off, only the held index and the scan are refreshed', async () => {
    const { follow, said, errors } = world();
    await follow(ID, '/work/old', '/work/new', SAME);
    expect(said).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test('records that cannot follow are logged and never turn the move into a failure', async () => {
    const { follow, errors } = world(async () => Promise.reject(new Error('unreadable')));
    await follow(ID, '/work/old', '/work/new', SAME);
    expect(errors).toEqual(['a moved project’s worktree records could not follow it']);
  });
});

describe('a project moved to a folder the person said holds a DIFFERENT repository', () => {
  const run = async (how: { confirmedDifferent: boolean }, oldFolder: () => Promise<boolean>) => {
    const asked: string[] = [];
    const { follow } = world(async (from, to) => void asked.push(`${from}->${to}`), oldFolder);
    await follow(ID, '/work/old', '/work/new', how);
    return asked;
  };
  test('leaves the worktree records on the old folder while the old folder is still there', async () => {
    expect(await run({ confirmedDifferent: true }, async () => true)).toEqual([]);
  });
  test('still carries them when the old folder is gone, or the move was not a different repository', async () => {
    expect(await run({ confirmedDifferent: true }, async () => false)).toEqual(['/work/old->/work/new']);
    expect(await run({ confirmedDifferent: false }, async () => true)).toEqual(['/work/old->/work/new']);
  });
  test('an old folder that cannot be looked at counts as still there: the records are not rewritten on a guess', async () => {
    expect(
      await run({ confirmedDifferent: true }, async () => {
        throw new Error('disk');
      }),
    ).toEqual([]);
  });
});
