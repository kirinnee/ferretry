import { expect, test } from 'bun:test';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

const oldLog = async () => {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 1, bytes: 1 << 20, delayMs: 100 } });
  await writer.append(entry());
  // Historical writers used unversioned receipt ids. Retain that receipt as well as their old rows.
  const receipt = db.posted[0]?.request;
  if (receipt !== undefined)
    db.raw.run('UPDATE requests SET request_id = ? WHERE caller = ? AND request_id = ?', [
      receipt.requestId.replace(/^tail-\d+-/, 'tail-'),
      receipt.caller,
      receipt.requestId,
    ]);
  const columns = db.raw.query('PRAGMA table_info(tail_view)').all() as { name: string }[];
  if (!columns.some(column => column.name === 'format'))
    db.raw.run('ALTER TABLE tail_view ADD COLUMN format INTEGER NOT NULL DEFAULT 1');
  db.raw.run('UPDATE tail_view SET format = 1');
  return { db, writer, reader: createTailLogReader(db) };
};

test('unattached historical logs read as no log, so old holes and wrong order are never served', async () => {
  const { db, reader } = await oldLog();
  expect(await reader.head(ferret('oak'))).toEqual({ ok: true, value: undefined });
  expect(await reader.resume(ferret('oak'))).toEqual({ ok: true, value: undefined });
  expect(await reader.page(ferret('oak'), 1, 0)).toEqual({ ok: true, value: { rows: [], gapBefore: false } });
  db.raw.close();
});

test('a refused format repair preserves the historical rows and is retryable; a stopped writer refuses it', async () => {
  const { db, writer } = await oldLog();
  db.fail.push({ kind: 'failed', message: 'invented migration failure' });
  expect(await writer.ensureFormat(ferret('oak'))).toBe(false);
  expect(db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
  expect(await writer.ensureFormat(ferret('oak'))).toBe(true);
  expect(db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  await writer.stop();
  expect(await writer.ensureFormat(ferret('elm'))).toBe(false);
  db.raw.close();
});

test('format repair atomically removes old rows, opens a new epoch, and permits the same ids to replay', async () => {
  const { db, writer, reader } = await oldLog();
  expect(await writer.ensureFormat(ferret('oak'))).toBe(true);
  expect(await writer.ensureFormat(ferret('oak'))).toBe(true);
  expect(await reader.resume(ferret('oak'))).toEqual({ ok: true, value: undefined });
  expect((await writer.append(entry())).ok).toBe(true);
  expect(await reader.resume(ferret('oak'))).toMatchObject({ ok: true, value: { version: { epoch: 2, seq: 1 } } });
  expect(db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
  db.raw.close();
});
