import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineState } from '../../../contract/define.ts';
import { MAX_STATE_RANGE_BYTES, type StatePort } from '../../../contract/ports.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { MemoryStateFolder } from '../../../testing/state.ts';

const Log = defineState({ name: 'log', path: 'log.jsonl', store: 'jsonl', format: 1 });
const one = '{"format":1,"n":1}';
const two = '{"format":1,"n":2,"text":"🙂"}';
const three = '{"format":1,"n":3}';
const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

interface World {
  readonly port: StatePort;
  readonly seed: (text: string) => Promise<void>;
  readonly cleanup: () => Promise<void>;
}

async function worldOf(kind: 'host memory' | 'host disk' | 'test host'): Promise<World> {
  if (kind === 'test host') {
    const folder = new MemoryStateFolder();
    return {
      port: folder.port([Log]),
      seed: async text => folder.plant(Log, text),
      cleanup: async () => {},
    };
  }
  if (kind === 'host memory') {
    const fs = createMemoryHostFs();
    return {
      port: createStatePort({ home: '/fixture', pluginId: 'demo', files: [Log], fs }),
      seed: async text => fs.seed('/fixture/state/demo/log.jsonl', text),
      cleanup: async () => {},
    };
  }
  const home = await mkdtemp(join(tmpdir(), 'kernel-range-window-'));
  await mkdir(join(home, 'state/demo'), { recursive: true });
  return {
    port: createStatePort({ home, pluginId: 'demo', files: [Log], fs: createNodeHostFs() }),
    seed: async text => {
      await writeFile(join(home, 'state/demo/log.jsonl'), text);
    },
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}

for (const kind of ['host memory', 'host disk', 'test host'] as const) {
  test(`U range answers the whole lines of a window with where each sits: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\n${two}\n${three}\n`);
      const at = [0, bytes(one) + 1, bytes(one) + 1 + bytes(two) + 1];

      const all = await port.range(Log, { offset: 0, length: 4096 });

      expect(all?.lines).toEqual([
        { value: { n: 1 }, offset: at[0] as number, length: bytes(one) },
        { value: { n: 2, text: '🙂' }, offset: at[1] as number, length: bytes(two) },
        { value: { n: 3 }, offset: at[2] as number, length: bytes(three) },
      ]);
      expect(all?.next).toBe(bytes(`${one}\n${two}\n${three}\n`));
      expect(all?.end).toBe(true);
      expect(all?.unreadable).toBe(0);
      expect(all?.version.size).toBe(bytes(`${one}\n${two}\n${three}\n`));
      // Exactly one line: its bytes and the newline that ends it.
      const middle = await port.range(Log, { offset: at[1] as number, length: bytes(two) + 1 });
      expect(middle?.lines.map(line => line.value)).toEqual([{ n: 2, text: '🙂' }]);
      expect(middle?.next).toBe(at[2] as number);
      expect(middle?.end).toBe(false);
    } finally {
      await cleanup();
    }
  });

  test(`U range leaves the line its window cuts for the next window: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\n${two}\n${three}\n`);

      const cut = await port.range(Log, { offset: 0, length: bytes(one) + 1 + bytes(two) });
      expect(cut?.lines.map(line => line.value)).toEqual([{ n: 1 }]);
      expect(cut?.next).toBe(bytes(one) + 1);
      expect(cut?.end).toBe(false);
      // Not one whole line fits: nothing, and the cursor has not moved.
      const none = await port.range(Log, { offset: 0, length: 5 });
      expect(none?.lines).toEqual([]);
      expect(none?.next).toBe(0);
      expect(none?.end).toBe(false);
    } finally {
      await cleanup();
    }
  });

  test(`U range counts a last line with no newline only if it parses, and a torn one is not a line: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\n${three}`);
      const whole = await port.range(Log, { offset: 0, length: 4096 });
      expect(whole?.lines.map(line => line.value)).toEqual([{ n: 1 }, { n: 3 }]);
      expect(whole?.end).toBe(true);
      expect(whole?.next).toBe(bytes(`${one}\n${three}`));

      await seed(`${one}\n{"format":1,"n"`);
      const torn = await port.range(Log, { offset: 0, length: 4096 });
      expect(torn?.lines.map(line => line.value)).toEqual([{ n: 1 }]);
      expect(torn?.unreadable).toBe(0);
      expect(torn?.end).toBe(true);
      expect(torn?.next).toBe(bytes(one) + 1);
    } finally {
      await cleanup();
    }
  });

  test(`U range passes a bad line, counts it, and keeps its place: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\nnot json\n${three}\n`);

      const read = await port.range(Log, { offset: 0, length: 4096 });

      expect(read?.lines.map(line => [line.value, line.offset])).toEqual([
        [{ n: 1 }, 0],
        [{ n: 3 }, bytes(one) + 1 + bytes('not json') + 1],
      ]);
      expect(read?.unreadable).toBe(1);
    } finally {
      await cleanup();
    }
  });

  test(`U range of an absent file or past its end is nothing, and bad bounds are refused: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      expect(await port.range(Log, { offset: 0, length: 10 })).toBeUndefined();
      await seed(`${one}\n`);
      const past = await port.range(Log, { offset: 10_000, length: 10 });
      expect(past?.lines).toEqual([]);
      expect(past?.end).toBe(true);
      await expect(port.range(Log, { offset: 0, length: 0 })).rejects.toThrow(TypeError);
      await expect(port.range(Log, { offset: 0, length: MAX_STATE_RANGE_BYTES + 1 })).rejects.toThrow(TypeError);
      await expect(port.range(Log, { offset: -1, length: 10 })).rejects.toThrow(TypeError);
    } finally {
      await cleanup();
    }
  });

  test(`U append answers where the line landed, and the version moves with it: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\n`);
      const before = await port.version(Log);

      const placed = await port.append(Log, { n: 2, text: '🙂' });

      expect(placed.offset).toBe(bytes(one) + 1);
      const read = await port.range(Log, { offset: placed.offset, length: placed.length + 1 });
      expect(read?.lines).toEqual([{ value: { n: 2, text: '🙂' }, offset: placed.offset, length: placed.length }]);
      expect(read?.version.etag).not.toBe(before?.etag);
      expect(read?.version.size).toBe(placed.offset + placed.length + 1);
    } finally {
      await cleanup();
    }
  });
}

for (const kind of ['host memory', 'host disk'] as const) {
  test(`U append lands after a complete last line with no newline and in place of a torn one: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      await seed(`${one}\n${two}`);
      const closed = await port.append(Log, { n: 3 });
      expect(closed.offset).toBe(bytes(`${one}\n${two}`) + 1);

      await seed(`${one}\n{"format":1,"n"`);
      const replaced = await port.append(Log, { n: 3 });
      expect(replaced.offset).toBe(bytes(one) + 1);
      const read = await port.range(Log, { offset: 0, length: 4096 });
      expect(read?.lines.map(line => [line.value, line.offset])).toEqual([
        [{ n: 1 }, 0],
        [{ n: 3 }, replaced.offset],
      ]);
    } finally {
      await cleanup();
    }
  });
}

test('U range reads no more from disk than its window, however large the file', async () => {
  const fs = createMemoryHostFs();
  const asked: number[] = [];
  const spied = {
    ...fs,
    readRange: async (path: string, offset: number, length: number) => {
      const read = await fs.readRange(path, offset, length);
      asked.push(read?.bytes.byteLength ?? 0);
      return read;
    },
    readBytes: async () => {
      throw new Error('a range never reads the whole file');
    },
    streamBytes: async () => {
      throw new Error('a range never streams the file');
    },
  };
  const port = createStatePort({ home: '/fixture', pluginId: 'demo', files: [Log], fs: spied });
  fs.seed('/fixture/state/demo/log.jsonl', `${one}\n`.repeat(50_000));

  const read = await port.range(Log, { offset: 0, length: 64 * 1024 });

  expect(asked).toEqual([64 * 1024]);
  expect(read?.lines.length).toBeGreaterThan(3000);
  expect(read?.end).toBe(false);
});

const withoutFormat = ({ format: _format, ...rest }: { format: number }): unknown => rest;
const four = '{"format":1,"n":4,"text":"héllo 🙂"}';

for (const kind of ['host memory', 'host disk', 'test host'] as const) {
  // The disk matrix intentionally makes about 11,000 real reads; its harness deadline is not a speed assertion.
  test(
    `U no window, however it is cut, yields a partial record or a line off its own bytes: ${kind}`,
    async () => {
      const { port, seed, cleanup } = await worldOf(kind);
      try {
        const whole = [one, two, three];
        const starts = [0, bytes(one) + 1, bytes(one) + 1 + bytes(two) + 1];
        const known = new Map(
          whole.map((text, at) => [
            starts[at] as number,
            { length: bytes(text), value: withoutFormat(JSON.parse(text) as { format: number }) },
          ]),
        );
        // A crash cut a fourth record short at every byte of it (inside the multi-byte characters too).
        for (let cut = 0; cut < bytes(four); cut += 1) {
          const torn = new TextDecoder('utf-8', { fatal: false }).decode(
            new TextEncoder().encode(four).subarray(0, cut),
          );
          const text = `${whole.join('\n')}\n${cut === 0 ? '' : torn}`;
          // The decode of a cut inside a character is not the same bytes: only whole characters are tried as text.
          if (new TextEncoder().encode(torn).byteLength !== cut) continue;
          await seed(text);
          for (const offset of starts) {
            for (let length = 1; length <= bytes(text) + 2; length += 1) {
              const read = await port.range(Log, { offset, length: Math.min(length, MAX_STATE_RANGE_BYTES) });
              for (const line of read?.lines ?? []) {
                const expected = known.get(line.offset);
                expect(expected).toBeDefined();
                expect(line.length).toBe(expected?.length as number);
                expect({ ...(line.value as object) }).toEqual(expected?.value as object);
              }
              const seen = (read?.lines ?? []).length;
              expect((read?.lines ?? []).map(line => line.offset)).toEqual(
                starts.filter(start => start >= offset).slice(0, seen),
              );
              // The cursor is always where a line begins: the cut one is picked up whole by the next window.
              expect([...starts, bytes(`${whole.join('\n')}\n`)]).toContain(read?.next as number);
            }
          }
        }
      } finally {
        await cleanup();
      }
    },
    kind === 'host disk' ? 30_000 : undefined,
  );
}

for (const kind of ['host memory', 'host disk'] as const) {
  test(`U after a crash mid-append, the next append's place is exactly the real end: ${kind}`, async () => {
    const { port, seed, cleanup } = await worldOf(kind);
    try {
      const line = '{"format":1,"n":4,"text":"héllo"}';
      const complete = new TextEncoder().encode(line);
      for (let cut = 0; cut <= complete.byteLength; cut += 1) {
        const partial = new TextDecoder().decode(complete.subarray(0, cut));
        if (new TextEncoder().encode(partial).byteLength !== cut) continue;
        await seed(`${one}\n${partial}`);

        const placed = await port.append(Log, { n: 9 });
        const version = await port.version(Log);

        // Never past the real end: the placed line and its newline are exactly what the file now ends with.
        expect(placed.offset + placed.length + 1).toBe(version?.size as number);
        const read = await port.range(Log, { offset: 0, length: 4096 });
        const kept = cut === complete.byteLength ? [{ n: 1 }, { n: 4, text: 'héllo' }] : [{ n: 1 }];
        expect(read?.lines.map(entry => entry.value)).toEqual([...kept, { n: 9 }]);
        const last = read?.lines.at(-1);
        expect([last?.offset, last?.length]).toEqual([placed.offset, placed.length]);
        // And the one after it lands exactly after it.
        const next = await port.append(Log, { n: 10 });
        expect(next.offset).toBe(placed.offset + placed.length + 1);
      }
    } finally {
      await cleanup();
    }
  });
}
