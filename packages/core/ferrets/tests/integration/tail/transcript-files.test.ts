/** The transcript file adapter on a real folder: positioned bounded reads, behind the kernel's descriptor fence, no link followed anywhere. */
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
/** A fresh folder, resolved the way the host resolves its homes (a temp folder may itself sit behind a link). */
const folder = async (): Promise<string> => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ferretry-tail-files-')));
  parents.push(parent);
  return parent;
};
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('transcript files on disk', () => {
  test('the source generation is stable for the opened object and changes with its birth time', async () => {
    let birth: bigint | undefined = 3n;
    const files = nodeTranscriptFiles({
      roots: ['/demo'],
      pinner: {
        pin: async () => ({
          open: async () => ({
            metadata: { type: 'file', size: 1 },
            identities: [{ dev: 1n, ino: 2n, ...(birth === undefined ? {} : { birthNs: birth }) }],
            read: async () => new Uint8Array([10]),
            close: async () => undefined,
          }),
          close: async () => undefined,
        }),
      } as never,
    });
    const source = async (from = 0) => {
      const result = await files.read('/demo/a.jsonl', from, 1);
      if (!result.ok) throw new Error('invented descriptor unexpectedly refused');
      return result.value.sourceId;
    };
    const first = await source();
    expect(first).toMatch(/^[a-f0-9]{16}$/);
    expect(await source(1)).toBe(first);
    birth = 4n;
    expect(await source()).not.toBe(first);
    birth = 0n;
    expect(await source()).toBeUndefined();
    birth = undefined;
    expect(await source()).toBeUndefined();
  });
  test('reads from a byte position, at most `max` bytes, and says how big the file is and which object it is', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, '0123456789');
    const files = nodeTranscriptFiles({ roots: [dir] });
    const read = await files.read(file, 2, 4);
    expect(read.ok && text(read.value.bytes)).toBe('2345');
    expect(read.ok && read.value.size).toBe(10);
    await appendFile(file, 'abc');
    const grown = await files.read(file, 10, 100);
    expect(grown.ok && text(grown.value.bytes)).toBe('abc');
    // The same object after an append, another one after the file is replaced by a different file of the same name.
    const identity = (result: Awaited<ReturnType<typeof files.read>>): string =>
      result.ok ? result.value.identity : '';
    expect(identity(grown)).toBe(identity(read));
    await writeFile(join(dir, 'b.jsonl'), 'replacement');
    await rename(join(dir, 'b.jsonl'), file);
    expect(identity(await files.read(file, 0, 4))).not.toBe(identity(read));
  });

  test('a position at or past the end reads nothing and still says the size (so a shrunk file is seen)', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, 'abc');
    const files = nodeTranscriptFiles({ roots: [dir] });
    expect(await files.read(file, 3, 10)).toMatchObject({ ok: true, value: { size: 3 } });
    const past = await files.read(file, 99, 10);
    expect(past.ok && past.value.bytes.length).toBe(0);
    expect(past.ok && past.value.size).toBe(3);
  });

  test('a file in nested folders reads; one that is not there is missing', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'projects', 'oak'), { recursive: true });
    await writeFile(join(dir, 'projects', 'oak', 'a.jsonl'), 'nested');
    const files = nodeTranscriptFiles({ roots: [dir] });
    const read = await files.read(join(dir, 'projects', 'oak', 'a.jsonl'), 0, 100);
    expect(read.ok && text(read.value.bytes)).toBe('nested');
    expect(await files.read(join(dir, 'projects', 'oak', 'none.jsonl'), 0, 10)).toEqual({
      ok: false,
      error: 'missing',
    });
    expect(await files.read(join(dir, 'nowhere', 'none.jsonl'), 0, 10)).toEqual({ ok: false, error: 'missing' });
  });

  test('a link at the leaf and a link at a PARENT folder are both refused, and a swapped-in parent link reaches nothing', async () => {
    const dir = await folder();
    const outside = await folder();
    await writeFile(join(outside, 'secret.jsonl'), 'not yours');
    await mkdir(join(dir, 'projects'));
    await writeFile(join(dir, 'projects', 'real.jsonl'), 'x');
    await symlink(join(dir, 'projects', 'real.jsonl'), join(dir, 'projects', 'leaf.jsonl'));
    await symlink(outside, join(dir, 'projects', 'linked'));
    const files = nodeTranscriptFiles({ roots: [dir] });
    expect(await files.read(join(dir, 'projects', 'leaf.jsonl'), 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read(join(dir, 'projects', 'linked', 'secret.jsonl'), 0, 100)).toEqual({
      ok: false,
      error: 'unreadable',
    });
    // The folder the path named when it was checked is replaced by a link to elsewhere: the next read still reaches nothing.
    await mkdir(join(dir, 'oak'));
    await writeFile(join(dir, 'oak', 'secret.jsonl'), 'mine');
    expect((await files.read(join(dir, 'oak', 'secret.jsonl'), 0, 100)).ok).toBe(true);
    await rename(join(dir, 'oak'), join(dir, 'oak-moved'));
    await symlink(outside, join(dir, 'oak'));
    expect(await files.read(join(dir, 'oak', 'secret.jsonl'), 0, 100)).toEqual({ ok: false, error: 'unreadable' });
  });

  test('a folder, a relative path, a path outside every home, and the home itself are unreadable; the nearest home is used', async () => {
    const dir = await folder();
    const other = await folder();
    await mkdir(join(dir, 'folder.jsonl'));
    await writeFile(join(other, 'a.jsonl'), 'elsewhere');
    await mkdir(join(dir, 'inner'));
    await writeFile(join(dir, 'inner', 'a.jsonl'), 'inner');
    const files = nodeTranscriptFiles({ roots: [dir, `${join(dir, 'inner')}/`] });
    expect(await files.read(join(dir, 'folder.jsonl'), 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read('relative.jsonl', 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read(join(other, 'a.jsonl'), 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read(`${dir}/`, 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    const inner = await files.read(join(dir, 'inner', 'a.jsonl'), 0, 10);
    expect(inner.ok && text(inner.value.bytes)).toBe('inner');
  });

  test('a path that climbs out of the home, repeats a separator or names the current folder is refused, even though it starts with the home', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'inner'));
    await writeFile(join(dir, 'inner', 'a.jsonl'), 'inside');
    const sibling = `${dir}-sibling`;
    await mkdir(sibling);
    parents.push(sibling);
    await writeFile(join(sibling, 'a.jsonl'), 'outside');
    const files = nodeTranscriptFiles({ roots: [dir] });
    const refused = { ok: false, error: 'unreadable' } as const;
    expect(await files.read(`${dir}/../${sibling.split('/').at(-1)}/a.jsonl`, 0, 10)).toEqual(refused);
    expect(await files.read(`${dir}/inner/../inner/a.jsonl`, 0, 10)).toEqual(refused);
    expect(await files.read(`${dir}/./inner/a.jsonl`, 0, 10)).toEqual(refused);
    expect(await files.read(`${dir}//inner/a.jsonl`, 0, 10)).toEqual(refused);
    const plain = await files.read(`${dir}/inner/a.jsonl`, 0, 10);
    expect(plain.ok && text(plain.value.bytes)).toBe('inside');
  });

  test('a read or a close that fails is a value, never a throw', async () => {
    const broken = (over: Record<string, unknown>) => ({
      pin: async () => ({
        close: async () => {
          throw new Error('EBADF');
        },
        open: async () => ({
          metadata: { type: 'file', size: 5 },
          identities: [],
          read: async () => {
            throw new Error('EIO');
          },
          close: async () => {
            throw new Error('EBADF');
          },
          ...over,
        }),
      }),
    });
    const files = (over: Record<string, unknown>) =>
      nodeTranscriptFiles({ roots: ['/x'], pinner: broken(over) as never });
    expect(await files({}).read('/x/a.jsonl', 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    // A file that grew past what one read may take, or whose bytes the walk will not hand over, is unreadable.
    expect(await files({ read: async () => undefined }).read('/x/a.jsonl', 0, 10)).toEqual({
      ok: false,
      error: 'unreadable',
    });
    // Without any identity in the walk the read still names one (never undefined).
    const fine = await files({ read: async () => new Uint8Array([1]) }).read('/x/a.jsonl', 0, 10);
    expect(fine).toMatchObject({ ok: true, value: { identity: '0:0', size: 5 } });
  });

  test('a FIFO planted at the path is refused at once: the open never waits for a writer', async () => {
    const dir = await folder();
    const file = join(dir, 'opencode.db');
    const made = Bun.spawnSync(['mkfifo', file]);
    expect(made.exitCode).toBe(0);
    const files = nodeTranscriptFiles({ roots: [dir] });
    const verdict = await Promise.race([
      files.read(file, Number.MAX_SAFE_INTEGER, 0),
      new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    expect(verdict).toEqual({ ok: false, error: 'unreadable' });
  });

  test('watch wakes when the file changes, and stops when cancelled', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, 'a');
    const files = nodeTranscriptFiles({ roots: [dir] });
    const woke = new Promise<void>(resolve => {
      const stop = files.watch(file, () => {
        stop();
        resolve();
      });
    });
    await appendFile(file, 'b');
    await woke;
  });

  test('watching a file that is not there is a no-op, and a watcher that fails later says nothing', async () => {
    const files = nodeTranscriptFiles({ roots: [] });
    expect(() => files.watch('/does/not/exist.jsonl', () => undefined)()).not.toThrow();
    const watcher = Object.assign(new EventEmitter(), { close: () => undefined });
    const fake = nodeTranscriptFiles({ roots: [], watch: () => watcher as never });
    const stop = fake.watch('/x/a.jsonl', () => undefined);
    expect(() => watcher.emit('error', new Error('gone'))).not.toThrow();
    stop();
  });
});
