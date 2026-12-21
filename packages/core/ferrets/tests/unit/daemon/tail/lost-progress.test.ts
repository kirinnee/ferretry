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
    checkpointEveryMs: 0,
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
    translator: {
      harness: 'invented',
      translate: ({ input }: TranslatorInput<never>) => ({
        records: [{ recordId: 'complete', kind: 'assistant-text' as const, text: 'invented complete line' }],
        registers: [],
        gaps: [],
        proofs: [],
        cursor: '',
        consumed: input.source === 'transcript' ? input.bytes.length : 0,
      }),
    },
  };
  return { db, deps, runtime: createTailRuntime(deps), reader: createTailLogReader(db) };
};
const skipped = (from: number, text: string, bytes = Buffer.byteLength(text)): TranslatorInput<never> => ({
  input: {
    source: 'transcript',
    file: '/demo/a.jsonl',
    identity: 'i:1:2',
    from,
    bytes: new TextEncoder().encode(text),
    lost: { why: 'line-too-large', bytes },
  },
});

test('invalid discard progress never advances a checkpoint or writes a gap', async () => {
  const rig = subject();
  for (const invalid of [0, -1, 2, Number.POSITIVE_INFINITY])
    expect((await rig.runtime.ingest(skipped(0, 'x', invalid))).ok).toBe(false);
  expect(rig.db.posted).toHaveLength(0);
  expect(rig.runtime.position('/demo/a.jsonl')).toBe(0);
  rig.db.raw.close();
});

test('discard progress and the one gap are durable together, including failure and restart before the newline', async () => {
  const rig = subject();
  expect((await rig.runtime.ingest(skipped(0, 'xxxx'))).ok).toBe(true);
  expect(rig.runtime.skipping('/demo/a.jsonl', 'i:1:2')).toBe(true);
  expect(rig.runtime.skipping('/demo/a.jsonl', 'i:1:3')).toBe(false);
  rig.db.fail.push({ kind: 'failed', message: 'invented failed checkpoint' });
  expect((await rig.runtime.ingest(skipped(4, 'xx\n'))).ok).toBe(false);
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing committed gap');
  const next = createTailRuntime({ ...rig.deps, boot: 'next', cursor: head.value.cursors, resumeAt: 4 });
  expect(next.skipping('/demo/a.jsonl')).toBe(true);
  expect((await next.ingest(skipped(4, 'xx\n'))).ok).toBe(true);
  expect(next.position('/demo/a.jsonl', 'i:1:2')).toBe(7);
  expect(next.skipping('/demo/a.jsonl')).toBe(false);
  expect(
    (
      await next.ingest({
        input: {
          source: 'transcript',
          file: '/demo/a.jsonl',
          identity: 'i:1:2',
          from: 7,
          bytes: new TextEncoder().encode('complete\n'),
        },
      })
    ).ok,
  ).toBe(true);
  const page = await rig.reader.page(ferret('oak'), 1, 0);
  expect(page.ok && page.value.rows.map(row => JSON.parse(row.body).text)).toEqual([
    'gap:too-large',
    'invented complete line',
  ]);
  rig.db.raw.close();
});
