import { expect, test } from 'bun:test';
import type { TranslatorInput } from '../../../../contract/index.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, ferret, sqliteDouble } from '../tail-log/support.ts';
import { literalMasker } from './masking.ts';

const subject = () => {
  const db = sqliteDouble();
  const time = clock();
  const writer = createTailLogWriter({ db, clock: time, limits: { events: 1, bytes: 1 << 20, delayMs: 100 } });
  const deps = {
    ferret: ferret('oak'),
    boot: 'first',
    clock: time,
    log: writer,
    masker: literalMasker(),
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
    translator: {
      harness: 'invented',
      translate: ({ input }: TranslatorInput<never>) => ({
        records:
          input.source === 'transcript' && input.bytes.length > 0
            ? [{ recordId: 'complete', kind: 'assistant-text' as const, text: 'invented complete line' }]
            : [],
        registers: [],
        gaps: [],
        proofs: [],
        cursor: '',
        consumed: input.source === 'transcript' ? input.bytes.length : 0,
      }),
    },
  };
  return { db, time, deps, runtime: createTailRuntime(deps), reader: createTailLogReader(db) };
};

test('an empty selected source is durable before it exists, and selecting it again performs no write', async () => {
  const rig = subject();
  const file = '/demo/not-created-yet.jsonl';
  expect(rig.runtime.currentFile()).toBeUndefined();
  expect((await rig.runtime.select(file)).ok).toBe(true);
  const writes = rig.db.posted.length;
  expect((await rig.runtime.select(file)).ok).toBe(true);
  expect(rig.db.posted).toHaveLength(writes);
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing source checkpoint');
  const restored = createTailRuntime({ ...rig.deps, boot: 'next', cursor: head.value.cursors });
  expect(restored.currentFile()).toBe(file);
  expect(restored.position(file, 'i:1:2')).toBe(0);
  expect(
    (
      await restored.ingest({
        input: {
          source: 'transcript',
          file,
          identity: 'i:1:2',
          from: 0,
          bytes: new TextEncoder().encode('complete\n'),
        },
      })
    ).ok,
  ).toBe(true);
  const rows = await rig.reader.page(ferret('oak'), 1, 0);
  expect(rows.ok && rows.value.rows.map(row => row.recordId)).toEqual(['complete']);
  rig.db.raw.close();
});

test('a refused selection retains the previous source and can be retried', async () => {
  const rig = subject();
  expect((await rig.runtime.select('/demo/old.jsonl')).ok).toBe(true);
  rig.db.fail.push({ kind: 'failed', message: 'invented disk refusal' });
  expect((await rig.runtime.select('/demo/next.jsonl')).ok).toBe(false);
  expect(rig.runtime.currentFile()).toBe('/demo/old.jsonl');
  expect((await rig.runtime.select('/demo/next.jsonl')).ok).toBe(true);
  expect(rig.runtime.currentFile()).toBe('/demo/next.jsonl');
  rig.db.raw.close();
});

test('revisiting empty sources cannot replay an earlier checkpoint receipt instead of selecting the current source', async () => {
  const rig = subject();
  for (const file of ['/demo/a.jsonl', '/demo/b.jsonl', '/demo/a.jsonl', '/demo/b.jsonl'])
    expect((await rig.runtime.select(file)).ok).toBe(true);
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing source checkpoint');
  const restored = createTailRuntime({ ...rig.deps, boot: 'restored', cursor: head.value.cursors });
  expect(restored.currentFile()).toBe('/demo/b.jsonl');
  rig.db.raw.close();
});

test('unmaskable and oversized source selections never reach the database', async () => {
  const rig = subject();
  for (const file of ['/demo/sk-secret.jsonl', `/demo/${'x'.repeat(4096)}`])
    expect((await rig.runtime.select(file)).ok).toBe(false);
  expect(rig.db.posted).toHaveLength(0);
  const unavailable = createTailRuntime({
    ...rig.deps,
    masker: { longest: 0, mask: (text: string) => text, prepare: async () => false },
  });
  expect(await unavailable.select('/demo/a.jsonl')).toMatchObject({ ok: false, error: { kind: 'masks-unavailable' } });
  expect(rig.db.posted).toHaveLength(0);
  rig.db.raw.close();
});

test('the cursor of the protocol source is the translator’s own, none before the first input and kept across a restart', async () => {
  const rig = subject();
  expect(rig.runtime.cursor('protocol')).toBeUndefined();
  const event = { input: { source: 'protocol', events: [] } } satisfies TranslatorInput<never>;
  const translate = rig.deps.translator.translate;
  rig.deps.translator.translate = input => ({ ...translate(input), cursor: 'db-position-7' });
  const rebuilt = createTailRuntime(rig.deps);
  expect((await rebuilt.ingest(event)).ok).toBe(true);
  expect(rebuilt.cursor('protocol')).toBe('db-position-7');
  // A transcript's cursor is its file's, never the protocol source's.
  expect(rebuilt.cursor('protocol')).not.toBe(rebuilt.currentFile());
});

test('a protocol source that cannot be read is one gap row, and its cursor and offset are kept', async () => {
  const rig = subject();
  rig.deps.translator.translate = input => ({
    records: [],
    registers: [],
    proofs: [],
    gaps: [],
    cursor: input.input.source === 'protocol' ? 'position-9' : '',
    consumed: 0,
  });
  const runtime = createTailRuntime(rig.deps);
  expect((await runtime.ingest({ input: { source: 'protocol', events: [] } })).ok).toBe(true);
  const said = await runtime.ingest({ input: { source: 'protocol', events: [], lost: { why: 'source-unreadable' } } });
  expect(said.ok && said.value.gaps).toBe(1);
  expect(runtime.cursor('protocol')).toBe('position-9');
  // The marker never reaches the translator, and it moved nothing.
  expect(said.ok && said.value.offset).toBe(0);
});

test('two incidents of the same source are two gap rows, and one incident said twice is one', async () => {
  const rig = subject();
  const lost = (incident: number | undefined) =>
    rig.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        ...(incident === undefined ? {} : { incident }),
      },
    });
  const first = await lost(1);
  expect(first.ok && first.value.stored).toBe(1);
  // The same number again would be the first row's id, stored as a duplicate: a silent loss. It is refused out loud instead.
  expect(await lost(1)).toMatchObject({ ok: false, error: { kind: 'translator' } });
  const second = await lost(2);
  expect(second.ok && second.value.stored).toBe(1);
  const third = await lost(3);
  expect(third.ok && third.value.stored).toBe(1);
});

test('the incident high-water mark is kept in the checkpoint, never goes down and survives the reader string being lost', async () => {
  const rig = subject();
  const lost = (incident: number, epoch?: number, reader?: string) =>
    rig.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        incident,
        ...(epoch === undefined ? {} : { epoch }),
        ...(reader === undefined ? {} : { reader }),
      },
    });
  // No mark before any reader string; a reader string written by this build always carries one, so a string without one is an earlier build's.
  expect(rig.runtime.incidents('protocol')).toBeUndefined();
  expect((await lost(7, undefined, '{"v":1,"i":7}')).ok).toBe(true);
  // The reader's own string is replaced by one with no number: the mark stays.
  expect(rig.runtime.reader('protocol')).toBe('{"v":1,"i":7}');
  expect((await rig.runtime.ingest({ input: { source: 'protocol', events: [], reader: 'garbage' } })).ok).toBe(true);
  expect(rig.runtime.incidents('protocol')).toEqual({ epoch: 0, incident: 7 });
  // An input that names no incident leaves the mark alone, and a rebuilt runtime has it from the checkpoint.
  await rig.runtime.flush();
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing checkpoint');
  const restored = createTailRuntime({ ...rig.deps, boot: 'next', cursor: head.value.cursors });
  expect(restored.incidents('protocol')).toEqual({ epoch: 0, incident: 7 });
  // A number that does not go up is refused, whether it repeats or rolls back.
  expect(await lost(7)).toMatchObject({ ok: false, error: { kind: 'translator' } });
  expect(await lost(3)).toMatchObject({ ok: false, error: { kind: 'translator' } });
  expect(rig.runtime.incidents('protocol')).toEqual({ epoch: 0, incident: 7 });
});

test('a new epoch is a distinct gap row even at the same incident number, and an older epoch is refused', async () => {
  const rig = subject();
  const lost = (incident: number, epoch?: number) =>
    rig.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        incident,
        ...(epoch === undefined ? {} : { epoch }),
      },
    });
  const max = Number.MAX_SAFE_INTEGER;
  const atMax = await lost(max);
  expect(atMax.ok && atMax.value.stored).toBe(1);
  // The run is over: incident 1 of the next run is a row of its own, and so is incident 1 of the first run's first row.
  const next = await lost(1, 1);
  expect(next.ok && next.value.stored).toBe(1);
  expect(rig.runtime.incidents('protocol')).toEqual({ epoch: 1, incident: 1 });
  expect(await lost(max, 0)).toMatchObject({ ok: false, error: { kind: 'translator' } });
  expect(await lost(1, 1)).toMatchObject({ ok: false, error: { kind: 'translator' } });
  const after = await lost(2, 1);
  expect(after.ok && after.value.stored).toBe(1);
  // Not an epoch or incident the checkpoint could hold.
  expect(await lost(max + 1)).toMatchObject({ ok: false });
});

test('what the tap keeps beside a protocol cursor is saved with it, never given to the translator, kept when an input names none, and restored after a restart', async () => {
  const rig = subject();
  const seen: unknown[] = [];
  rig.deps.translator.translate = input => {
    seen.push(input);
    return { records: [], registers: [], proofs: [], gaps: [], cursor: 'position-1', consumed: 0 };
  };
  const runtime = createTailRuntime(rig.deps);
  expect(runtime.reader('protocol')).toBeUndefined();
  expect((await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1,"m":[5,"a"]}' } })).ok).toBe(
    true,
  );
  expect(runtime.reader('protocol')).toBe('{"v":1,"m":[5,"a"]}');
  expect(runtime.cursor('protocol')).toBe('position-1');
  // An input that names none keeps the saved one; so does the lost marker that never reaches the translator.
  expect((await runtime.ingest({ input: { source: 'protocol', events: [] } })).ok).toBe(true);
  expect(runtime.reader('protocol')).toBe('{"v":1,"m":[5,"a"]}');
  expect(
    (await runtime.ingest({ input: { source: 'protocol', events: [], lost: { why: 'source-unreadable' } } })).ok,
  ).toBe(true);
  expect(runtime.reader('protocol')).toBe('{"v":1,"m":[5,"a"]}');
  expect((await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1,"m":[9,"b"]}' } })).ok).toBe(
    true,
  );
  expect(runtime.reader('protocol')).toBe('{"v":1,"m":[9,"b"]}');
  expect(JSON.stringify(seen)).not.toContain('"m":[');
  await runtime.flush();
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing checkpoint');
  const restored = createTailRuntime({ ...rig.deps, boot: 'next', cursor: head.value.cursors });
  expect(restored.reader('protocol')).toBe('{"v":1,"m":[9,"b"]}');
});

test('a protocol input that asks to be durable is checkpointed before the ingest answers: a restart right after it restores what it said (N6)', async () => {
  const rig = subject();
  rig.deps.translator.translate = () => ({
    records: [],
    registers: [],
    proofs: [],
    gaps: [],
    cursor: 'position-1',
    consumed: 0,
  });
  const runtime = createTailRuntime(rig.deps);
  // The marker that an incident is open.
  expect(
    (await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1,"o":"t"}', durable: true } })).ok,
  ).toBe(true);
  // The recovery: it clears the marker, has no row to carry it, and is NOT left waiting for company.
  expect(
    (await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1}', durable: true } })).ok,
  ).toBe(true);
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing checkpoint');
  const restored = createTailRuntime({ ...rig.deps, boot: 'next', cursor: head.value.cursors });
  expect(restored.reader('protocol')).toBe('{"v":1}');
});

test('a durable input whose checkpoint the log refuses is a failure the tap sees, and memory keeps what it had', async () => {
  const rig = subject();
  const runtime = createTailRuntime(rig.deps);
  expect(
    (await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1,"o":"t"}', durable: true } })).ok,
  ).toBe(true);
  rig.db.fail.push({ kind: 'failed', message: 'invented disk refusal' });
  const refused = await runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1}', durable: true } });
  expect(refused.ok).toBe(false);
  expect(runtime.reader('protocol')).toBe('{"v":1,"o":"t"}');
});

test('an input that does not ask for it keeps waiting for company: one checkpoint for many empty reads', async () => {
  const rig = subject();
  const runtime = createTailRuntime(rig.deps);
  const before = rig.db.posted.length;
  for (let n = 0; n < 5; n += 1)
    expect((await runtime.ingest({ input: { source: 'protocol', events: [], reader: `{"v":1,"i":${n}}` } })).ok).toBe(
      true,
    );
  expect(rig.db.posted.length).toBe(before);
});

test('a reader string written with an ingest always carries a mark, and a protocol ingest with no reader names none (round 6)', async () => {
  const rig = subject();
  expect(rig.runtime.incidents('protocol')).toBeUndefined();
  expect((await rig.runtime.ingest({ input: { source: 'protocol', events: [] } })).ok).toBe(true);
  expect(rig.runtime.incidents('protocol')).toBeUndefined();
  expect((await rig.runtime.ingest({ input: { source: 'protocol', events: [], reader: '{"v":1}' } })).ok).toBe(true);
  expect(rig.runtime.incidents('protocol')).toEqual({ epoch: 0, incident: 0 });
});
