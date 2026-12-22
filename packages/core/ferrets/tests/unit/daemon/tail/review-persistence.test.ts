import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { TranslatorInput, TranslatorOutput } from '../../../../contract/index.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, ferret, sqliteDouble } from '../tail-log/support.ts';
import { literalMasker } from './masking.ts';

const input = (source: 'protocol' | 'transcript'): TranslatorInput<string> => ({
  input:
    source === 'protocol'
      ? { source, events: ['event'] }
      : { source, from: 100, file: 'a.jsonl', bytes: new Uint8Array() },
});
const out = (ids = ['same']): TranslatorOutput => ({
  records: ids.map(recordId => ({ recordId, kind: 'assistant-text', text: recordId })),
  gaps: [],
  proofs: [],
  registers: [],
  consumed: 10,
  cursor: '{"at":10}',
});
const rig = () => {
  const db = sqliteDouble();
  const time = clock();
  const writer = createTailLogWriter({ db, clock: time, limits: { events: 1, bytes: 1 << 20, delayMs: 100 } });
  const deps = {
    ferret: ferret('oak'),
    boot: 'boot',
    clock: time,
    log: writer,
    masker: literalMasker(),
    translator: { harness: 'fake', translate: () => out() },
    channel: { deliver: async () => ({ result: 'acked' as const, key: 'k' }) },
  };
  return { db, time, writer, deps, runtime: createTailRuntime(deps), reader: createTailLogReader(db) };
};

describe('review fixes through the real writer transaction', () => {
  test('duplicate-only provenance and source progress survive empty runtime memory and a fresh writer', async () => {
    // Arrange
    const subject = rig();
    await subject.runtime.ingest(input('protocol'));
    const freshWriter = createTailLogWriter({
      db: subject.db,
      clock: subject.time,
      limits: { events: 1, bytes: 1 << 20, delayMs: 100 },
    });
    const freshRuntime = createTailRuntime({ ...subject.deps, log: freshWriter });
    // Act
    const actual = await freshRuntime.ingest(input('transcript'));
    const page = await subject.reader.page(ferret('oak'), 1, 0);
    const resume = await subject.reader.resume(ferret('oak'));
    // Assert
    expect(actual).toMatchObject({ ok: true, value: { stored: 0, duplicates: 1, offset: 110 } });
    expect(page.ok && page.value.rows).toHaveLength(1);
    expect(page.ok && JSON.parse(page.value.rows[0]!.body).seenVia).toEqual(['protocol', 'transcript']);
    expect(resume).toMatchObject({ ok: true, value: { sourceOffset: 110 } });
    const head = await subject.reader.head(ferret('oak'));
    expect(head.ok && JSON.parse(head.value!.cursors).transcriptOffset).toBe(110);
  });

  test('a failed batch prevents every later row in the ingest from committing out of order', async () => {
    // Arrange
    const subject = rig();
    subject.db.fail.push({ kind: 'failed', message: 'disk' });
    const runtime = createTailRuntime({
      ...subject.deps,
      translator: { harness: 'fake', translate: () => out(['first', 'last']) },
    });
    // Act
    const actual = await runtime.ingest(input('transcript'));
    const resume = await subject.reader.resume(ferret('oak'));
    const head = await subject.reader.head(ferret('oak'));
    // Assert
    expect(actual.ok).toBe(false);
    expect(resume).toEqual({ ok: true, value: undefined });
    expect(head).toEqual({ ok: true, value: undefined });
    expect((await runtime.ingest(input('transcript'))).ok).toBe(true);
    expect(await subject.reader.resume(ferret('oak'))).toMatchObject({ ok: true, value: { sourceOffset: 110 } });
    const page = await subject.reader.page(ferret('oak'), 1, 0);
    expect(page.ok && page.value.rows.map(row => row.recordId)).toEqual(['first', 'last']);
  });

  test('checkpoint failure rolls back provenance, register snapshot and progress together', async () => {
    // Arrange
    const subject = rig();
    await subject.runtime.ingest(input('protocol'));
    const original = subject.db.mutate;
    subject.db.mutate = async mutation =>
      mutation.request.requestId.startsWith('tail-checkpoint-')
        ? { ok: false, error: { kind: 'failed', message: 'disk' } }
        : original(mutation);
    const runtime = createTailRuntime({
      ...subject.deps,
      translator: {
        harness: 'fake',
        translate: () => ({
          ...out(),
          registers: [{ register: 'turn', value: { state: 'working', since: instantFromEpochMs(1) } }],
        }),
      },
    });
    // Act
    const actual = await runtime.ingest(input('transcript'));
    // Assert
    expect(actual.ok).toBe(false);
    expect(runtime.registers()).toEqual({});
    const page = await subject.reader.page(ferret('oak'), 1, 0);
    expect(page.ok && JSON.parse(page.value.rows[0]!.body).seenVia).toEqual(['protocol']);
    expect(await subject.reader.resume(ferret('oak'))).toMatchObject({ ok: true, value: { sourceOffset: 0 } });
  });

  test('CJK and emoji rows are shortened in UTF-8 before writing and the following row stays in order', async () => {
    for (const text of ['森'.repeat(50_000), '🌲'.repeat(30_000)]) {
      const subject = rig();
      const runtime = createTailRuntime({
        ...subject.deps,
        translator: {
          harness: 'fake',
          translate: () => ({
            ...out(),
            records: [{ recordId: 'wide', kind: 'assistant-text', text }, ...out(['after']).records],
          }),
        },
      });
      expect((await runtime.ingest(input('transcript'))).ok).toBe(true);
      const page = await subject.reader.page(ferret('oak'), 1, 0);
      expect(page.ok && page.value.rows.map(row => row.recordId)).toEqual(['wide', 'after']);
      const first = page.ok && JSON.parse(page.value.rows[0]!.body);
      expect(first.clipped).toBe(text.length);
      expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(64 * 1024);
      subject.db.raw.close();
    }
  });

  test('invalid non-text metadata is refused before any row can commit or reach the writer size cap', async () => {
    const subject = rig();
    const runtime = createTailRuntime({
      ...subject.deps,
      // The over-size metadata is a tool name: an over-long record id is no longer the vehicle, because the id boundary
      // gives every id a short form (see record-id.ts) instead of letting it stick a chat.
      translator: {
        harness: 'fake',
        translate: () => ({
          ...out(['first']),
          records: [
            ...out(['first']).records,
            { recordId: 'second', kind: 'tool-call', tool: { name: 'x'.repeat(130 * 1024), id: 't1' } },
          ],
        }),
      },
    });
    expect(await runtime.ingest(input('transcript'))).toMatchObject({ ok: false, error: { kind: 'translator' } });
    expect(subject.db.posted).toHaveLength(0);
    subject.db.raw.close();
  });

  test('a receipt conflict proves only its own batch durable and does not skip the unwritten suffix', async () => {
    const subject = rig();
    await subject.runtime.ingest(input('protocol'));
    const runtime = createTailRuntime({
      ...subject.deps,
      resumeAt: 20,
      translator: { harness: 'fake', translate: () => out(['same', 'after']) },
    });
    expect((await runtime.ingest(input('transcript'))).ok).toBe(true);
    const page = await subject.reader.page(ferret('oak'), 1, 0);
    expect(page.ok && page.value.rows.map(row => row.recordId)).toEqual(['same', 'after']);
    subject.db.raw.close();
  });
});
