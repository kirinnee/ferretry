import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { FerretId } from '../../../contract/index.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const file = '/demo/oak.jsonl';
const other = '/demo/elm.jsonl';
const ferret = 'oak' as FerretId;
const attach = (connection: Awaited<ReturnType<ReturnType<typeof tailRig>['connect']>>, target = file) =>
  connection.peer.call(nextId(), 'tails.attach', { ferretId: ferret, harness: 'fake', file: target });
const ids = (rig: ReturnType<typeof tailRig>) =>
  (rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[]).map(
    row => row.record_id,
  );

test('a switch drains a shorter replacement at the outgoing path when its watch notification was missed', async () => {
  const files = memoryFiles();
  const rig = tailRig({ files: { ...files, watch: () => () => undefined } });
  files.append(file, line('old', 'x'.repeat(1000)));
  const connection = await rig.connect();
  await attach(connection);
  await settle();
  files.replace(file, line('old-replacement'));
  files.append(other, line('new'));
  expect((await attach(connection, other)).ok).toBe(true);
  await settle();
  expect(ids(rig)).toEqual(['old', 'old-replacement', 'new']);
  await rig.host.stop();
});

test('a transient read failure retries the original switch snapshot instead of extending its EOF', async () => {
  const files = memoryFiles();
  const started = Promise.withResolvers<void>();
  const snapshot = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let snapshots = 0;
  let failedReads = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        const result = await files.read(...args);
        if (args[0] === file && args[2] === 0) {
          snapshots += 1;
          snapshot.resolve();
        }
        if (args[0] === file && args[2] > 0) {
          started.resolve();
          await gate.promise;
          if (failedReads++ < 2) {
            if (failedReads === 1) files.append(file, line('written-after-switch'));
            return err('unreadable');
          }
        }
        return result;
      },
    },
  });
  files.append(file, line('old-last'));
  files.append(other, line('new-first'));
  const connection = await rig.connect();
  await attach(connection);
  await started.promise;
  const changing = attach(connection, other);
  await snapshot.promise;
  gate.resolve();
  expect((await changing).ok).toBe(true);
  await settle();
  expect(ids(rig)).toEqual(['old-last', 'new-first']);
  expect(snapshots).toBe(1);
  await rig.host.stop();
});

test('a replacement while the host is down reads its prefix, even when longer than the saved offset', async () => {
  const rig = tailRig();
  rig.files.append(file, line('old'));
  await attach(await rig.connect());
  await settle();
  await rig.restart('next');
  rig.files.replace(file, line('new-first', '森'.repeat(100)) + line('new-last'));
  await attach(await rig.connect());
  await settle();
  expect(ids(rig)).toEqual(['old', 'new-first', 'new-last']);
});

test('an online switch drains complete old lines before the new file in bounded reads', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        const result = await files.read(...args);
        if (args[0] === file && args[2] > 0) {
          started.resolve();
          await gate.promise;
        }
        return result;
      },
    },
  });
  files.append(file, line('old-last'));
  files.append(other, line('new-first'));
  const connection = await rig.connect();
  await attach(connection);
  await started.promise;
  const switching = attach(connection, other);
  await settle();
  gate.resolve();
  await switching;
  await settle();
  expect(ids(rig)).toEqual(['old-last', 'new-first']);
});
