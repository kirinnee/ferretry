import { expect, test } from 'bun:test';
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
