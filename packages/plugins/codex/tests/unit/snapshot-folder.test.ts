/** The one removal of a ferret's `shell_snapshots`: a folder goes whole, a link goes alone (never followed), nothing there is nothing done. Made-up paths. */
import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import { removeSnapshotFolder, type SnapshotHome } from '../../daemon/lib/snapshot-folder.ts';

const HOME = '/state/codex/agent-homes/f1';

function home(kind: 'directory' | 'symlink' | 'file' | undefined) {
  const calls: string[] = [];
  const handle = {
    resolve: (relative: string) => ok(`${HOME}/${relative}`),
    lstat: async () => (kind === undefined ? undefined : { kind }),
    remove: async (path: string) => void calls.push(`remove ${path}`),
    unlink: async (path: string) => void calls.push(`unlink ${path}`),
  } as unknown as SnapshotHome;
  return { handle, calls };
}

describe('removing a ferret’s shell snapshots', () => {
  test('a folder is removed whole', async () => {
    const { handle, calls } = home('directory');
    expect(await removeSnapshotFolder(handle)).toBe(true);
    expect(calls).toEqual([`remove ${HOME}/shell_snapshots`]);
  });

  test('a LINK at that name goes alone: it is unlinked, never followed, so its target stays', async () => {
    const { handle, calls } = home('symlink');
    expect(await removeSnapshotFolder(handle)).toBe(true);
    expect(calls).toEqual([`unlink ${HOME}/shell_snapshots`]);
  });

  test('nothing there, nothing done', async () => {
    const { handle, calls } = home(undefined);
    expect(await removeSnapshotFolder(handle)).toBe(false);
    expect(calls).toEqual([]);
  });
});
