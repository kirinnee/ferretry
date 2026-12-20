import { expect, test } from 'bun:test';
import type { BusPayload, BusPeer } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailsApi } from '../../../tail/lib/api.ts';
import type { TailHost } from '../../../tail/lib/host.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const call = (host: TailHost, method: string, body: BusPayload) => {
  const handler = host.handlers[method];
  if (handler === undefined) throw new Error('the test host must serve the method');
  return handler(body);
};

const FILE = '/demo/final.jsonl';
const attach = (ferretId = 'oak', harness = 'fake') => ({ ferretId, harness, file: FILE });
const ids = (rig: ReturnType<typeof tailRig>) =>
  (rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[]).map(
    row => row.record_id,
  );

test('detach collects complete final lines after a missed notification and repeats its complete outcome', async () => {
  const files = memoryFiles();
  const rig = tailRig({ files: { ...files, watch: () => () => {} } });
  files.append(FILE, '');
  await call(rig.host, 'tails.attach', attach());
  await settle();
  files.append(FILE, line('final'));
  const answer = await call(rig.host, 'tails.detach', { ferretId: 'oak' });
  const retry = await call(rig.host, 'tails.detach', { ferretId: 'oak' });
  const durable = ids(rig);
  await rig.host.stop();
  expect(durable).toEqual(['final']);
  expect(answer).toEqual({ ok: true, value: { head: { epoch: 1, seq: 1 } } });
  expect(retry).toEqual(answer);
});

test('host stop performs no final read and the next host resumes the unread complete line', async () => {
  const files = memoryFiles();
  const rig = tailRig({ files: { ...files, watch: () => () => {} } });
  files.append(FILE, '');
  await call(rig.host, 'tails.attach', attach());
  await settle();
  files.append(FILE, line('after-stop'));
  const reads = files.reads.length;
  await rig.host.stop();
  expect(files.reads).toHaveLength(reads);
  expect(ids(rig)).toEqual([]);
  const restored = await rig.restart('restored');
  await call(restored, 'tails.attach', attach());
  await settle();
  expect(ids(rig)).toEqual(['after-stop']);
  await restored.stop();
});

test('an unfinished final line reports unread bytes on the first detach and its retry', async () => {
  const rig = tailRig();
  rig.files.append(FILE, `${line('whole')}{"id":"unfinished"`);
  await call(rig.host, 'tails.attach', attach());
  await settle();
  const answer = await call(rig.host, 'tails.detach', { ferretId: 'oak' });
  expect(answer).toMatchObject({ ok: true, value: { unread: true } });
  expect(await call(rig.host, 'tails.detach', { ferretId: 'oak' })).toEqual(answer);
  expect(ids(rig)).not.toContain('unfinished');
  await rig.host.stop();
});

test('a missing final file reports unread and a fresh host cannot invent an earlier drain proof', async () => {
  const rig = tailRig();
  await call(rig.host, 'tails.attach', attach());
  await settle();
  const answer = await call(rig.host, 'tails.detach', { ferretId: 'oak' });
  expect(answer).toEqual({ ok: true, value: { head: null, unread: true } });
  const restored = await rig.restart('no-outcomes');
  expect(await call(restored, 'tails.detach', { ferretId: 'oak' })).toEqual(answer);
  await restored.stop();
});

test('an unanswered final snapshot ends by its deadline, reports unread, and ignores its late answer', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  let hanging = false;
  let snapshots = 0;
  const rig = tailRig({
    files: {
      ...files,
      watch: () => () => {},
      read: async (file, from, max) => {
        if (hanging && max === 0) {
          snapshots += 1;
          await gate.promise;
        }
        return files.read(file, from, max);
      },
    },
  });
  files.append(FILE, line('before'));
  await call(rig.host, 'tails.attach', attach());
  await settle();
  files.append(FILE, line('unread'));
  hanging = true;
  const detaching = call(rig.host, 'tails.detach', { ferretId: 'oak' });
  await settle();
  // On old code no snapshot starts; avoid waiting on a test gate that the product never reaches.
  let answered = false;
  void detaching.then(() => {
    answered = true;
  });
  for (let second = 0; second < 35 && !answered; second += 1) {
    await rig.time.advance(1_000);
    await settle();
  }
  const answer = await detaching;
  const durable = ids(rig);
  gate.resolve();
  await settle();
  expect(answer).toMatchObject({ ok: true, value: { unread: true } });
  expect(snapshots).toBe(1);
  expect(durable).not.toContain('unread');
  expect(ids(rig)).toEqual(durable);
  expect(await call(rig.host, 'tails.detach', { ferretId: 'oak' })).toEqual(answer);
  await rig.host.stop();
});

test('detach outcomes retain at most 300 flags, evict safely, and disappear on an attempted attach', async () => {
  const rig = tailRig();
  rig.files.append(FILE, '');
  for (let index = 0; index <= 300; index += 1) {
    const ferretId = `f${index}`;
    await call(rig.host, 'tails.attach', attach(ferretId));
    await settle();
    expect(await call(rig.host, 'tails.detach', { ferretId })).toEqual({ ok: true, value: { head: null } });
  }
  expect(await call(rig.host, 'tails.detach', { ferretId: 'f0' })).toEqual({
    ok: true,
    value: { head: null, unread: true },
  });
  expect(await call(rig.host, 'tails.detach', { ferretId: 'f300' })).toEqual({ ok: true, value: { head: null } });
  await call(rig.host, 'tails.attach', attach('f300', 'unknown'));
  expect(await call(rig.host, 'tails.detach', { ferretId: 'f300' })).toEqual({
    ok: true,
    value: { head: null, unread: true },
  });
  await rig.host.stop();
});

for (const malformed of [null, { epoch: 1, seq: 0 }, { head: null, unread: false }]) {
  test(`the mirror retries a detach reply from a different build that does not fit the schema: ${JSON.stringify(malformed)}`, async () => {
    const time = fixedClock();
    let valid = false;
    let detaches = 0;
    const peer = {
      call: async (_id: unknown, method: string) => {
        if (method === 'tails.resume') return { ok: true, value: { boot: 'b', ferrets: [] } };
        if (method === 'tails.attach') return { ok: true, value: null };
        detaches += 1;
        return { ok: true, value: valid ? { head: null } : malformed };
      },
      onEvent: () => () => {},
      open: () => () => {},
    } as unknown as BusPeer<TailsApi>;
    const mirror = createTailMirror({ clock: time, newId: nextId });
    await mirror.link(peer);
    await mirror.attach('oak', 'fake', FILE);
    await mirror.detach('oak');
    const waiting = mirror.retained().detached;
    valid = true;
    await time.advance(1_000);
    await settle();
    expect(waiting).toBe(1);
    expect(detaches).toBe(2);
    expect(mirror.retained().detached).toBe(0);
    mirror.unlink();
  });
}

test('detach refuses an unavailable final head and its retry returns the durable final row', async () => {
  let down = false;
  const rig = tailRig({}, reader => ({
    ...reader,
    head: async ferret =>
      down ? { ok: false, error: { kind: 'failed', message: 'invented unavailable head' } } : reader.head(ferret),
  }));
  rig.files.append(FILE, line('final'));
  await call(rig.host, 'tails.attach', attach());
  await settle();
  down = true;
  expect(await call(rig.host, 'tails.detach', { ferretId: 'oak' })).toMatchObject({
    ok: false,
    error: { code: 'refused', reason: 'log-unreadable' },
  });
  down = false;
  expect(await call(rig.host, 'tails.detach', { ferretId: 'oak' })).toEqual({
    ok: true,
    value: { head: { epoch: 1, seq: 1 } },
  });
  expect(ids(rig)).toEqual(['final']);
  await rig.host.stop();
});
