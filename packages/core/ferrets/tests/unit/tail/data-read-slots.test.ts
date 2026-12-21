import { expect, test } from 'bun:test';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

test('a timed-out data read is the only unanswered one until it ends, and its late bytes are ignored', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  const file = '/demo/slow.jsonl';
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        if (args[0] === file && args[2] > 0) {
          reads += 1;
          await gate.promise;
        }
        return files.read(...args);
      },
    },
  });
  files.append(file, line('old'));
  rig.host.start();
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await settle();
  await rig.time.advance(25_000);
  await settle();
  expect(reads).toBe(1);
  expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  gate.resolve();
  await settle();
  expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  await rig.time.advance(1000);
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log').all()).toEqual([{ record_id: 'old' }]);
  await rig.host.stop();
});

test('a timed-out outgoing snapshot is shared by its bounded retries while the next file may start', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  let snapshots = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        if (args[0] === old && args[2] === 0) {
          snapshots += 1;
          started.resolve();
          await gate.promise;
        }
        return files.read(...args);
      },
    },
  });
  files.append(old, line('old'));
  files.append(next, line('new'));
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
  await settle();
  const switching = connection.peer.call(
    nextId(),
    'tails.attach',
    { ferretId: 'oak', harness: 'fake', file: next },
    { deadlineMs: 30_000 },
  );
  await started.promise;
  for (let second = 0; second < 25; second += 1) {
    await rig.time.advance(1000);
    await settle();
  }
  expect((await switching).ok).toBe(true);
  expect(snapshots).toBe(1);
  await settle();
  const before = rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all();
  expect(before).toHaveLength(3);
  expect((before.at(-1) as { record_id: string }).record_id).toBe('new');
  gate.resolve();
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual(before);
  await rig.host.stop();
});

test('a rejected read releases its slot for a later sweep without writing its failure as transcript text', async () => {
  const files = memoryFiles();
  let reads = 0;
  const file = '/demo/retry.jsonl';
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        if (args[0] === file && args[2] > 0 && ++reads === 1) throw new Error('invented read rejection');
        return files.read(...args);
      },
    },
  });
  files.append(file, line('one'));
  rig.host.start();
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await settle();
  expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  await rig.time.advance(1000);
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log').all()).toEqual([{ record_id: 'one' }]);
  await rig.host.stop();
});

test('late cleanup from the outgoing file cannot release the new file unanswered read slot', async () => {
  const files = memoryFiles();
  const oldGate = Promise.withResolvers<void>();
  const newGate = Promise.withResolvers<void>();
  const newStarted = Promise.withResolvers<void>();
  const old = '/demo/old-late.jsonl';
  const next = '/demo/new-pending.jsonl';
  let newReads = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        if (args[2] > 0 && args[0] === old) await oldGate.promise;
        if (args[2] > 0 && args[0] === next) {
          newReads += 1;
          newStarted.resolve();
          await newGate.promise;
        }
        return files.read(...args);
      },
    },
  });
  files.append(old, line('old'));
  files.append(next, line('new'));
  rig.host.start();
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
  await settle();
  await rig.time.advance(10_000);
  await settle();
  const switching = connection.peer.call(
    nextId(),
    'tails.attach',
    { ferretId: 'oak', harness: 'fake', file: next },
    { deadlineMs: 30_000 },
  );
  for (let turn = 0; turn < 6; turn += 1) {
    await rig.time.advance(1000);
    await settle();
  }
  expect((await switching).ok).toBe(true);
  await newStarted.promise;
  oldGate.resolve();
  await settle();
  for (let turn = 0; turn < 15; turn += 1) {
    await rig.time.advance(1000);
    await settle();
  }
  expect(newReads).toBe(1);
  newGate.resolve();
  await settle();
  await rig.host.stop();
});

test('returning to a path shares its original unanswered data read until the I/O really ends', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const old = '/demo/outgoing.jsonl';
  const next = '/demo/incoming.jsonl';
  let outgoingReads = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: async (file, from, max) => {
        if (file === old && max > 0) {
          outgoingReads += 1;
          await gate.promise;
        }
        return files.read(file, from, max);
      },
    },
  });
  files.append(old, line('old'));
  files.append(next, line('new'));
  const follow = (file: string) => rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'fake', file });
  await follow(old);
  await settle();
  await rig.time.advance(10_000);
  const changing = follow(next);
  await settle();
  await rig.time.advance(1_000);
  expect((await changing)?.ok).toBe(true);
  await settle();
  expect((await follow(old))?.ok).toBe(true);
  await settle();
  const unanswered = outgoingReads;
  gate.resolve();
  await settle();
  await rig.host.stop();
  expect(unanswered).toBe(1);
});
