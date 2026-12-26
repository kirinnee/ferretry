import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineState } from '../../../contract/define.ts';
import type { StatePort } from '../../../contract/ports.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { MemoryStateFolder } from '../../../testing/state.ts';

const Log = defineState({ name: 'log', path: 'log.jsonl', store: 'jsonl', format: 1 });
const Doc = defineState({ name: 'doc', path: 'doc.json', store: 'json', format: 1 });
const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

interface World {
  readonly port: StatePort;
  readonly seed: (text: string) => Promise<void>;
  readonly read: () => Promise<string>;
  readonly cleanup: () => Promise<void>;
}

async function worldOf(kind: 'host memory' | 'host disk' | 'test host'): Promise<World> {
  if (kind === 'test host') {
    const folder = new MemoryStateFolder();
    return {
      port: folder.port([Log, Doc]),
      seed: async text => folder.plant(Log, text),
      read: async () => folder.files.get('log.jsonl') ?? '',
      cleanup: async () => {},
    };
  }
  if (kind === 'host memory') {
    const fs = createMemoryHostFs();
    return {
      port: createStatePort({ home: '/fixture', pluginId: 'demo', files: [Log, Doc], fs }),
      seed: async text => fs.seed('/fixture/state/demo/log.jsonl', text),
      read: async () => (await fs.readText('/fixture/state/demo/log.jsonl')) ?? '',
      cleanup: async () => {},
    };
  }
  const home = await mkdtemp(join(tmpdir(), 'kernel-append-all-'));
  await mkdir(join(home, 'state/demo'), { recursive: true });
  return {
    port: createStatePort({ home, pluginId: 'demo', files: [Log, Doc], fs: createNodeHostFs() }),
    seed: async text => {
      await writeFile(join(home, 'state/demo/log.jsonl'), text);
    },
    read: async () => await readFile(join(home, 'state/demo/log.jsonl'), 'utf8'),
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}

for (const kind of ['host memory', 'host disk', 'test host'] as const) {
  test(`U appendAll adds every record in one write, says where they sit, and encodedBytes counted them before: ${kind}`, async () => {
    const { port, read, cleanup } = await worldOf(kind);
    try {
      const entries = [{ n: 1 }, { n: 2, text: '🙂' }, { n: 3 }];
      const size = port.encodedBytes(Log, entries);
      const first = await port.appendAll(Log, entries);
      expect(first).toEqual({ offset: 0, end: size });
      const text = await read();
      expect(bytes(text)).toBe(size);
      expect(text.split('\n').filter(line => line !== '')).toHaveLength(3);
      const second = await port.appendAll(Log, [{ n: 4 }]);
      expect(second).toEqual({ offset: size, end: size + port.encodedBytes(Log, [{ n: 4 }]) });
      expect((await port.records(Log)).records.map(record => (record as { n: number }).n)).toEqual([1, 2, 3, 4]);
    } finally {
      await cleanup();
    }
  });

  test(`U appendAll with no record writes nothing, says where the file ends and cuts a torn last line: ${kind}`, async () => {
    const { port, seed, read, cleanup } = await worldOf(kind);
    try {
      const whole = '{"format":1,"n":1}\n';
      await seed(`${whole}{"format":1,"n":2`);
      const placed = await port.appendAll(Log, []);
      expect(placed).toEqual({ offset: bytes(whole), end: bytes(whole) });
      expect(await read()).toBe(whole);
      // nothing to cut and nothing to add: still where the file ends
      expect(await port.appendAll(Log, [])).toEqual({ offset: bytes(whole), end: bytes(whole) });
    } finally {
      await cleanup();
    }
  });

  test(`U appendAll closes a complete last line that had no newline, and the offset is after the newline: ${kind}`, async () => {
    const { port, seed, read, cleanup } = await worldOf(kind);
    try {
      const open = '{"format":1,"n":1}';
      await seed(open);
      const placed = await port.appendAll(Log, [{ n: 2 }]);
      expect(placed.offset).toBe(bytes(open) + 1);
      expect(placed.end).toBe(placed.offset + port.encodedBytes(Log, [{ n: 2 }]));
      expect(await read()).toBe(`${open}\n{"format":1,"n":2}\n`);
    } finally {
      await cleanup();
    }
  });
}

test('U appendAll makes the folders above a file that does not exist yet', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kernel-append-all-fresh-'));
  try {
    const port = createStatePort({ home, pluginId: 'demo', files: [Log], fs: createNodeHostFs() });
    const placed = await port.appendAll(Log, [{ n: 1 }]);
    expect(placed.offset).toBe(0);
    expect(await readFile(join(home, 'state/demo/log.jsonl'), 'utf8')).toBe('{"format":1,"n":1}\n');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('U appendAll creates the file for no record at all', async () => {
  const { port, read, cleanup } = await worldOf('host disk');
  try {
    expect(await port.appendAll(Log, [])).toEqual({ offset: 0, end: 0 });
    expect(await read()).toBe('');
  } finally {
    await cleanup();
  }
});

for (const kind of ['host memory', 'host disk', 'test host'] as const) {
  test(`U only a jsonl file is appended to, and encodedBytes refuses what an append would: ${kind}`, async () => {
    const { port, cleanup } = await worldOf(kind);
    try {
      await expect(port.appendAll(Doc, [{ a: 1 }])).rejects.toThrow('only a jsonl file');
      expect(() => port.encodedBytes(Doc, [{ a: 1 }])).toThrow('only a jsonl file');
    } finally {
      await cleanup();
    }
  });
}

for (const kind of ['host memory', 'host disk'] as const) {
  test(`U a record over the cap is refused before anything is written: ${kind}`, async () => {
    const { port, read, cleanup } = await worldOf(kind);
    try {
      const huge = { text: 'x'.repeat(1024 * 1024 + 1) };
      expect(() => port.encodedBytes(Log, [huge])).toThrow();
      await expect(port.appendAll(Log, [{ n: 1 }, huge])).rejects.toThrow();
      expect(await read().catch(() => '')).toBe('');
    } finally {
      await cleanup();
    }
  });
}
