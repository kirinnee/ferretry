import { expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/define.ts';
import { MAX_STATE_TAIL_BYTES } from '../../../contract/ports/state.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { checkedJsonlBytes, readCheckedJsonl } from '../../../host/state/checked-records.ts';
import { MemoryStateFolder } from '../../../testing/state.ts';

const Log = defineState({
  name: 'log',
  path: '*/log.jsonl',
  store: 'jsonl',
  format: 1,
  schema: z.object({ n: z.number() }),
});
const Json = defineState({ name: 'doc', path: 'doc.json', store: 'json', format: 1 });
const Required = defineState({ name: 'required', path: 'required.jsonl', store: 'jsonl', format: 1, required: true });
const bytes = (text: string) => new TextEncoder().encode(text);
const line = '{"format":1,"n":1}\n';

for (const kind of ['host', 'test'] as const) {
  test(`U checked records preserve absence, bad first lines and torn tails: ${kind}`, async () => {
    const fs = createMemoryHostFs();
    const folder = new MemoryStateFolder();
    const port =
      kind === 'host'
        ? createStatePort({ home: '/fixture', pluginId: 'demo', files: [Log, Json, Required], fs })
        : folder.port([Log, Json, Required]);
    const seed = (text: string) =>
      kind === 'host' ? fs.seed('/fixture/state/demo/a/log.jsonl', text) : folder.plant(Log, text, 'a');
    expect(await port.checkedRecords(Log, { name: 'a', maxBytes: 1024 })).toEqual({ ok: true, value: undefined });
    seed('');
    expect(await port.checkedRecords(Log, { name: 'a', maxBytes: 1024 })).toEqual({
      ok: true,
      value: { records: [], unreadable: 0 },
    });
    seed(`${line}bad\n{"format":1,"n":`);
    expect(await port.checkedRecords(Log, { name: 'a', maxBytes: 1024 })).toEqual({
      ok: true,
      value: { records: [{ n: 1 }], unreadable: 2, tornTail: true },
    });
    seed('{"format":99}\n{"format":1,"n":"bad"}\n');
    expect(await port.checkedRecords(Log, { name: 'a', maxBytes: 1024 })).toEqual({
      ok: true,
      value: { records: [], unreadable: 2 },
    });
    seed(line);
    expect((await port.checkedRecords(Log, { name: 'a', maxBytes: line.length })).ok).toBe(true);
    expect((await port.checkedRecords(Log, { name: 'a', maxBytes: 5 })).ok).toBe(false);
    expect((await port.checkedRecords(Required, { maxBytes: 1024 })).ok).toBe(false);
    await expect(port.checkedRecords(Json, { maxBytes: 1024 })).rejects.toThrow('jsonl');
    for (const maxBytes of [0, 1.5, MAX_STATE_TAIL_BYTES + 1])
      await expect(port.checkedRecords(Log, { name: 'a', maxBytes })).rejects.toThrow('checked records read');
  });
}

const Critical = defineState({ name: 'critical', path: '*/critical.jsonl', store: 'jsonl', format: 1 });

test('U a checked read is only a look: over its limit, or on a fault, it marks nothing damaged', async () => {
  const disk = createMemoryHostFs();
  let broken = false;
  const fs = {
    ...disk,
    readTail: async (...args: Parameters<typeof disk.readTail>) => {
      if (broken) throw new Error('disk failure');
      return await disk.readTail(...args);
    },
  };
  const port = createStatePort({ home: '/fixture', pluginId: 'demo', files: [Critical], fs });
  disk.seed('/fixture/state/demo/a/critical.jsonl', '{"format":1}\n'.repeat(10));
  expect((await port.checkedRecords(Critical, { name: 'a', maxBytes: 20 })).ok).toBe(false);
  broken = true;
  expect((await port.checkedRecords(Critical, { name: 'a', maxBytes: 1024 })).ok).toBe(false);
  expect(port.damaged()).toEqual([]);
  broken = false;
  expect((await port.checkedRecords(Critical, { name: 'a', maxBytes: 1024 })).ok).toBe(true);
  expect((await port.records(Critical, 'a')).records).toHaveLength(10);
});

test('U a link or a folder where the log should be is a fault, never an absent log', async () => {
  const fs = createMemoryHostFs();
  fs.seed('/fixture/state/demo/a/log.jsonl/inside', 'x');
  const host = createStatePort({ home: '/fixture', pluginId: 'demo', files: [Log], fs });
  expect((await host.checkedRecords(Log, { name: 'a', maxBytes: 1024 })).ok).toBe(false);
  for (const plant of [
    (folder: MemoryStateFolder) => folder.symlinks.set('a/log.jsonl', '/elsewhere'),
    (folder: MemoryStateFolder) => folder.directories.set('a/log.jsonl', { mode: 0o700, modifiedMs: 0 }),
  ]) {
    const folder = new MemoryStateFolder();
    plant(folder);
    const read = await folder.port([Log]).checkedRecords(Log, { name: 'a', maxBytes: 1024 });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.reason).toBe('io');
  }
});

test('U a checked read bounds IO and never mistakes an IO failure for an absent file', async () => {
  const fs = createMemoryHostFs();
  const read = await readCheckedJsonl(
    {
      ...fs,
      readTail: async (_path, maxBytes) => {
        expect(maxBytes).toBe(11);
        throw new Error('disk failure');
      },
    },
    Log,
    '/log',
    'log',
    10,
  );
  expect(read.ok).toBe(false);
  if (!read.ok) expect(read.error.reason).toBe('io');
  expect(checkedJsonlBytes(Log, 'log', bytes('bad'), 10, 5).ok).toBe(false);
});

test('U checked reads retain schema-valid final JSON without its optional newline', () => {
  expect(checkedJsonlBytes(Log, 'log', bytes(line.trim()), 1024)).toEqual({
    ok: true,
    value: { records: [{ n: 1 }], unreadable: 0 },
  });
});
