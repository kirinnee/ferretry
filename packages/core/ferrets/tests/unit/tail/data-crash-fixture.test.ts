import { expect, test } from 'bun:test';
import { line, nextId, settle, tailRig } from './support.ts';

test('a simulated dead host cannot later flush a coalesced checkpoint over its replacement host selection', async () => {
  const rig = tailRig();
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  const complete = line('first');
  rig.files.append(old, complete.slice(0, 12));
  let connection = await rig.connect();
  expect(
    (await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old })).ok,
  ).toBe(true);
  await settle();
  rig.crash('replacement');
  rig.files.append(old, complete.slice(12));
  rig.files.append(next, '');
  connection = await rig.connect();
  expect(
    (await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: next })).ok,
  ).toBe(true);
  await settle();
  await rig.time.advance(250);
  await settle();
  const row = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
  const sources = JSON.parse(row.cursors).sources as Record<string, { file: string }>;
  expect(Object.values(sources).at(-1)?.file).toBe(next);
  await rig.host.stop();
});
