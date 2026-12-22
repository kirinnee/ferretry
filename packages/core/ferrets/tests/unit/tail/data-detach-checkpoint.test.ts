import { expect, test } from 'bun:test';
import { err, milliseconds } from '@ferretry/std';
import type { Translator } from '../../../contract/index.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import { LANE_LIMITS } from '../../../daemon/lib/tail/lanes.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const metadataTranslator: Translator<never> = {
  harness: 'fake',
  translate: ({ input }) => ({
    records: [],
    registers: [],
    proofs: [],
    gaps: [],
    cursor: input.source === 'transcript' ? String(input.from + input.bytes.length) : 'none',
    consumed: input.source === 'transcript' ? input.bytes.length : 0,
  }),
};

test('detach joins a timed-out ingest checkpoint before a new attachment can replace its source', async () => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let first = true;
  const rig: ReturnType<typeof tailRig> = tailRig({
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: async saved => {
        if (first && saved.records.length > 0) {
          first = false;
          started.resolve();
          await gate.promise;
        }
        return rig.writer.checkpoint(saved);
      },
      flush: () => rig.writer.flush(),
      stop: () => rig.writer.stop(),
    },
  });
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  rig.files.append(old, line('old'));
  rig.files.append(next, '');
  const connection = await rig.connect();
  const attach = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await attach(old);
  await started.promise;
  await rig.time.advance(LANE_LIMITS.translate.deadlineMs);
  await settle();
  let detached = false;
  const detaching = connection.peer
    .call(nextId(), 'tails.detach', { ferretId: 'oak' }, { deadlineMs: 10_000 })
    .then(result => {
      detached = true;
      return result;
    });
  await settle();
  await rig.time.advance(0);
  await settle();
  expect(detached).toBe(false);
  gate.resolve();
  await detaching;
  expect((await attach(next)).ok).toBe(true);
  await settle();
  const posted = rig.db.posted.length;
  await rig.time.advance(250);
  await settle();
  expect(rig.db.posted).toHaveLength(posted);
  const row = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
  expect(Object.values(JSON.parse(row.cursors).sources as Record<string, { file: string }>).at(-1)?.file).toBe(next);
  await rig.host.stop();
});

test('a database request deadline ends a timed-out ingest and releases detach without an external answer', async () => {
  const started = Promise.withResolvers<void>();
  let first = true;
  const rig: ReturnType<typeof tailRig> = tailRig({
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: async saved => {
        if (first && saved.records.length > 0) {
          first = false;
          started.resolve();
          await rig.time.sleep(milliseconds(7500));
          return err({ kind: 'timeout' });
        }
        return rig.writer.checkpoint(saved);
      },
      flush: () => rig.writer.flush(),
      stop: () => rig.writer.stop(),
    },
  });
  const file = '/demo/deadline.jsonl';
  rig.files.append(file, line('old'));
  const connection = await rig.connect();
  await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await started.promise;
  await rig.time.advance(LANE_LIMITS.translate.deadlineMs);
  let detached = false;
  const detaching = connection.peer
    .call(nextId(), 'tails.detach', { ferretId: 'oak' }, { deadlineMs: 10_000 })
    .then(result => {
      detached = true;
      return result;
    });
  await settle();
  await rig.time.advance(0);
  await settle();
  expect(detached).toBe(false);
  await rig.time.advance(2500);
  await settle();
  expect((await detaching).ok).toBe(true);
  expect(detached).toBe(true);
  await rig.host.stop();
});

test('a refused selection followed by detach leaves no old checkpoint timer or late write in the same process', async () => {
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  let fail = true;
  const rig: ReturnType<typeof tailRig> = tailRig({
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: saved => {
        const sources = Object.values(JSON.parse(saved.cursors).sources as Record<string, { file: string }>);
        if (fail && sources.at(-1)?.file === next) {
          fail = false;
          return Promise.resolve(err({ kind: 'failed', message: 'invented select refusal' }));
        }
        return rig.writer.checkpoint(saved);
      },
      flush: () => rig.writer.flush(),
      stop: () => rig.writer.stop(),
    },
  });
  rig.files.append(old, '');
  rig.files.append(next, '');
  const connection = await rig.connect();
  const attach = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  expect((await attach(old)).ok).toBe(true);
  await settle();
  const baseline = rig.time.pending();
  rig.files.append(old, '{"id":"partial');
  await settle();
  expect((await attach(next)).ok).toBe(false);
  await connection.peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
  expect((await attach(next)).ok).toBe(true);
  await settle();
  expect(rig.time.pending()).toBe(baseline);
  const posted = rig.db.posted.length;
  await rig.time.advance(250);
  await settle();
  expect(rig.db.posted).toHaveLength(posted);
  const row = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
  expect(Object.values(JSON.parse(row.cursors).sources as Record<string, { file: string }>).at(-1)?.file).toBe(next);
  await rig.host.stop();
});

test('detach joins a coalesced checkpoint already waiting for its database retry deadline', async () => {
  let writer!: ReturnType<typeof createTailLogWriter>;
  const rig = tailRig({
    translators: () => metadataTranslator,
    writer: {
      head: id => writer.head(id),
      ensureFormat: id => writer.ensureFormat(id),
      append: (entry, group) => writer.append(entry, group),
      checkpoint: saved => writer.checkpoint(saved),
      stop: () => writer.stop(),
      flush: () => writer.flush(),
    },
  });
  let fail = false;
  let timedOut = false;
  writer = createTailLogWriter({
    clock: rig.time,
    db: {
      read: rig.db.read,
      mutate: mutation => {
        if (fail && !timedOut) {
          timedOut = true;
          return Promise.resolve(err({ kind: 'timeout' }));
        }
        return rig.db.mutate(mutation);
      },
    },
  });
  const file = '/demo/coalesced.jsonl';
  rig.files.append(file, '');
  await rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'fake', file });
  await settle();
  rig.files.append(file, 'invented metadata\n');
  await settle();
  fail = true;
  await rig.time.advance(250);
  await settle();
  expect(timedOut).toBe(true);
  let answered = false;
  const handler = rig.host.handlers['tails.detach'];
  if (handler === undefined) throw new Error('the test host must serve detach');
  const detaching = handler({ ferretId: 'oak' }).then(answer => {
    answered = true;
    return answer;
  });
  await settle();
  await rig.time.advance(0);
  await settle();
  const early = answered;
  await rig.time.advance(1_000);
  expect((await detaching).ok).toBe(true);
  const view = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
  expect(JSON.parse(view.cursors).transcriptOffset).toBeGreaterThan(0);
  await rig.host.stop();
  expect(early).toBe(false);
});

const meta = '{"type":"session_meta","payload":{}}\n';

test('progress made while a timer save is under way is saved before detach answers, and never after a new attachment', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let hold = false;
  const rig: ReturnType<typeof tailRig> = tailRig({
    files,
    translators: () => metadataTranslator,
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: async saved => {
        if (hold) {
          hold = false;
          started.resolve();
          await gate.promise;
        }
        return rig.writer.checkpoint(saved);
      },
      flush: () => rig.writer.flush(),
      stop: () => rig.writer.stop(),
    },
  });
  const old = '/demo/old.jsonl';
  const next = '/demo/next.jsonl';
  files.append(old, '');
  files.append(next, '');
  const connection = await rig.connect();
  const attach = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  const saved = () =>
    JSON.parse((rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string }).cursors);
  await attach(old);
  await settle();
  hold = true;
  files.append(old, meta);
  await settle();
  await rig.time.advance(250);
  await started.promise;
  files.append(old, meta);
  await settle();
  const detaching = connection.peer.call(nextId(), 'tails.detach', { ferretId: 'oak' }, { deadlineMs: 10_000 });
  await settle();
  await rig.time.advance(0);
  await settle();
  gate.resolve();
  expect((await detaching).ok).toBe(true);
  const atAnswer = saved().transcriptOffset;
  expect((await attach(next)).ok).toBe(true);
  await settle();
  await rig.time.advance(1_000);
  await settle();
  const last = Object.values(saved().sources as Record<string, { file: string }>).at(-1)?.file;
  await rig.host.stop();
  expect({ atAnswer, last }).toEqual({ atAnswer: meta.length * 2, last: next });
});
