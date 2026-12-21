import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

test('an unreadable old file is bounded to three attempts and its gap survives a checkpoint failure and restart once', async () => {
  const files = memoryFiles();
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  let unreadable = false;
  let attempts = 0;
  const rig = tailRig({
    files: {
      ...files,
      read: (...args) => {
        if (unreadable && args[0] === old) {
          attempts += 1;
          return Promise.resolve(err('unreadable'));
        }
        return files.read(...args);
      },
    },
  });
  files.append(old, line('first'));
  files.append(next, line('last'));
  let connection = await rig.connect();
  const follow = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await follow(old);
  await settle();
  unreadable = true;
  const mutate = rig.db.mutate;
  let fail = true;
  rig.db.mutate = mutation => {
    if (fail && mutation.request.requestId.startsWith('tail-checkpoint-')) {
      fail = false;
      return Promise.resolve(err({ kind: 'failed', message: 'invented checkpoint failure' }));
    }
    return mutate(mutation);
  };
  expect((await follow(next)).ok).toBe(false);
  expect(attempts).toBe(3);
  await rig.restart('next-boot');
  connection = await rig.connect();
  await follow(old);
  await settle();
  attempts = 0;
  expect((await follow(next)).ok).toBe(true);
  expect(attempts).toBe(3);
  await settle();
  const rows = rig.db.raw.query('SELECT CAST(body AS TEXT) AS body FROM tail_log ORDER BY g').all() as {
    body: string;
  }[];
  expect(rows.map(row => JSON.parse(row.body).text)).toEqual([
    'text of first',
    'the end of the earlier transcript could not be read',
    'text of last',
  ]);
  await rig.host.stop();
});

test('a missing old file switches immediately without an invented loss record', async () => {
  const rig = tailRig();
  const connection = await rig.connect();
  const follow = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await follow('/demo/gone.jsonl');
  rig.files.append('/demo/new.jsonl', line('new'));
  expect((await follow('/demo/new.jsonl')).ok).toBe(true);
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual([{ record_id: 'new' }]);
  await rig.host.stop();
});
