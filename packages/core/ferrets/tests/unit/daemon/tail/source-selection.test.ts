import { expect, test } from 'bun:test';
import type { TranslatorInput } from '../../../../contract/index.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, ferret, logRows, sqliteDouble } from '../tail-log/support.ts';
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

test('two incidents of the same source are two gap rows, each anchored on the log’s head; a repeat whose row was never stored is stored once', async () => {
  const rig = subject();
  const lost = (incident: true | undefined) =>
    rig.runtime.ingest({
      input: {
        source: 'protocol',
        events: [],
        lost: { why: 'source-unreadable' },
        ...(incident === undefined ? {} : { incident }),
      },
    });
  const first = await lost(true);
  expect(first.ok && first.value.stored).toBe(1);
  // The first row moved the head up, so the next incident is a row of its own: nothing is refused and nothing is a duplicate.
  const second = await lost(true);
  expect(second.ok && second.value.stored).toBe(1);
  const third = await lost(true);
  expect(third.ok && third.value.stored).toBe(1);
  expect(logRows(rig.db).filter(row => row.record_id.startsWith('gap:'))).toHaveLength(3);
});

test('a gap whose ingest failed was never stored, so the next incident takes the same head and stores it once', async () => {
  const rig = subject();
  const lost = () =>
    rig.runtime.ingest({
      input: { source: 'protocol', events: [], lost: { why: 'source-unreadable' }, incident: true },
    });
  rig.db.fail.push({ kind: 'failed', message: 'invented disk refusal' });
  expect((await lost()).ok).toBe(false);
  const retried = await lost();
  expect(retried.ok && retried.value.stored).toBe(1);
  const again = await lost();
  expect(again.ok && again.value.stored).toBe(1);
  expect(logRows(rig.db).filter(row => row.record_id.startsWith('gap:'))).toHaveLength(2);
});

test('the log’s head, not a checkpoint entry, anchors the gap: with the whole protocol entry lost and the clock still, a restart’s incident is a new row', async () => {
  const rig = subject();
  const lost = (runtime: ReturnType<typeof createTailRuntime>) =>
    runtime.ingest({
      input: { source: 'protocol', events: [], lost: { why: 'source-unreadable' }, incident: true, reader: '{"v":1}' },
    });
  expect((await lost(rig.runtime)).ok).toBe(true);
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing checkpoint');
  const restored = createTailRuntime({
    ...rig.deps,
    boot: 'next',
    cursor: '{"version":1,"sources":{},"transcriptOffset":0}',
    head: head.value.version,
  });
  expect(restored.reader('protocol')).toBeUndefined();
  const second = await lost(restored);
  expect(second.ok && second.value.stored).toBe(1);
  expect(logRows(rig.db).filter(row => row.record_id.startsWith('gap:'))).toHaveLength(2);
});

test('a runtime with no head given still takes it from every append, and never reuses an id after a restart without it', async () => {
  const rig = subject();
  const lost = (runtime: ReturnType<typeof createTailRuntime>) =>
    runtime.ingest({ input: { source: 'protocol', events: [], lost: { why: 'source-unreadable' }, incident: true } });
  expect((await lost(rig.runtime)).ok).toBe(true);
  expect((await lost(rig.runtime)).ok).toBe(true);
  expect(logRows(rig.db).filter(row => row.record_id.startsWith('gap:'))).toHaveLength(2);
});

test('the checkpoint keeps no incident mark: the runtime offers none, and an old checkpoint that holds one is read without it', async () => {
  const rig = subject();
  expect((rig.runtime as unknown as { incidents?: unknown }).incidents).toBeUndefined();
  const old = JSON.stringify({
    version: 1,
    sources: { protocol: { offset: 0, cursor: 'c', reader: '{"v":1}', incidents: { epoch: 1, incident: 4 } } },
    transcriptOffset: 0,
  });
  const restored = createTailRuntime({ ...rig.deps, cursor: old });
  expect(restored.cursor('protocol')).toBe('c');
  expect(restored.reader('protocol')).toBe('{"v":1}');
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

test('a translator whose tool ids are already opaque keeps them as they are; any other translator’s are correlated', async () => {
  for (const toolIds of ['opaque', undefined] as const) {
    const rig = subject();
    const translator = {
      ...rig.deps.translator,
      ...(toolIds === undefined ? {} : { toolIds }),
      translate: () => ({
        records: [{ recordId: 'call', kind: 'tool-call' as const, tool: { name: 'show', id: 'tool-7' } }],
        registers: [],
        proofs: [],
        gaps: [],
        cursor: 'position',
        consumed: 0,
      }),
    };
    const runtime = createTailRuntime({ ...rig.deps, translator });
    expect((await runtime.ingest({ input: { source: 'protocol', events: [] } })).ok).toBe(true);
    const body = rig.db.raw.query("SELECT CAST(body AS TEXT) AS body FROM tail_log WHERE record_id = 'call'").get() as {
      body: string;
    };
    const id = (JSON.parse(body.body) as { tool: { id: string } }).tool.id;
    if (toolIds === 'opaque') expect(id).toBe('tool-7');
    else expect(id).not.toBe('tool-7');
  }
});
