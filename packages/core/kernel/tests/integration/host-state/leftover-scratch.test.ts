import { describe, expect, test } from 'bun:test';
import { lstat, mkdir, readdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { NodeFileOperations } from '../../../host/state/file-operations.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { removeLeftoverScratch } from '../../../host/state/leftover-scratch.ts';
import { withTempRoot } from './fixtures.ts';

const prices = defineState({
  name: 'prices',
  path: 'prices.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ count: z.number() }),
});

/** The process ends between the scratch file and the rename: nothing after it runs, the tidying up neither. */
class StoppedHard extends NodeFileOperations {
  override async replace(): Promise<void> {
    throw new Error('stopped');
  }
  override async discard(): Promise<void> {}
}

describe('a hard stop while a state file is written, on a real disk', () => {
  test('leaves a file our own rule knows; a start an hour later removes it, and the state file is as before', () =>
    withTempRoot(async root => {
      const fs = createNodeHostFs();
      await fs.writeAtomic(join(root, 'prices.json'), 'before', 0o600);
      await expect(
        createNodeHostFs({ files: new StoppedHard() }).writeAtomic(join(root, 'prices.json'), 'after', 0o600),
      ).rejects.toThrow('stopped');
      const left = (await readdir(root)).filter(name => name !== 'prices.json');
      expect(left).toHaveLength(1);
      const { changedAtNs } = (await fs.info(join(root, left[0] as string))) ?? {};
      const writtenAt = Number(changedAtNs) / 1_000_000;

      // A file set back by hand to an old date is still as new as its last change.
      await utimes(join(root, left[0] as string), 0, 0);
      expect(await removeLeftoverScratch({ root, files: [prices], fs, startedAtMs: writtenAt })).toEqual([]);

      expect(await removeLeftoverScratch({ root, files: [prices], fs, startedAtMs: writtenAt + 3_600_000 })).toEqual(
        left,
      );
      expect(await readdir(root)).toEqual(['prices.json']);
      expect(await readFile(join(root, 'prices.json'), 'utf8')).toBe('before');
    }));

  test('a link of that name stays, and so does what it leads to; a folder is refused by the removal itself', () =>
    withTempRoot(async root => {
      const fs = createNodeHostFs();
      const name = '.prices.json.0123456789abcdef.tmp';
      await writeFile(join(root, 'prices.json'), 'whole');
      await writeFile(join(root, 'notes.txt'), 'a person’s');
      await symlink(join(root, 'notes.txt'), join(root, name));
      const later = Number.MAX_SAFE_INTEGER;
      expect(await removeLeftoverScratch({ root, files: [prices], fs, startedAtMs: later })).toEqual([]);
      expect((await lstat(join(root, name))).isSymbolicLink()).toBe(true);
      expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('a person’s');

      await mkdir(join(root, 'folder'));
      await expect(fs.removeFile(join(root, 'folder'))).rejects.toThrow();
      expect((await lstat(join(root, 'folder'))).isDirectory()).toBe(true);
      await fs.removeFile(join(root, 'not-there'));
    }));
});
