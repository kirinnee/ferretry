import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashFile, Puts } from '../../../daemon/worker/bulk-ops.ts';
import { readPinned } from '../../../daemon/worker/pinned.ts';

/** A real FIFO (made by the real `mkfifo`) at a name the bulk lane is asked about: opening one read-only waits for a writer for ever. */
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bulk-ops-fifo-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('a FIFO in the bulk lane', () => {
  /** A FIFO made by a program of this user: opening it read-only would wait for a writer for ever. */
  const fifo = (path: string): void => {
    const made = Bun.spawnSync(['mkfifo', path]);
    if (made.exitCode !== 0) throw new Error('mkfifo is not available here');
  };
  /** Settles with "hung" if the work is still waiting after a second. */
  const withinASecond = async <T>(work: Promise<T>): Promise<T | 'hung'> =>
    await Promise.race([work, Bun.sleep(1_000).then(() => 'hung' as const)]);

  test('L-1: a FIFO at the name is refused at once, never waited for (hash and pinned read)', async () => {
    fifo(join(dir, 'pipe'));
    const pin = { bytes: 0, sha256: sha(new Uint8Array(0)) };
    expect(await withinASecond(hashFile({ dir, name: 'pipe', ...pin }))).toEqual({ kind: 'bulk.hash', matches: false });
    const read = await withinASecond(
      readPinned({ path: join(dir, 'pipe'), ...pin }).then(
        () => 'read',
        () => 'refused',
      ),
    );
    expect(read).toBe('refused');
  });

  test('L-1: a FIFO with a part name does not hang the sweep, and is left alone', async () => {
    await mkdir(join(dir, 'speech'), { recursive: true });
    const made = Bun.spawnSync(['mkfifo', join(dir, 'speech/pipe.part-aaaaaaaaaaaa')]);
    expect(made.exitCode).toBe(0);
    const puts = new Puts();
    const bytes = new Uint8Array(10);
    const began = await Promise.race([
      puts.begin(1, { dir, name: 'speech/model', bytes: 10, sha256: sha(bytes) }).then(() => 'began'),
      Bun.sleep(1_000).then(() => 'hung'),
    ]);
    expect(began).toBe('began');
    expect(await readdir(join(dir, 'speech'))).toContain('pipe.part-aaaaaaaaaaaa');
    await puts.abort(1);
  });
});
