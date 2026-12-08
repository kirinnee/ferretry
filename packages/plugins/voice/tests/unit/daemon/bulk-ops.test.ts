import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BulkError, hashFile, pathOf, Puts } from '../../../daemon/worker/bulk-ops.ts';
import { BULK_CHUNK_BYTES, isSafeName } from '../../../daemon/lib/host/protocol.ts';

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bulk-ops-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
describe('hashing a file in the bulk lane', () => {
  test('the pinned bytes match; a different size, different bytes or a missing file do not', async () => {
    const bytes = new Uint8Array(BULK_CHUNK_BYTES * 3 + 17).map((_, at) => at % 251);
    await writeFile(join(dir, 'a'), bytes);
    expect(await hashFile({ dir, name: 'a', bytes: bytes.length, sha256: sha(bytes) })).toEqual({
      kind: 'bulk.hash',
      matches: true,
    });
    expect((await hashFile({ dir, name: 'a', bytes: bytes.length - 1, sha256: sha(bytes) })).matches).toBe(false);
    const wrong = bytes.slice();
    wrong[5] = (wrong[5] ?? 0) ^ 1;
    expect((await hashFile({ dir, name: 'a', bytes: bytes.length, sha256: sha(wrong) })).matches).toBe(false);
    expect((await hashFile({ dir, name: 'nope', bytes: 1000, sha256: sha(bytes) })).matches).toBe(false);
  });

  test('a name that leaves the folder, or a size this machine does not keep, is refused', async () => {
    expect(() => pathOf({ dir, name: '../x' })).toThrow(BulkError);
    expect(() => pathOf({ dir: 'relative', name: 'x' })).toThrow(BulkError);
    await expect(hashFile({ dir, name: 'a', bytes: 3 * 1024 * 1024 * 1024, sha256: 'x' })).rejects.toBeInstanceOf(
      BulkError,
    );
    for (const bad of ['', '/etc/passwd', 'a/../b', 'a//b', './a', 'a\\b', 'a\0b']) expect(isSafeName(bad)).toBe(false);
    expect(isSafeName('speech/encoder')).toBe(true);
  });
});

describe('writing a download in the bulk lane', () => {
  const bytes = new Uint8Array(BULK_CHUNK_BYTES * 2 + 5).map((_, at) => (at * 7) % 256);
  const file = { dir: '', name: 'speech/encoder', bytes: bytes.length, sha256: sha(bytes) };

  test('chunks arriving in order become the file, atomically, 0600, with its identity', async () => {
    const puts = new Puts();
    const target = { ...file, dir };
    await puts.begin(1, target);
    expect(await readdir(join(dir, 'speech'))).toHaveLength(1); // only the part exists yet
    for (let at = 0; at < bytes.length; at += BULK_CHUNK_BYTES)
      await puts.chunk(1, bytes.subarray(at, at + BULK_CHUNK_BYTES));
    await puts.end(1);
    expect(await readdir(join(dir, 'speech'))).toEqual(['encoder']);
    expect(new Uint8Array(await readFile(join(dir, 'speech/encoder')))).toEqual(bytes);
    expect((await stat(join(dir, 'speech/encoder'))).mode & 0o777).toBe(0o600);
  });

  test('a file that is not the pin is never put on its name, and no part is left', async () => {
    const puts = new Puts();
    await writeFile(join(dir, 'keep'), 'old');
    const target = { ...file, dir, name: 'keep' };
    await puts.begin(2, target);
    const wrong = bytes.slice();
    wrong[3] = (wrong[3] ?? 0) ^ 1;
    await puts.chunk(2, wrong);
    await expect(puts.end(2)).rejects.toBeInstanceOf(BulkError);
    expect(await readFile(join(dir, 'keep'), 'utf8')).toBe('old');
    expect(await readdir(dir)).toEqual(['keep']);
  });

  test('a short file, a long file and an abort leave nothing behind', async () => {
    const puts = new Puts();
    const target = { ...file, dir, name: 'x' };
    await puts.begin(3, target);
    await puts.chunk(3, bytes.subarray(0, 10));
    await expect(puts.end(3)).rejects.toBeInstanceOf(BulkError);
    await puts.begin(4, target);
    await expect(puts.chunk(4, new Uint8Array(bytes.length + 1))).rejects.toBeInstanceOf(BulkError);
    await puts.begin(5, target);
    await puts.chunk(5, bytes.subarray(0, 10));
    await puts.abort(5);
    await expect(puts.chunk(5, bytes.subarray(0, 1))).rejects.toBeInstanceOf(BulkError);
    expect(await readdir(dir)).toEqual([]);
  });
});
