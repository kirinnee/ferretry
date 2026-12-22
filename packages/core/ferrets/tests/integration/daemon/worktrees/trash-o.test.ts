import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each(['index.lock', 'MERGE_HEAD', 'rebase-merge'])(
  'automatic trash keeps Git operation or lock %s',
  async name => {
    const f = await fixture();
    const request = await f.request();
    if (name === 'rebase-merge') await mkdir(path.join(f.row().gitDir, name));
    else await Bun.write(path.join(f.row().gitDir, name), 'busy');
    await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
    expect(f.row().trash).toBeUndefined();
    // Positive control: nothing in the way, the same review: the checkout IS trashed.
    await rm(path.join(f.row().gitDir, name), { recursive: true });
    await f.built.trash!.trash(request, yes);
    expect(f.row().trash).toBeDefined();
  },
);
