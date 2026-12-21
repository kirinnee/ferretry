import { expect, test } from 'bun:test';
import { err, milliseconds } from '@ferretry/std';
import { handedOut, line, memoryFiles, nextId, settle, tailRig } from './support.ts';

test('a bounded outgoing snapshot that keeps making progress drains for more than thirty seconds without a gap', async () => {
  const files = memoryFiles();
  const out = handedOut();
  let delayed = false;
  let reads = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: async (file, from, max) => {
        if (delayed && file === '/demo/old.jsonl' && max > 0) {
          reads += 1;
          await rig.time.sleep(milliseconds(5000));
          max = Math.min(max, out.lead(file, from) + line('old-00').length);
        }
        const answer = await files.read(file, from, max);
        if (answer.ok) out.note(file, from, answer.value.bytes.length);
        return answer;
      },
    },
  });
  const old = '/demo/old.jsonl';
  const next = '/demo/new.jsonl';
  files.append(old, line('initial'));
  files.append(next, line('new'));
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
  await settle();
  const expected = [
    'initial',
    ...Array.from({ length: 20 }, (_, index) => `old-${String(index).padStart(2, '0')}`),
    'new',
  ];
  // No notification: follow itself must discover and drain the fixed outgoing suffix.
  files.watched.get(old)?.clear();
  files.append(
    old,
    expected
      .slice(1, -1)
      .map(id => line(id))
      .join(''),
  );
  delayed = true;
  const switching = connection.peer.call(
    nextId(),
    'tails.attach',
    { ferretId: 'oak', harness: 'fake', file: next },
    { deadlineMs: 120_000 },
  );
  for (let second = 0; second < 24; second += 1) {
    await settle();
    await rig.time.advance(5000);
  }
  await switching;
  await settle();
  const rows = rig.db.raw.query('SELECT record_id, kind FROM tail_log ORDER BY g').all() as {
    record_id: string;
    kind: string;
  }[];
  expect(rows.map(row => row.record_id)).toEqual(expected);
  expect(rows.some(row => row.kind === 'turn')).toBe(false);
  expect(reads).toBe(20);
  await rig.host.stop();
});

test('only consecutive failures without progress count toward the outgoing drain retry limit', async () => {
  const files = memoryFiles();
  const out = handedOut();
  let draining = false;
  let reads = 0;
  const old = '/demo/old.jsonl';
  const next = '/demo/new.jsonl';
  const rig = tailRig({
    files: {
      ...files,
      read: (file, from, max) => {
        if (draining && file === old && max > 0) {
          reads += 1;
          if (reads % 2 === 0) return Promise.resolve(err('unreadable'));
          max = Math.min(max, out.lead(file, from) + line('old-00').length);
        }
        return files.read(file, from, max).then(answer => {
          if (answer.ok) out.note(file, from, answer.value.bytes.length);
          return answer;
        });
      },
    },
  });
  files.append(old, line('initial'));
  files.append(next, line('new'));
  const connection = await rig.connect();
  const attach = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await attach(old);
  await settle();
  const suffix = Array.from({ length: 10 }, (_, index) => `old-${String(index).padStart(2, '0')}`);
  files.watched.get(old)?.clear();
  files.append(old, suffix.map(id => line(id)).join(''));
  draining = true;
  expect((await attach(next)).ok).toBe(true);
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual(
    ['initial', ...suffix, 'new'].map(record_id => ({ record_id })),
  );
  expect(reads).toBe(19);
  await rig.host.stop();
});

test('a healthy old source can assemble a complete valid line across more than thirty seconds of reads', async () => {
  const files = memoryFiles();
  const old = '/demo/slow-long-old.jsonl';
  const next = '/demo/slow-long-new.jsonl';
  let delayed = false;
  const rig = tailRig({
    files: {
      ...files,
      read: async (file, from, max) => {
        if (delayed && file === old && max > 0) await rig.time.sleep(milliseconds(9_000));
        return files.read(file, from, max);
      },
    },
  });
  files.append(old, line('initial'));
  files.append(next, line('new'));
  const { peer } = await rig.connect();
  await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
  await settle();
  files.watched.get(old)?.clear();
  files.append(old, line('long', 'x'.repeat(2 * 1024 * 1024)));
  delayed = true;
  const switching = peer.call(
    nextId(),
    'tails.attach',
    { ferretId: 'oak', harness: 'fake', file: next },
    { deadlineMs: 120_000 },
  );
  for (let second = 0; second < 80; second += 1) {
    await settle();
    await rig.time.advance(1_000);
  }
  await switching;
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual(
    ['initial', 'long', 'new'].map(record_id => ({ record_id })),
  );
  await rig.host.stop();
});
