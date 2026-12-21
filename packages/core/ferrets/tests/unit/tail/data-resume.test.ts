import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

test('a fresh host drains the saved source before a roster path change, including a replaced source and missed notifications', async () => {
  for (const replaced of [false, true]) {
    const files = memoryFiles();
    const rig = tailRig({ files: { ...files, watch: () => () => undefined } });
    const old = '/demo/old.jsonl';
    const next = '/demo/new.jsonl';
    files.append(old, line('old', 'x'.repeat(1000)));
    const before = await rig.connect();
    await before.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: old });
    await settle();
    before.daemon.close('ended');
    before.process.close('ended');
    rig.crash('after-old');
    if (replaced) files.replace(old, line('last-old'));
    else files.append(old, line('last-old'));
    files.append(next, line('new'));
    const after = await rig.connect();
    expect((await after.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: next })).ok).toBe(
      true,
    );
    await settle();
    expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual([
      { record_id: 'old' },
      { record_id: 'last-old' },
      { record_id: 'new' },
    ]);
    await rig.host.stop();
  }
});

test('a durable empty selection stays invisible as a conversation head at attach, resume, window and detach', async () => {
  const rig = tailRig();
  const file = '/demo/still-empty.jsonl';
  const connection = await rig.connect();
  const attach = () => connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  expect(await attach()).toEqual({ ok: true, value: null });
  expect(await attach()).toEqual({ ok: true, value: null });
  const resume = await connection.peer.call(nextId(), 'tails.resume', null);
  expect(resume.ok && resume.value.ferrets).toEqual([]);
  const mirror = createTailMirror({ clock: rig.time, newId: nextId });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', file);
  expect(mirror.view('oak')?.all()).toEqual([]);
  await mirror.detach('oak');
  expect(await connection.peer.call(nextId(), 'tails.detach', { ferretId: 'oak' })).toEqual({
    ok: true,
    value: { head: null, unread: true },
  });
  mirror.unlink();
  await rig.host.stop();
});

test('a fresh attach refuses an undurable selection and installs its first watch only after a successful retry', async () => {
  const rig = tailRig();
  const mutate = rig.db.mutate;
  let fail = true;
  rig.db.mutate = mutation => {
    if (fail && mutation.request.requestId.startsWith('tail-checkpoint-')) {
      fail = false;
      return Promise.resolve(err({ kind: 'failed', message: 'invented select refusal' }));
    }
    return mutate(mutation);
  };
  const connection = await rig.connect();
  const file = '/demo/not-created-yet.jsonl';
  const follow = () => connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  expect(await follow()).toMatchObject({ ok: false, error: { reason: 'log-unreadable' } });
  expect(rig.files.watched.get(file)?.size ?? 0).toBe(0);
  expect((await follow()).ok).toBe(true);
  expect(rig.files.watched.get(file)?.size).toBe(1);
  await rig.host.stop();
});

test('an acknowledged empty source is recovered and drained after a crash before the roster selects another file', async () => {
  const rig = tailRig();
  let connection = await rig.connect();
  const follow = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  const empty = '/demo/empty.jsonl';
  const next = '/demo/next.jsonl';
  rig.files.append('/demo/old.jsonl', line('old'));
  await follow('/demo/old.jsonl');
  await settle();
  expect((await follow(empty)).ok).toBe(true);
  const writes = rig.db.posted.length;
  expect((await follow(empty)).ok).toBe(true);
  expect(rig.db.posted).toHaveLength(writes);
  connection.daemon.close('ended');
  connection.process.close('ended');
  rig.crash('before-new-file-exists');
  rig.files.append(empty, line('last-empty'));
  rig.files.append(next, line('new'));
  connection = await rig.connect();
  expect((await follow(next)).ok).toBe(true);
  await settle();
  expect(rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all()).toEqual([
    { record_id: 'old' },
    { record_id: 'last-empty' },
    { record_id: 'new' },
  ]);
  await rig.host.stop();
});
