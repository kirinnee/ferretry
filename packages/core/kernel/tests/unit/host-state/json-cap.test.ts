import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { DEFAULT_MAX_JSON_BYTES } from '../../../host/state/format.ts';
import { SLOW_JSON_READ_MS, type SlowJsonRead } from '../../../host/state/readers.ts';
import { counterFile, memoryStore } from './support.ts';

const MIB = 1024 * 1024;
const Blob = z.strictObject({ text: z.string() });
const blobDoc = (name: string, maxBytes?: number) =>
  defineState({
    name,
    path: `${name}.json`,
    store: 'json',
    format: 1,
    schema: Blob,
    ...(maxBytes === undefined ? {} : { maxBytes }),
  });
const textOf = (bytes: number) => ({ text: 'x'.repeat(bytes) });

describe('json state: the byte cap', () => {
  test('the default is 4 MiB', () => expect(DEFAULT_MAX_JSON_BYTES).toBe(4 * MIB));

  test('a 5 MiB write is refused with a sentence naming the store, and nothing lands', async () => {
    const big = blobDoc('big');
    const { port, fs, path } = memoryStore({ files: [big] });
    const refusal = await port.write(big, textOf(5 * MIB)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(Error);
    const sentence = (refusal as Error).message;
    expect(sentence).toContain('big');
    expect(sentence).toContain('big.json');
    expect(sentence).toContain('4 MiB');
    expect(fs.snapshot().has(path('big.json'))).toBe(false);
  });

  test('an update that grows a document over the cap is refused and the old document stays', async () => {
    const big = blobDoc('big');
    const { port, fs, path } = memoryStore({ files: [big] });
    await port.write(big, textOf(10));
    const before = fs.snapshot().get(path('big.json'));
    await expect(port.update(big, () => textOf(5 * MIB))).rejects.toThrow('4 MiB');
    expect(fs.snapshot().get(path('big.json'))).toBe(before);
  });

  test('a 3 MiB write is accepted', async () => {
    const big = blobDoc('big');
    const { port } = memoryStore({ files: [big] });
    await port.write(big, textOf(3 * MIB));
    expect(await port.read(big)).toEqual({ ok: true, value: textOf(3 * MIB) });
  });

  test('a store may declare a lower cap, or a higher one', async () => {
    const small = blobDoc('small', 1024);
    const large = blobDoc('large', 8 * MIB);
    const { port } = memoryStore({ files: [small, large] });
    await expect(port.write(small, textOf(2048))).rejects.toThrow('1 KiB');
    await port.write(large, textOf(5 * MIB));
    expect((await port.read(large)).ok).toBe(true);
  });
});

describe('json state: a read over the cap is refused unread', () => {
  const spyOn = (fs: ReturnType<typeof memoryStore>['fs']) => {
    const reads: string[] = [];
    const watch = <K extends 'readText' | 'readBytes' | 'readTail' | 'streamBytes'>(name: K) => {
      const real = fs[name].bind(fs) as (...args: unknown[]) => unknown;
      (fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        reads.push(name);
        return real(...args);
      };
    };
    watch('readText');
    watch('readBytes');
    watch('readTail');
    watch('streamBytes');
    return reads;
  };

  test('a 5 MiB document on disk is refused with the store, the size and the cap; it is never read and never touched', async () => {
    const big = blobDoc('big');
    const { port, fs, path } = memoryStore({ files: [big] });
    const text = JSON.stringify({ format: 1, ...textOf(5 * MIB) });
    fs.seed(path('big.json'), text);
    const reads = spyOn(fs);
    const refusal = await port.read(big).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect((refusal as Error).message).toContain('big');
    expect((refusal as Error).message).toContain('5 MiB');
    expect((refusal as Error).message).toContain('4 MiB');
    expect(reads).toEqual([]);
    expect(fs.snapshot().get(path('big.json'))).toBe(text);
    expect(port.damaged()).toEqual([]);
  });

  test('an update on a document over the cap is refused the same way and writes nothing', async () => {
    const big = blobDoc('big');
    const { port, fs, path } = memoryStore({ files: [big] });
    const text = JSON.stringify({ format: 1, ...textOf(5 * MIB) });
    fs.seed(path('big.json'), text);
    await expect(port.update(big, () => textOf(1))).rejects.toThrow('4 MiB');
    expect(fs.snapshot().get(path('big.json'))).toBe(text);
  });

  test("a document at the store's own higher cap is read", async () => {
    const large = blobDoc('large', 8 * MIB);
    const { port, fs, path } = memoryStore({ files: [large] });
    fs.seed(path('large.json'), JSON.stringify({ format: 1, ...textOf(5 * MIB) }));
    expect((await port.read(large)).ok).toBe(true);
  });
});

describe('json state: parse time is logged', () => {
  const clockOf = (...steps: number[]) => {
    let at = 0;
    const queue = [...steps];
    return () => {
      at += queue.shift() ?? 0;
      return at;
    };
  };

  test('a 2 MiB read that takes over 20 ms logs its store id, label and size', async () => {
    const big = blobDoc('big');
    const seen: SlowJsonRead[] = [];
    // The meter is read twice per read: a gap of 25 ms between the two is the read+parse.
    const { port, fs, path } = memoryStore({
      files: [big],
      monotonicMs: clockOf(0, 25),
      onSlowJsonRead: event => seen.push(event),
    });
    fs.seed(path('big.json'), JSON.stringify({ format: 1, ...textOf(2 * MIB) }));
    expect((await port.read(big)).ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ store: 'big', label: 'state/demo/big.json' });
    expect(seen[0]?.bytes).toBeGreaterThan(2 * MIB);
    expect(seen[0]?.ms).toBe(25);
  });

  test('a read at or under 20 ms logs nothing', async () => {
    const seen: SlowJsonRead[] = [];
    const { port, fs, path } = memoryStore({
      monotonicMs: clockOf(0, SLOW_JSON_READ_MS),
      onSlowJsonRead: event => seen.push(event),
    });
    fs.seed(path('counter.json'), '{"format":2,"count":1}');
    expect((await port.read(counterFile)).ok).toBe(true);
    expect(seen).toEqual([]);
  });

  test('a missing file is not a slow read', async () => {
    const seen: SlowJsonRead[] = [];
    const { port } = memoryStore({ monotonicMs: clockOf(0, 500), onSlowJsonRead: event => seen.push(event) });
    expect((await port.read(counterFile)).ok).toBe(true);
    expect(seen).toEqual([]);
  });
});
