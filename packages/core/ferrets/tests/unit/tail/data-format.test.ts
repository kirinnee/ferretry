import { expect, test } from 'bun:test';
import type { FerretId } from '../../../contract/index.ts';
import { line, nextId, settle, tailRig } from './support.ts';

test('attach repairs a historical wrong order in a new epoch and replays only that ferret from its first byte', async () => {
  const rig = tailRig();
  const ferret = 'oak' as FerretId;
  for (const id of ['last', 'first'])
    await rig.writer.append({
      ferret,
      recordId: id,
      kind: 'assistant-text',
      body: JSON.stringify({ recordId: id, kind: 'assistant-text', text: id }),
      atMs: 1,
      sourceOffset: 1000,
    });
  rig.db.raw.run('UPDATE tail_view SET format = 1');
  const receipts = rig.db.raw.query('SELECT request_id FROM requests').all() as { request_id: string }[];
  for (const receipt of receipts)
    rig.db.raw.run('UPDATE requests SET request_id = ? WHERE request_id = ?', [
      receipt.request_id.replace(/^tail-\d+-/, 'tail-'),
      receipt.request_id,
    ]);
  const file = '/demo/canonical.jsonl';
  rig.files.append(file, line('first') + line('last'));
  const connection = await rig.connect();
  expect((await connection.peer.call(nextId(), 'tails.attach', { ferretId: ferret, harness: 'fake', file })).ok).toBe(
    true,
  );
  await settle();
  expect(rig.db.raw.query('SELECT record_id, epoch, v FROM tail_log ORDER BY g').all()).toEqual([
    { record_id: 'first', epoch: 2, v: 1 },
    { record_id: 'last', epoch: 2, v: 2 },
  ]);
  expect(rig.files.reads[0]?.from).toBe(0);
  await rig.host.stop();
});

test('a failed format repair refuses attach before it installs a watch and the next attach retries', async () => {
  const rig = tailRig();
  const connection = await rig.connect();
  const file = '/demo/a.jsonl';
  rig.db.fail.push({ kind: 'failed', message: 'invented format failure' });
  const attach = () => connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  expect(await attach()).toMatchObject({ ok: false, error: { reason: 'log-unreadable' } });
  expect(rig.files.watched.get(file)?.size ?? 0).toBe(0);
  expect(await attach()).toEqual({ ok: true, value: null });
  expect(rig.files.watched.get(file)?.size).toBe(1);
  await rig.host.stop();
});
