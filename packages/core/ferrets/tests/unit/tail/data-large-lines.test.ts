import { expect, test } from 'bun:test';
import { PROOF_BYTES } from '../../../daemon/lib/tail/line-proof.ts';
import { MAX_LINE_BYTES, READ_CHUNK_BYTES } from '../../../tail/lib/taps.ts';
import { line, nextId, settle, tailRig } from './support.ts';

test('an oversized line leaves one durable gap and reaches following complete lines', async () => {
  const rig = tailRig();
  const file = '/demo/oak.jsonl';
  rig.files.append(file, `${'x'.repeat(MAX_LINE_BYTES + READ_CHUNK_BYTES)}\n${line('after')}`);
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  for (let turn = 0; turn < 10; turn += 1) await settle();
  const rows = rig.db.raw.query('SELECT record_id, CAST(body AS TEXT) AS body FROM tail_log ORDER BY g').all() as {
    record_id: string;
    body: string;
  }[];
  expect(rows.map(row => JSON.parse(row.body).text)).toEqual(['gap:too-large', 'text of after']);
  expect(rows[0]?.record_id).toStartWith('gap:too-large:');
  await rig.host.stop();
});

test('discard progress survives a failed write and a crash inside an unfinished oversized line', async () => {
  const rig = tailRig();
  const file = '/demo/unfinished.jsonl';
  rig.host.start();
  rig.files.append(file, '');
  let connection = await rig.connect();
  const attach = () => connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  expect((await attach()).ok).toBe(true);
  rig.db.fail.push({ kind: 'failed', message: 'invented disk outage' });
  rig.files.append(file, 'x'.repeat(MAX_LINE_BYTES + READ_CHUNK_BYTES));
  for (let turn = 0; turn < 10; turn += 1) await settle();
  await rig.time.advance(1000);
  for (let turn = 0; turn < 10; turn += 1) await settle();
  await rig.time.advance(250);
  const readsBefore = rig.files.reads.length;
  rig.crash('after-oversized-prefix');
  rig.host.start();
  connection = await rig.connect();
  await attach();
  await settle();
  rig.files.append(file, `\n${line('after-restart')}`);
  for (let turn = 0; turn < 10; turn += 1) await settle();
  const rows = rig.db.raw.query('SELECT CAST(body AS TEXT) AS body FROM tail_log ORDER BY g').all() as {
    body: string;
  }[];
  expect(rows.map(row => JSON.parse(row.body).text)).toEqual(['gap:too-large', 'text of after-restart']);
  expect(rig.files.reads.slice(readsBefore).every(read => read.max <= READ_CHUNK_BYTES + PROOF_BYTES)).toBe(true);
  await rig.host.stop();
});
