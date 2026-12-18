import { describe, expect, test } from 'bun:test';
import { createTailLogRetention } from '../../../../daemon/lib/tail-log/retention.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, logRows, sqliteDouble } from './support.ts';

/** Ferrets of ten records each, `size` bytes of body apiece. */
async function seeded(plan: Record<string, number>, size = 10) {
  const db = sqliteDouble();
  const time = clock();
  const writer = createTailLogWriter({ db, clock: time, limits: { events: 20, bytes: 1 << 30, delayMs: 100 } });
  const writes: Promise<unknown>[] = [];
  for (const [name, count] of Object.entries(plan))
    for (let n = 1; n <= count; n += 1)
      writes.push(writer.append(entry({ ferret: ferret(name), n, body: `"${'x'.repeat(size - 2)}"` })));
  await writer.flush();
  await Promise.all(writes);
  return { db, time };
}

const held = (db: ReturnType<typeof sqliteDouble>, name: string) =>
  (db.raw.query('SELECT bytes FROM tail_view WHERE ferret = ?').get(name) as { bytes: number }).bytes;

describe('the tail log keeps what a ferret may hold and sweeps the oldest rows first', () => {
  test('over the cap: the oldest rows go until it fits, the total follows, newer rows and other ferrets stay', async () => {
    const { db, time } = await seeded({ oak: 10, elm: 10 });
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 55 });
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: true, value: 50 });
    expect(
      logRows(db)
        .filter(row => row.ferret === 'oak')
        .map(row => row.v),
    ).toEqual([6, 7, 8, 9, 10]);
    expect(held(db, 'oak')).toBe(50);
    expect(logRows(db).filter(row => row.ferret === 'elm')).toHaveLength(10);
    expect(held(db, 'elm')).toBe(100);
  });

  test('a sweep is chunked: one transaction per chunk of rows, and the loop is given a turn between them', async () => {
    const { db, time } = await seeded({ oak: 10 });
    const before = db.posted.length;
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 20, chunk: 3 });
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: true, value: 80 });
    expect(db.posted.length - before).toBe(3);
    expect(held(db, 'oak')).toBe(20);
    expect(logRows(db).map(row => row.v)).toEqual([9, 10]);
  });

  test('a ferret within its cap, or never logged, frees nothing and writes nothing', async () => {
    const { db, time } = await seeded({ oak: 3 });
    const before = db.posted.length;
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 1_000 });
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: true, value: 0 });
    expect(await retention.sweep(ferret('elm'))).toEqual({ ok: true, value: 0 });
    expect(db.posted.length).toBe(before);
  });

  test('sweepAll finds every ferret over the cap by page and leaves the others', async () => {
    const { db, time } = await seeded({ aa: 10, bb: 2, cc: 10, dd: 10 });
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 50 });
    expect(await retention.sweepAll()).toEqual({ ok: true, value: 150 });
    expect(['aa', 'bb', 'cc', 'dd'].map(name => held(db, name))).toEqual([50, 20, 50, 50]);
  });

  test('sweepAll pages past 50 ferrets over the cap', async () => {
    const db = sqliteDouble();
    for (let n = 0; n < 51; n += 1) {
      const name = `f${String(n).padStart(2, '0')}`;
      db.raw.run(
        "INSERT INTO tail_view (ferret, epoch, v, registers, cursors, bytes) VALUES (?, 1, 1, '{}', '{}', 100)",
        [name],
      );
      db.raw.run(
        "INSERT INTO tail_log (ferret, epoch, v, record_id, kind, body, size, at, src_offset) VALUES (?, 1, 1, 'r', 'turn', x'00', 100, 0, 0)",
        [name],
      );
    }
    const retention = createTailLogRetention({ db, clock: clock(), retainBytes: 0 });
    expect(await retention.sweepAll()).toEqual({ ok: true, value: 5_100 });
    expect(db.asked.filter(sql => sql.includes('FROM tail_view WHERE bytes'))).toHaveLength(2);
  });

  test('a second sweep of the same ferret while one runs does nothing', async () => {
    const { db, time } = await seeded({ oak: 10 });
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 20, chunk: 3 });
    const first = retention.sweep(ferret('oak'));
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: true, value: 0 });
    // The sweep yields on the driven clock: wind it until the first one is done.
    for (let round = 0; round < 20; round += 1) {
      await Promise.resolve();
      await time.advance(1);
    }
    expect(await first).toEqual({ ok: true, value: 80 });
  });

  test('a guard that misses (rows counted are not the rows deleted) rolls the chunk back and stops with the failure', async () => {
    const { db, time } = await seeded({ oak: 10 });
    const mutate = db.mutate;
    db.mutate = async mutation => {
      db.raw.run('DELETE FROM tail_log WHERE v = 2');
      return await mutate(mutation);
    };
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 20 });
    const result = await retention.sweep(ferret('oak'));
    expect(result.ok).toBe(false);
    expect(held(db, 'oak')).toBe(100);
  });

  test('a store that cannot be read, or reads something else, stops the sweep with a failure', async () => {
    const { db, time } = await seeded({ oak: 3 });
    const retention = createTailLogRetention({ db, clock: time, retainBytes: 5 });
    const { read, page } = db;
    db.read = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: false, error: { kind: 'timeout' } });
    db.read = async () => ({ ok: true, value: [{ bytes: 'x' }] }) as never;
    expect(await retention.sweep(ferret('oak'))).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable head' },
    });
    db.read = read;
    db.page = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: false, error: { kind: 'timeout' } });
    db.page = async () => ({ ok: true, value: [{ g: 'x' }] }) as never;
    expect(await retention.sweep(ferret('oak'))).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable row' },
    });
    db.page = async () => ({ ok: true, value: [] }) as never;
    expect(await retention.sweep(ferret('oak'))).toEqual({ ok: true, value: 0 });
    db.page = async () => ({ ok: true, value: [{ nope: 1 }] }) as never;
    expect(await retention.sweepAll()).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable head' },
    });
    db.page = async () => ({ ok: false, error: { kind: 'busy' } });
    expect(await retention.sweepAll()).toEqual({ ok: false, error: { kind: 'busy' } });
    // A ferret whose sweep fails inside sweepAll stops it with that failure.
    db.page = async () => ({ ok: true, value: [{ ferret: 'oak' }] }) as never;
    db.read = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await retention.sweepAll()).toEqual({ ok: false, error: { kind: 'timeout' } });
    void page;
  });
});
