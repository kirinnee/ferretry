import { describe, expect, test } from 'bun:test';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { BATCH_LIMITS, batchOf, createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { MAX_BODY_BYTES } from '../../../../daemon/lib/tail-log/schema.ts';
import { RecordSentSchema } from '../../../../contract/tail/record-fields.ts';
import { clock, entry, ferret, logRows, sqliteDouble, until } from './support.ts';

const rig = (limits = BATCH_LIMITS) => {
  const db = sqliteDouble();
  const time = clock();
  return { db, time, writer: createTailLogWriter({ db, clock: time, limits }) };
};

describe('the tail log writer batches records into one transaction', () => {
  test('a record waits for 100 ms, then goes in with its head and its receipt in ONE transaction', async () => {
    const { db, time, writer } = rig();
    const first = writer.append(entry({ n: 1, view: { registers: '{"turn":"working"}', cursors: '{"at":100}' } }));
    expect(db.posted).toHaveLength(0);
    await time.advance(99);
    expect(db.posted).toHaveLength(0);
    await time.advance(1);
    expect(await first).toEqual({ ok: true, value: { outcome: 'appended', head: { epoch: 1, seq: 1 } } });
    expect(db.posted).toHaveLength(1);
    expect(logRows(db)).toEqual([{ ferret: 'oak', epoch: 1, v: 1, record_id: 'r1', size: 7 }]);
    expect(db.raw.query('SELECT epoch, v, registers, cursors, bytes FROM tail_view').all()).toEqual([
      { epoch: 1, v: 1, registers: '{"turn":"working"}', cursors: '{"at":100}', bytes: 7 },
    ]);
    // The receipt is the store's own request row, from the same transaction.
    expect(db.raw.query('SELECT caller, result FROM requests').all()).toEqual([
      { caller: 'self', result: '{"records":1}' },
    ]);
  });

  test('64 records flush at once, without waiting for the timer', async () => {
    const { db, time, writer } = rig();
    const all = Array.from({ length: 64 }, (_, i) => writer.append(entry({ n: i + 1 })));
    const results = await Promise.all(all);
    expect(db.posted).toHaveLength(1);
    expect(results.every(r => r.ok && r.value.outcome === 'appended')).toBe(true);
    expect(logRows(db).map(row => row.v)).toEqual(Array.from({ length: 64 }, (_, i) => i + 1));
    expect(time.pending()).toBe(0);
  });

  test('1 MiB flushes at once, and a record over the body cap is refused before it is queued', async () => {
    const { db, writer } = rig();
    const big = 'x'.repeat(MAX_BODY_BYTES - 2);
    const writes = Array.from({ length: 8 }, (_, i) => writer.append(entry({ n: i + 1, body: JSON.stringify(big) })));
    await Promise.all(writes);
    expect(db.posted).toHaveLength(1);
    const refused = await writer.append(entry({ n: 99, body: 'x'.repeat(MAX_BODY_BYTES + 1) }));
    expect(refused).toEqual({
      ok: false,
      error: { kind: 'too-large', bytes: MAX_BODY_BYTES + 1, cap: MAX_BODY_BYTES },
    });
  });

  test('the version is chosen by the store: ferrets count apart, a repeat is stored once and leaves no hole', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 5 });
    const results = await Promise.all([
      writer.append(entry({ n: 1 })),
      writer.append(entry({ n: 2, ferret: ferret('elm') })),
      writer.append(entry({ n: 1, sourceOffset: 999 })),
      writer.append(entry({ n: 3 })),
      writer.append(entry({ n: 4 })),
    ]);
    expect(results.map(r => r.ok && r.value.outcome)).toEqual([
      'appended',
      'appended',
      'duplicate',
      'appended',
      'appended',
    ]);
    expect(results.map(r => r.ok && r.value.outcome !== 'replayed' && r.value.head)).toEqual([
      { epoch: 1, seq: 3 },
      { epoch: 1, seq: 1 },
      { epoch: 1, seq: 3 },
      { epoch: 1, seq: 3 },
      { epoch: 1, seq: 3 },
    ]);
    expect(logRows(db).map(row => `${row.ferret}:${row.v}`)).toEqual(['oak:1', 'elm:1', 'oak:2', 'oak:3']);
    // The repeat did not count its bytes, nor move the offset the reader resumes from.
    expect(db.raw.query("SELECT bytes FROM tail_view WHERE ferret = 'oak'").get()).toEqual({ bytes: 21 });
  });

  test('a rebuilt tail starts a new epoch at version 1', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    const [a, b] = await Promise.all([writer.append(entry({ n: 1 })), writer.append(entry({ n: 2, newEpoch: true }))]);
    expect(a.ok && a.value).toEqual({ outcome: 'appended', head: { epoch: 2, seq: 1 } });
    expect(b.ok && b.value).toEqual({ outcome: 'appended', head: { epoch: 2, seq: 1 } });
    expect(logRows(db).map(row => `${row.epoch}:${row.v}`)).toEqual(['1:1', '2:1']);
  });

  test('a duplicate record that asks for a new epoch opens none, and the next record lands in the epoch it was in', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    await Promise.all([writer.append(entry({ n: 1 })), writer.append(entry({ n: 2, newEpoch: true }))]);
    // r2 again, batched with a new record (a failed batch re-cut: another request id, so r2 is only ignored).
    const [again, next] = await Promise.all([
      writer.append(entry({ n: 2, newEpoch: true })),
      writer.append(entry({ n: 3 })),
    ]);
    expect(again.ok && again.value).toEqual({ outcome: 'duplicate', head: { epoch: 2, seq: 2 } });
    expect(next.ok && next.value).toEqual({ outcome: 'appended', head: { epoch: 2, seq: 2 } });
    expect(logRows(db).map(row => `${row.epoch}:${row.v}`)).toEqual(['1:1', '2:1', '2:2']);
    const page = await createTailLogReader(db).page(ferret('oak'), 2, 1);
    expect(page.ok && page.value.gapBefore).toBe(false);
    expect(page.ok && page.value.rows.map(row => row.recordId)).toEqual(['r3']);
  });

  test('the newest view of a batch wins, and an entry with none leaves the view as it was', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    await Promise.all([
      writer.append(entry({ n: 1, view: { registers: '{"a":1}', cursors: '{"c":1}' } })),
      writer.append(entry({ n: 2, view: { registers: '{"a":2}' } })),
    ]);
    const third = writer.append(entry({ n: 3 }));
    await writer.flush();
    await third;
    expect(db.raw.query('SELECT registers, cursors FROM tail_view').get()).toEqual({
      registers: '{"a":2}',
      cursors: '{"c":1}',
    });
  });
});

describe('a batch is written whole or not at all', () => {
  test('killed mid-batch: nothing of it is there, and the same batch sent again writes it once', async () => {
    const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 3 });
    db.killAfter = 4; // the head row, two inserts and an advance are done; the commit never happens
    const writes = Array.from({ length: 3 }, (_, i) => writer.append(entry({ n: i + 1 })));
    await Promise.resolve();
    await Promise.resolve();
    // The first try was killed: no record, no head, no receipt.
    expect(logRows(db)).toEqual([]);
    expect(db.raw.query('SELECT count(*) AS n FROM tail_view').get()).toEqual({ n: 0 });
    expect(db.raw.query('SELECT count(*) AS n FROM requests').get()).toEqual({ n: 0 });
    const results = await until(time, Promise.all(writes));
    expect(results.every(r => r.ok)).toBe(true);
    expect(db.posted).toHaveLength(2);
    expect(db.posted[1]?.request.requestId).toBe(db.posted[0]?.request.requestId);
    expect(logRows(db).map(row => row.v)).toEqual([1, 2, 3]);
  });

  test('a batch that was written but whose answer was lost is answered `replayed`, not written twice', async () => {
    const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    const mutate = db.mutate;
    let first = true;
    db.mutate = async mutation => {
      const answer = await mutate(mutation);
      if (!first) return answer;
      first = false;
      return { ok: false, error: { kind: 'timeout' } };
    };
    const write = writer.append(entry({ n: 1 }));
    expect(await until(time, write)).toEqual({
      ok: true,
      value: { outcome: 'replayed', head: { epoch: 1, seq: 1 } },
    });
    expect(logRows(db)).toHaveLength(1);
  });

  test('a replayed batch answers the head as it is NOW, so rows written since are in it', async () => {
    const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    const mutate = db.mutate;
    let first = true;
    db.mutate = async mutation => {
      const answer = await mutate(mutation);
      if (!first) return answer;
      first = false;
      return { ok: false, error: { kind: 'timeout' } };
    };
    const write = writer.append(entry({ n: 1 }));
    expect(await until(time, write)).toMatchObject({ ok: true, value: { outcome: 'replayed' } });
    expect(await writer.append(entry({ n: 2 }))).toEqual({
      ok: true,
      value: { outcome: 'appended', head: { epoch: 1, seq: 2 } },
    });
  });

  for (const [name, read] of [
    ['cannot be read', { ok: false, error: { kind: 'timeout' } }],
    ['is not there', { ok: true, value: [] }],
  ] as const)
    test(`a replayed batch whose head ${name} fails the batch: no stale head is ever answered`, async () => {
      const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 1 });
      const mutate = db.mutate;
      let first = true;
      db.mutate = async mutation => {
        const answer = await mutate(mutation);
        if (!first) return answer;
        first = false;
        return { ok: false, error: { kind: 'timeout' } };
      };
      db.read = async () => read as never;
      const result = await until(time, writer.append(entry({ n: 1 })));
      expect(result.ok).toBe(false);
      expect(logRows(db)).toHaveLength(1);
    });

  test('a worker that stays busy answers the failure to every record of the batch, after two tries more', async () => {
    const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    db.fail.push({ kind: 'busy' }, { kind: 'busy' }, { kind: 'busy' });
    const writes = [writer.append(entry({ n: 1 })), writer.append(entry({ n: 2 }))];
    expect(await until(time, Promise.all(writes))).toEqual([
      { ok: false, error: { kind: 'busy' } },
      { ok: false, error: { kind: 'busy' } },
    ]);
    expect(db.posted).toHaveLength(3);
  });

  test('a failure that is not worth a retry answers at once', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    db.fail.push({ kind: 'damaged', damage: {} as never });
    const result = await writer.append(entry());
    expect(result.ok).toBe(false);
    expect(db.posted).toHaveLength(1);
  });

  test('a conflicting receipt recovers unfinished insertions and the current head without storing twice', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    await Promise.all([writer.append(entry({ n: 1 })), writer.append(entry({ n: 2 }))]);
    // Same ids, so the same request id; another source offset, so another digest. The kernel's own `mutate` refuses it.
    const results = await Promise.all([
      writer.append(entry({ n: 1, sourceOffset: 7 })),
      writer.append(entry({ n: 2 })),
    ]);
    expect(results).toEqual([
      { ok: true, value: { outcome: 'replayed', head: { epoch: 1, seq: 2 } } },
      { ok: true, value: { outcome: 'replayed', head: { epoch: 1, seq: 2 } } },
    ]);
    expect(db.posted).toHaveLength(2);
    expect(logRows(db)).toHaveLength(2);
    expect(db.raw.query('SELECT src_offset FROM tail_log ORDER BY v').all()).toEqual([
      { src_offset: 100 },
      { src_offset: 200 },
    ]);
  });
});

describe('stopping', () => {
  test('stop writes what is queued, then refuses', async () => {
    const { db, writer } = rig();
    const queued = writer.append(entry({ n: 1 }));
    await writer.stop();
    expect((await queued).ok).toBe(true);
    expect(logRows(db)).toHaveLength(1);
    expect(await writer.append(entry({ n: 2 }))).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log is stopped' },
    });
  });

  test('a flush with nothing queued is a no-op', async () => {
    const { db, writer } = rig();
    await writer.flush();
    expect(db.posted).toHaveLength(0);
  });
});

describe('the batch statements', () => {
  test('an id names the records, so the same records in the same order are the same request', () => {
    const a = batchOf([entry({ n: 1 }), entry({ n: 2 })]).mutation.request;
    const b = batchOf([entry({ n: 1 }), entry({ n: 2 })]).mutation.request;
    const c = batchOf([entry({ n: 1 })]).mutation.request;
    expect(a).toEqual(b);
    expect(a.requestId).not.toBe(c.requestId);
  });
});

describe('contiguous source checkpoints and durable provenance', () => {
  test('checkpoint advances the resume offset and merges provenance without adding a row', async () => {
    // Arrange
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    await writer.append(entry({ body: JSON.stringify({ recordId: 'r1', text: 'hello', seenVia: ['protocol'] }) }));
    // Act
    const actual = await writer.checkpoint({
      ferret: ferret('oak'),
      sourceOffset: 900,
      registers: '{}',
      cursors: '{"transcript":{"offset":900}}',
      records: [{ recordId: 'r1', seenVia: ['transcript', 'protocol'] }],
    });
    // Assert
    expect(actual.ok).toBe(true);
    const rows = db.raw.query('SELECT CAST(body AS TEXT) AS body, size, src_offset FROM tail_log').all() as {
      body: string;
      size: number;
      src_offset: number;
    }[];
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.body)).toEqual({ recordId: 'r1', text: 'hello', seenVia: ['protocol', 'transcript'] });
    expect(rows[0]!.size).toBe(Buffer.byteLength(rows[0]!.body));
    expect(rows[0]!.src_offset).toBe(900);
    expect(db.raw.query('SELECT bytes, cursors FROM tail_view').get()).toEqual({
      bytes: rows[0]!.size,
      cursors: '{"transcript":{"offset":900}}',
    });
  });

  test('a checkpoint with no records still saves a register-only or duplicate-only input', async () => {
    // Arrange
    const { db, writer } = rig();
    // Act
    const actual = await writer.checkpoint({
      ferret: ferret('oak'),
      sourceOffset: 0,
      registers: '{"new":true}',
      cursors: '{}',
      records: [],
    });
    // Assert
    expect(actual.ok).toBe(true);
    expect(logRows(db)).toEqual([]);
    expect(db.raw.query('SELECT registers FROM tail_view').get()).toEqual({ registers: '{"new":true}' });
  });

  test('a failed checkpoint changes neither provenance, source offset nor cursor and can be retried', async () => {
    // Arrange
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    await writer.append(entry({ body: '{"text":"😀"}' }));
    const input = {
      ferret: ferret('oak'),
      sourceOffset: 999,
      registers: '{}',
      cursors: '{"new":true}',
      records: [{ recordId: 'r1', seenVia: ['pane' as const] }],
    };
    db.fail.push({ kind: 'failed', message: 'disk' });
    // Act
    const actual = await writer.checkpoint(input);
    // Assert
    expect(actual.ok).toBe(false);
    expect(db.raw.query('SELECT src_offset FROM tail_log').get()).toEqual({ src_offset: 100 });
    expect(db.raw.query('SELECT cursors FROM tail_view').get()).toEqual({ cursors: '{}' });
    expect((await writer.checkpoint(input)).ok).toBe(true);
    const row = db.raw.query('SELECT CAST(body AS TEXT) AS body, size FROM tail_log').get() as {
      body: string;
      size: number;
    };
    expect(row.size).toBe(Buffer.byteLength(row.body));
    expect(JSON.parse(row.body).seenVia).toEqual(['pane']);
  });

  test('checkpoint waits for earlier queued writes and is refused after stop', async () => {
    // Arrange
    const { db, writer } = rig();
    const pending = writer.append(entry());
    const input = {
      ferret: ferret('oak'),
      sourceOffset: 200,
      registers: '{}',
      cursors: '{}',
      records: [{ recordId: 'absent' }],
    };
    // Act
    const actual = await writer.checkpoint(input);
    await writer.stop();
    // Assert
    expect(actual.ok).toBe(true);
    expect((await pending).ok).toBe(true);
    expect(db.raw.query('SELECT src_offset FROM tail_log').get()).toEqual({ src_offset: 200 });
    expect((await writer.checkpoint(input)).ok).toBe(false);
  });
});

test('a checkpoint interrupted after provenance writes rolls back the entire transaction before its retry', async () => {
  // Arrange
  const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 1 });
  await writer.append(entry({ body: '{"seenVia":["protocol"]}' }));
  db.killAfter = 3;
  const pending = writer.checkpoint({
    ferret: ferret('oak'),
    sourceOffset: 900,
    registers: '{"new":true}',
    cursors: '{"next":1}',
    records: [{ recordId: 'r1', seenVia: ['transcript'] }],
  });
  await Promise.resolve();
  await Promise.resolve();
  // Assert: the interrupted transaction exposed none of its changes.
  expect(db.raw.query('SELECT CAST(body AS TEXT) AS body, src_offset FROM tail_log').get()).toEqual({
    body: '{"seenVia":["protocol"]}',
    src_offset: 100,
  });
  expect(db.raw.query('SELECT registers, cursors FROM tail_view').get()).toEqual({ registers: '{}', cursors: '{}' });
  // Act
  const actual = await until(time, pending);
  // Assert
  expect(actual.ok).toBe(true);
  expect(db.raw.query('SELECT src_offset FROM tail_log').get()).toEqual({ src_offset: 900 });
});

describe('durable ownership of unfinished insertions', () => {
  const sent = { key: 'original-key', via: 'transcript' as const };
  const proved = (n: number, text = 'original') =>
    entry({ n, body: JSON.stringify({ recordId: `r${n}`, text, sent }) });
  const saved = (recordId: string) => ({
    ferret: ferret('oak'),
    sourceOffset: 100,
    registers: '{}',
    cursors: '{}',
    records: [{ recordId, sent }],
  });

  test('a conflicting body returns the ORIGINAL proof, announces the changed body, and leaves the original row alone', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      await writer.append(proved(1));
      expect(await writer.append(proved(1, 'a longer replacement'))).toEqual({
        ok: true,
        value: {
          outcome: 'replayed',
          head: { epoch: 1, seq: 1 },
          sent,
          changed: true,
        },
      });
      expect(logRows(db)).toHaveLength(1);
      const body = db.raw.query('SELECT CAST(body AS TEXT) AS body FROM tail_log').get() as { body: string };
      expect(JSON.parse(body.body)).toEqual({ recordId: 'r1', text: 'original', sent });
    } finally {
      db.raw.close();
    }
  });

  test('a failed checkpoint preserves the pending proof; a successful checkpoint consumes it durably', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      await writer.append(proved(1));
      db.fail.push({ kind: 'failed', message: 'disk' });
      expect((await writer.checkpoint(saved('r1'))).ok).toBe(false);
      expect(await writer.append(proved(1))).toMatchObject({ ok: true, value: { outcome: 'replayed', sent } });
      expect((await writer.checkpoint(saved('r1'))).ok).toBe(true);
      expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
      expect(await writer.append(proved(1))).toEqual({
        ok: true,
        value: { outcome: 'duplicate', head: { epoch: 1, seq: 1 } },
      });
    } finally {
      db.raw.close();
    }
  });

  test('a lost mixed-batch reply recovers every unfinished record regardless of its inserting batch', async () => {
    const { db, time, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    try {
      const old = writer.append(proved(1));
      await writer.flush();
      await old;
      // r1 is still pending from a different batch. Its original proof is owed just like r2's.
      const mutate = db.mutate;
      let lose = true;
      db.mutate = async mutation => {
        const answer = await mutate(mutation);
        if (!lose) return answer;
        lose = false;
        return { ok: false, error: { kind: 'timeout' } };
      };
      const writes = Promise.all([writer.append(proved(1)), writer.append(proved(2))]);
      expect(await until(time, writes)).toEqual([
        { ok: true, value: { outcome: 'replayed', head: { epoch: 1, seq: 2 }, sent } },
        { ok: true, value: { outcome: 'replayed', head: { epoch: 1, seq: 2 }, sent } },
      ]);
    } finally {
      db.raw.close();
    }
  });

  test('a checkpoint without the original proof preserves its pending mark', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      await writer.append(proved(1));
      for (const acknowledged of [
        undefined,
        { ...sent, key: 'replacement-key' },
        { ...sent, via: 'protocol-echo' as const },
      ]) {
        expect(
          (await writer.checkpoint({ ...saved('r1'), records: [{ recordId: 'r1', sent: acknowledged }] })).ok,
        ).toBe(true);
        expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 1 });
      }
      expect(await writer.append(proved(1))).toMatchObject({ ok: true, value: { outcome: 'replayed', sent } });
      expect((await writer.checkpoint(saved('r1'))).ok).toBe(true);
      expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
      expect(await writer.append(proved(1))).toMatchObject({ ok: true, value: { outcome: 'duplicate' } });
    } finally {
      db.raw.close();
    }
  });

  test('retention removes pending ownership with its row; a reused row id has no stale owner', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      await writer.append(proved(1));
      expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 1 });
      db.raw.run('DELETE FROM tail_log');
      expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
    } finally {
      db.raw.close();
    }
  });

  test('a head read flushes queued rows and distinguishes no log from an invalid head', async () => {
    const { db, writer } = rig();
    try {
      expect(await writer.head(ferret('oak'))).toEqual({ ok: true, value: undefined });
      const write = writer.append(proved(1));
      expect(await writer.head(ferret('oak'))).toEqual({ ok: true, value: { epoch: 1, seq: 1 } });
      await write;
      db.read = async () => ({ ok: true, value: [{ epoch: 1.5, v: 1 }] }) as never;
      expect(await writer.head(ferret('oak'))).toMatchObject({ ok: false, error: { kind: 'failed' } });
    } finally {
      db.raw.close();
    }
  });

  for (const problem of ['timeout', 'missing', 'invalid'] as const) {
    test(`a replay with a ${problem} row refuses the batch instead of guessing a proof`, async () => {
      const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
      try {
        await writer.append(proved(1));
        const read = db.read;
        db.read = async (sql, params) => {
          if (!sql.includes('FROM tail_log l')) return read(sql, params);
          if (problem === 'timeout') return { ok: false, error: { kind: 'timeout' } };
          return { ok: true, value: problem === 'missing' ? [] : [{ body: 'null', batch: '' }] } as never;
        };
        expect((await writer.append(proved(1))).ok).toBe(false);
        expect(logRows(db)).toHaveLength(1);
      } finally {
        db.raw.close();
      }
    });
  }
});

test('replaying clipped Unicode compares JSON values without requiring canonical Unicode', async () => {
  const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
  const row = entry({ body: JSON.stringify({ text: '\ud83c…\udf32', seenVia: ['transcript'] }) });
  try {
    expect((await writer.append(row)).ok).toBe(true);
    expect(await writer.append(row)).toEqual({ ok: true, value: { outcome: 'replayed', head: { epoch: 1, seq: 1 } } });
    expect(logRows(db)).toHaveLength(1);
  } finally {
    db.raw.close();
  }
});

describe('a checkpoint is total over any send-proof key the schema accepts', () => {
  const keys = [
    'id-\ud800',
    'id-\udc00',
    '\udbff\ud800-x',
    'a\udc00\ud800b',
    'astral-\u{1f332}-\u{10ffff}',
    '\u{1f332}\ud800',
    '\udc00\u{1f332}',
    'plain',
  ];
  for (const key of keys) {
    test(`key ${JSON.stringify(key)} checkpoints and consumes its pending proof`, async () => {
      const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
      try {
        const sent = { key, via: 'transcript' as const };
        expect(RecordSentSchema.safeParse(sent).success).toBe(true);
        await writer.append(entry({ n: 1, body: JSON.stringify({ recordId: 'r1', text: 'x', sent }) }));
        const result = await writer.checkpoint({
          ferret: ferret('oak'),
          sourceOffset: 100,
          registers: '{}',
          cursors: '{}',
          records: [{ recordId: 'r1', sent }],
        });
        expect(result.ok).toBe(true);
        expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
      } finally {
        db.raw.close();
      }
    });
  }

  test('two keys that differ only in a lone surrogate are different requests', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      const at = (key: string) => ({
        ferret: ferret('oak'),
        sourceOffset: 100,
        registers: '{}',
        cursors: '{}',
        records: [{ recordId: 'absent', sent: { key, via: 'transcript' as const } }],
      });
      expect((await writer.checkpoint(at('k\ud800'))).ok).toBe(true);
      expect((await writer.checkpoint(at('k\udc00'))).ok).toBe(true);
    } finally {
      db.raw.close();
    }
  });
});

test('a checkpoint acknowledging a DIFFERENT lone-surrogate key preserves the pending mark', async () => {
  const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
  try {
    const sent = { key: 'k\ud800', via: 'transcript' as const };
    await writer.append(entry({ n: 1, body: JSON.stringify({ recordId: 'r1', text: 'x', sent }) }));
    const at = (key: string) => ({
      ferret: ferret('oak'),
      sourceOffset: 100,
      registers: '{}',
      cursors: '{}',
      records: [{ recordId: 'r1', sent: { ...sent, key } }],
    });
    for (const other of ['k\udc00', 'k\ufffd', 'k']) {
      expect((await writer.checkpoint(at(other))).ok).toBe(true);
      expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 1 });
    }
    expect((await writer.checkpoint(at(sent.key))).ok).toBe(true);
    expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
  } finally {
    db.raw.close();
  }
});

describe('the write chain never stays rejected', () => {
  const broken = 'id-\ud800';

  test('a batch that throws answers its own writers with a failure, and another ferret is stored after it', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      const first = await writer.append(entry({ n: 1, recordId: broken }));
      expect(first).toMatchObject({ ok: false, error: { kind: 'unstorable' } });
      const second = await writer.append(entry({ n: 2, ferret: ferret('elm') }));
      expect(second).toMatchObject({ ok: true, value: { outcome: 'appended' } });
      expect(logRows(db).map(row => `${row.ferret}:${row.record_id}`)).toEqual(['elm:r2']);
    } finally {
      db.raw.close();
    }
  });

  test("one ferret's throwing line in a SHARED batch does not fail its neighbours: they are stored, only it is unstorable", async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 3 });
    try {
      const group = {};
      const results = await Promise.all([
        writer.append(entry({ n: 1, ferret: ferret('oak'), recordId: broken }), group),
        writer.append(entry({ n: 2, ferret: ferret('elm') })),
        writer.append(entry({ n: 3, ferret: ferret('oak') }), group),
      ]);
      expect(results[0]).toMatchObject({ ok: false, error: { kind: 'unstorable' } });
      expect(results[1]).toMatchObject({ ok: true, value: { outcome: 'appended' } });
      // The unstorable line does not fence the rest of its own ingest either: the next line of the group goes in.
      expect(results[2]).toMatchObject({ ok: true, value: { outcome: 'appended' } });
      expect(logRows(db).map(row => `${row.ferret}:${row.record_id}`)).toEqual(['elm:r2', 'oak:r3']);
    } finally {
      db.raw.close();
    }
  });

  test('a STORE that throws or rejects is a failure the caller retries, never unstorable; the next write is stored', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      const mutate = db.mutate;
      const read = db.read;
      let breaks = 2;
      db.mutate = async mutation => {
        if (breaks-- > 0) throw new Error('the store is gone');
        return mutate(mutation);
      };
      expect(await writer.append(entry({ n: 1 }))).toMatchObject({ ok: false, error: { kind: 'failed' } });
      db.mutate = async () => Promise.reject(new Error('rejected'));
      expect(await writer.append(entry({ n: 1 }))).toMatchObject({ ok: false, error: { kind: 'failed' } });
      db.mutate = mutate;
      db.read = async () => {
        throw new Error('the store is gone');
      };
      expect(await writer.head(ferret('oak'))).toMatchObject({ ok: false, error: { kind: 'failed' } });
      db.read = read;
      expect(await writer.append(entry({ n: 1 }))).toMatchObject({ ok: true, value: { outcome: 'appended' } });
      expect(logRows(db).map(row => row.record_id)).toEqual(['r1']);
    } finally {
      db.raw.close();
    }
  });

  test('a checkpoint that throws answers a failure and the next checkpoint and append still work', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      const saved = (recordId: string) => ({
        ferret: ferret('oak'),
        sourceOffset: 100,
        registers: '{}',
        cursors: '{}',
        records: [{ recordId }],
      });
      expect((await writer.checkpoint(saved(broken))).ok).toBe(false);
      expect((await writer.checkpoint(saved('r1'))).ok).toBe(true);
      expect((await writer.append(entry({ n: 1 }))).ok).toBe(true);
    } finally {
      db.raw.close();
    }
  });

  test('an answer of the store that is no answer at all fails its own batch, fences that ingest, and the next append is stored', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 2 });
    const mutate = db.mutate;
    const group = {};
    try {
      db.mutate = async () => undefined as never;
      const failed = { ok: false, error: { kind: 'failed', message: 'the write could not be made' } };
      expect(await Promise.all([writer.append(entry({ n: 1 }), group), writer.append(entry({ n: 2 }))])).toMatchObject([
        failed,
        failed,
      ]);
      db.mutate = mutate;
      const [fenced, stored] = await Promise.all([
        writer.append(entry({ n: 1 }), group),
        writer.append(entry({ n: 2 })),
      ]);
      expect(fenced).toMatchObject(failed);
      expect(stored).toMatchObject({ ok: true, value: { outcome: 'appended' } });
      expect(logRows(db).map(row => row.record_id)).toEqual(['r2']);
    } finally {
      db.raw.close();
    }
  });

  test('a format check that throws answers false and the next append still works', async () => {
    const { db, writer } = rig({ ...BATCH_LIMITS, events: 1 });
    try {
      expect(await writer.ensureFormat(ferret(broken))).toBe(false);
      expect(await writer.ensureFormat(ferret('oak'))).toBe(true);
      expect((await writer.append(entry({ n: 1 }))).ok).toBe(true);
    } finally {
      db.raw.close();
    }
  });
});
