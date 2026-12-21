import { expect, test } from 'bun:test';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { MAX_LINE_BYTES } from '../../../tail/lib/taps.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const old = '/invented/round3-old.jsonl';
const next = '/invented/round3-next.jsonl';
const attachment = { ferretId: 'oak', harness: 'fake', file: old };

test('P7b: an unattached replacement host does not prove an offline detach', async () => {
  const rig = tailRig({}, undefined, { sourced: true });
  rig.files.append(old, line('before'));
  const connection = await rig.connect();
  const proofs: string[] = [];
  const mirror = createTailMirror({
    clock: rig.time,
    newId: nextId,
    onDrained: (_ferret, source) => proofs.push(source),
  });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', old);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  mirror.unlink();
  connection.daemon.close('ended');
  connection.process.close('ended');
  rig.crash('boot-2');
  rig.files.append(old, line('unread after crash'));
  await mirror.detach('oak');
  const returned = await rig.connect();
  const reads = rig.files.reads.length;
  expect(await mirror.link(returned.peer)).toBe(true);
  expect(returned.daemonT.sent.some(frame => frame.t === 'req' && frame.method === 'tails.attach')).toBe(false);
  expect(rig.files.reads).toHaveLength(reads);
  expect(await rig.host.handlers['tails.detach']!({ ferretId: 'oak' })).toMatchObject({
    ok: true,
    value: { head: { seq: 1 }, unread: true },
  });
  expect(proofs).toEqual([]);
  leave?.();
  mirror.unlink();
  await rig.host.stop();
});

test('P7: replacing the file after its EOF snapshot cannot prove either object was drained', async () => {
  const files = memoryFiles({ sourced: true });
  let replaceOnSnapshot = false;
  const rig = tailRig({
    files: {
      ...files,
      watch: () => () => {},
      read: async (file, from, max) => {
        const result = await files.read(file, from, max);
        if (max === 0 && replaceOnSnapshot) {
          replaceOnSnapshot = false;
          files.replace(old, line('fresh') + line('unread'));
        }
        return result;
      },
    },
  });
  files.append(old, '');
  const connection = await rig.connect();
  const proofs: string[] = [];
  const mirror = createTailMirror({
    clock: rig.time,
    newId: nextId,
    onDrained: (_ferret, source) => proofs.push(source),
  });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', old);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  files.append(old, line('stale'));
  replaceOnSnapshot = true;
  await mirror.detach('oak');
  const records = mirror
    .view('oak')
    ?.all()
    .map(row => row.recordId);
  leave?.();
  mirror.unlink();
  await rig.host.stop();
  expect(records).toEqual(['fresh']);
  expect(proofs).toEqual([]);
});

test('P7: an oversized unfinished final line cannot prove absence', async () => {
  const files = memoryFiles({ sourced: true });
  const rig = tailRig({ files: { ...files, watch: () => () => {} } });
  files.append(old, '');
  const connection = await rig.connect();
  const proofs: string[] = [];
  const mirror = createTailMirror({
    clock: rig.time,
    newId: nextId,
    onDrained: (_ferret, source) => proofs.push(source),
  });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', old);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  files.append(old, '{"id":"' + 'x'.repeat(MAX_LINE_BYTES));
  await mirror.detach('oak');
  const kinds = mirror
    .view('oak')
    ?.all()
    .map(row => row.kind);
  leave?.();
  mirror.unlink();
  await rig.host.stop();
  expect(kinds).toHaveLength(1);
  expect(proofs).toEqual([]);
});

test('P4b: the old tap keeps its fixed EOF while the new selection is saved', async () => {
  const held = Promise.withResolvers<void>();
  const selecting = Promise.withResolvers<void>();
  const rig: ReturnType<typeof tailRig> = tailRig({
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: async saved => {
        const latest = Object.values(JSON.parse(saved.cursors).sources as Record<string, { file: string }>).at(
          -1,
        )?.file;
        if (latest === next) {
          selecting.resolve();
          await held.promise;
        }
        return rig.writer.checkpoint(saved);
      },
      flush: () => rig.writer.flush(),
      stop: () => rig.writer.stop(),
    },
  });
  rig.files.append(old, line('before'));
  rig.files.append(next, line('after'));
  const handlers = rig.host.handlers;
  await handlers['tails.attach']!(attachment);
  await settle();
  const switched = handlers['tails.attach']!({ ...attachment, file: next });
  await selecting.promise;
  const reads = rig.files.reads.length;
  rig.files.append(old, line('past snapshot'));
  await settle();
  const whileSelecting = rig.files.reads.slice(reads).filter(read => read.file === old && read.max > 0);
  held.resolve();
  expect((await switched).ok).toBe(true);
  await settle();
  const records = rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').values().flat();
  await rig.host.stop();
  expect({ records, readsPastSnapshot: whileSelecting.length }).toEqual({
    records: ['before', 'after'],
    readsPastSnapshot: 0,
  });
});
