/** The transcript file adapter on a real folder: positioned bounded reads, a fence the path must pass, no links followed. */
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const folder = async (): Promise<string> => {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-files-'));
  parents.push(parent);
  return parent;
};
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const allow = { guard: () => true };

describe('transcript files on disk', () => {
  test('reads from a byte position, at most `max` bytes, and says how big the file is', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, '0123456789');
    const files = nodeTranscriptFiles(allow);
    const read = await files.read(file, 2, 4);
    expect(read.ok && text(read.value.bytes)).toBe('2345');
    expect(read.ok && read.value.size).toBe(10);
    await appendFile(file, 'abc');
    const grown = await files.read(file, 10, 100);
    expect(grown.ok && text(grown.value.bytes)).toBe('abc');
  });

  test('a position at or past the end reads nothing and still says the size (so a shrunk file is seen)', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, 'abc');
    const files = nodeTranscriptFiles(allow);
    expect(await files.read(file, 3, 10)).toMatchObject({ ok: true, value: { size: 3 } });
    const past = await files.read(file, 99, 10);
    expect(past.ok && past.value.bytes.length).toBe(0);
    expect(past.ok && past.value.size).toBe(3);
  });

  test('a file that is not there is missing; one that is not a plain file, a link, a relative path or a refused path is unreadable', async () => {
    const dir = await folder();
    const real = join(dir, 'real.jsonl');
    await writeFile(real, 'x');
    await symlink(real, join(dir, 'link.jsonl'));
    await mkdir(join(dir, 'folder.jsonl'));
    const files = nodeTranscriptFiles(allow);
    expect(await files.read(join(dir, 'none.jsonl'), 0, 10)).toEqual({ ok: false, error: 'missing' });
    expect(await files.read(join(dir, 'link.jsonl'), 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read(join(dir, 'folder.jsonl'), 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    expect(await files.read('relative.jsonl', 0, 10)).toEqual({ ok: false, error: 'unreadable' });
    const fenced = nodeTranscriptFiles({ guard: async file => file !== real });
    expect(await fenced.read(real, 0, 10)).toEqual({ ok: false, error: 'unreadable' });
  });

  test('a read or a close that fails is a value, never a throw', async () => {
    const handle = {
      stat: async () => ({ isFile: () => true, size: 5 }),
      read: async () => {
        throw new Error('EIO');
      },
      close: async () => {
        throw new Error('EBADF');
      },
    };
    const files = nodeTranscriptFiles({ ...allow, open: async () => handle as never });
    expect(await files.read('/x/a.jsonl', 0, 10)).toEqual({ ok: false, error: 'unreadable' });
  });

  test('watch wakes when the file changes, and stops when cancelled', async () => {
    const dir = await folder();
    const file = join(dir, 'a.jsonl');
    await writeFile(file, 'a');
    const files = nodeTranscriptFiles(allow);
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
    const files = nodeTranscriptFiles(allow);
    expect(() => files.watch('/does/not/exist.jsonl', () => undefined)()).not.toThrow();
    const watcher = Object.assign(new EventEmitter(), { close: () => undefined });
    const fake = nodeTranscriptFiles({ ...allow, watch: () => watcher as never });
    const stop = fake.watch('/x/a.jsonl', () => undefined);
    expect(() => watcher.emit('error', new Error('gone'))).not.toThrow();
    stop();
  });
});
