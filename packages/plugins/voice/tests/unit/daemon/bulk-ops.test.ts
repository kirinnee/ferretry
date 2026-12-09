import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BulkError, hashFile, pathOf, Puts, SWEEP_MAX_ENTRIES } from '../../../daemon/worker/bulk-ops.ts';
import { readPinned } from '../../../daemon/worker/pinned.ts';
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
    expect(await hashFile({ dir, name: 'a', bytes: bytes.length, sha256: sha(bytes) })).toMatchObject({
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

describe('a link is never followed, and the answer says which file was hashed', () => {
  const bytes = new Uint8Array(BULK_CHUNK_BYTES + 9).map((_, at) => (at * 3) % 256);

  test('a regular file answers with its own device and inode; a link to the very same bytes is refused', async () => {
    await writeFile(join(dir, 'real'), bytes);
    await symlink(join(dir, 'real'), join(dir, 'link'));
    const pin = { bytes: bytes.length, sha256: sha(bytes) };
    const real = await hashFile({ dir, name: 'real', ...pin });
    const info = await stat(join(dir, 'real'), { bigint: true });
    expect(real).toEqual({
      kind: 'bulk.hash',
      matches: true,
      identity: { device: String(info.dev), inode: String(Number(info.ino)) },
    });
    expect(await hashFile({ dir, name: 'link', ...pin })).toEqual({ kind: 'bulk.hash', matches: false });
  });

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

  test('a directory at the name is not a file: refused', async () => {
    await mkdir(join(dir, 'folder'));
    expect((await hashFile({ dir, name: 'folder', bytes: 0, sha256: sha(new Uint8Array(0)) })).matches).toBe(false);
  });

  test('a finished download answers with the identity of the file now at its name', async () => {
    const puts = new Puts();
    await puts.begin(1, { dir, name: 'speech/m', bytes: bytes.length, sha256: sha(bytes) });
    await puts.chunk(1, bytes);
    const identity = await puts.end(1);
    const info = await stat(join(dir, 'speech/m'), { bigint: true });
    expect(identity).toEqual({ device: String(info.dev), inode: String(Number(info.ino)) });
  });
});

describe('every write of a download is tracked until it settles (B2)', () => {
  const chunk = new Uint8Array(BULK_CHUNK_BYTES).map((_, at) => at % 251);
  const count = 150; // past the 64-write wait, twice
  const whole = new Uint8Array(chunk.length * count);
  for (let at = 0; at < count; at += 1) whole.set(chunk, at * chunk.length);
  const file = { dir: '', name: 'speech/big', bytes: whole.length, sha256: sha(whole) };

  /** An `open` whose handle's writes can be slowed or failed by their offset. */
  const flaky = (plan: (offset: number) => 'slow' | 'fail' | 'ok') =>
    (async (path: string, flags: string, mode: number) => {
      const handle = await open(path, flags, mode);
      const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>;
      (handle as unknown as { write: unknown }).write = async (
        data: Uint8Array,
        start: number,
        length: number,
        offset: number,
      ) => {
        const kind = plan(offset);
        if (kind === 'fail') {
          await Bun.sleep(30);
          throw new Error('EIO');
        }
        if (kind === 'slow') await Bun.sleep(150);
        return await write(data, start, length, offset);
      };
      return handle;
    }) as unknown as typeof open;

  /** Sends every chunk at once (the daemon keeps a window of them in flight), as the worker handles each message at once. */
  const sendAll = async (puts: Puts) => await Promise.all(Array.from({ length: count }, () => puts.chunk(1, chunk)));

  test('a slow write that nobody waited on is still waited for: the file is whole, the right size, and hashed as the pin', async () => {
    const puts = new Puts({ open: flaky(offset => (offset === 3 * chunk.length ? 'slow' : 'ok')) });
    await puts.begin(1, { ...file, dir });
    await sendAll(puts);
    await puts.end(1);
    expect(new Uint8Array(await readFile(join(dir, 'speech/big')))).toEqual(whole);
  }, 20_000);

  test('a write that fails late (after other chunks were answered) fails the file: never renamed, no part left', async () => {
    await mkdir(join(dir, 'speech'), { recursive: true });
    await writeFile(join(dir, 'speech/big'), 'old');
    const puts = new Puts({
      open: flaky(offset => (offset === 70 * chunk.length ? 'fail' : offset === 5 * chunk.length ? 'slow' : 'ok')),
    });
    await puts.begin(1, { ...file, dir });
    // The chunks past the failing one may be refused as soon as the failure is seen; either way nothing becomes the file.
    await Promise.allSettled(Array.from({ length: count }, () => puts.chunk(1, chunk)));
    await expect(puts.end(1)).rejects.toBeInstanceOf(BulkError);
    expect(await readFile(join(dir, 'speech/big'), 'utf8')).toBe('old');
    expect(await readdir(join(dir, 'speech'))).toEqual(['big']);
  }, 20_000);

  test('a failing write on the last chunk, with end asked at once, fails the file', async () => {
    const small = whole.subarray(0, chunk.length * 3);
    const puts = new Puts({ open: flaky(offset => (offset === 2 * chunk.length ? 'fail' : 'ok')) });
    await puts.begin(1, { dir, name: 'speech/small', bytes: small.length, sha256: sha(small) });
    for (let at = 0; at < 3; at += 1) await puts.chunk(1, chunk);
    await expect(puts.end(1)).rejects.toBeInstanceOf(BulkError);
    expect(await readdir(join(dir, 'speech'))).toEqual([]);
  });
});

describe('parts a dead host left are swept (M1)', () => {
  test('stale <name>.part-* files in the folder are removed at the first put there; fresh ones, other files and a link are not touched', async () => {
    await mkdir(join(dir, 'speech'), { recursive: true });
    const old = new Date(Date.now() - 3600_000);
    const stale = ['encoder.part-0123456789ab', 'decoder.part-ba9876543210'];
    for (const name of stale) {
      await writeFile(join(dir, 'speech', name), 'half a model');
      await utimes(join(dir, 'speech', name), old, old);
    }
    await writeFile(join(dir, 'speech/keep'), 'a model');
    await utimes(join(dir, 'speech/keep'), old, old);
    await writeFile(join(dir, 'speech/odd.part-zz'), 'not one of ours');
    await utimes(join(dir, 'speech/odd.part-zz'), old, old);
    await symlink(join(dir, 'speech/keep'), join(dir, 'speech/link.part-aaaaaaaaaaaa'));
    const puts = new Puts();
    await Bun.sleep(30); // file times are read from a coarse kernel clock that can trail this one by a few ms
    // A part that is newer than this lane started (another put of this lane, or a host still alive) stays.
    await writeFile(join(dir, 'speech/new.part-111111111111'), 'in progress');
    const bytes = new Uint8Array(10);
    await puts.begin(1, { dir, name: 'speech/model', bytes: 10, sha256: sha(bytes) });
    const left = (await readdir(join(dir, 'speech'))).sort();
    expect(left.filter(name => stale.includes(name))).toEqual([]);
    expect(left).toContain('keep');
    expect(left).toContain('odd.part-zz');
    expect(left).toContain('link.part-aaaaaaaaaaaa');
    expect(left).toContain('new.part-111111111111');
    await puts.abort(1);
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

  test('a folder is swept once per lane, and only so many entries are looked at', async () => {
    await mkdir(join(dir, 'speech'), { recursive: true });
    const old = new Date(Date.now() - 3600_000);
    const puts = new Puts({ nowMs: () => Date.now() });
    const bytes = new Uint8Array(1);
    await puts.begin(1, { dir, name: 'speech/a', bytes: 1, sha256: sha(bytes) });
    // Made after the first put: not swept by a second put in the same folder (once per lane).
    await writeFile(join(dir, 'speech/late.part-222222222222'), 'x');
    await utimes(join(dir, 'speech/late.part-222222222222'), old, old);
    await puts.begin(2, { dir, name: 'speech/b', bytes: 1, sha256: sha(bytes) });
    expect(await readdir(join(dir, 'speech'))).toContain('late.part-222222222222');
    expect(SWEEP_MAX_ENTRIES).toBeGreaterThan(0);
    await puts.abortAll();
  });
});
