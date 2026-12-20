import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { FerretId } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { createCodexTranslator } from '../../../../../plugins/codex/tail/lib/translator.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import { memoryFiles, nextId, settle, tailRig } from './support.ts';

test('an unreadable outgoing Codex source presents one gap when switching, including after a host restart', async () => {
  const old = '/demo/old.jsonl';
  const next = '/demo/new.jsonl';
  const files = memoryFiles();
  let unavailable = false;
  const rig = tailRig({
    translators: () => createCodexTranslator(),
    files: {
      ...files,
      read: (...args) => (unavailable && args[0] === old ? Promise.resolve(err('unreadable')) : files.read(...args)),
    },
  });
  const message = (message: string) =>
    `${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } })}\n`;
  files.append(old, message('invented old message'));
  files.append(next, message('invented new message'));
  let connection = await rig.connect();
  const follow = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'codex', file });
  await follow(old);
  await settle();
  unavailable = true;
  expect((await follow(next)).ok).toBe(true);
  await settle();
  const gaps = () =>
    (
      rig.db.raw.query("SELECT CAST(body AS TEXT) AS body FROM tail_log WHERE kind = 'turn' ORDER BY g").all() as {
        body: string;
      }[]
    ).map(row => JSON.parse(row.body).text);
  expect(gaps()).toEqual(['the end of the earlier transcript could not be read']);
  await rig.restart('after-switch');
  connection = await rig.connect();
  expect((await follow(next)).ok).toBe(true);
  await settle();
  expect(gaps()).toEqual(['the end of the earlier transcript could not be read']);
  await rig.host.stop();
});

test('the runtime invalidates the old translator cursor after explicitly recording an unreadable source', async () => {
  const rig = tailRig();
  const runtime = createTailRuntime({
    ferret: 'oak' as FerretId,
    boot: 'gap',
    log: rig.writer,
    clock: rig.time,
    masker: literalMasker(),
    translator: createCodexTranslator(),
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
  });
  const bytes = (message: string) =>
    new TextEncoder().encode(`${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } })}\n`);
  const old = bytes('invented first');
  expect(
    (
      await runtime.ingest({
        input: { source: 'transcript', file: '/demo/old.jsonl', from: 0, identity: 'i:1:2', bytes: old },
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await runtime.ingest({
        input: {
          source: 'transcript',
          file: '/demo/old.jsonl',
          from: old.length,
          identity: 'i:1:2',
          bytes: new Uint8Array(),
          lost: { why: 'source-unreadable' },
        },
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await runtime.ingest({
        input: {
          source: 'transcript',
          file: '/demo/new.jsonl',
          from: 0,
          identity: 'i:1:3',
          bytes: bytes('invented second'),
        },
      })
    ).ok,
  ).toBe(true);
  const rows = rig.db.raw
    .query("SELECT CAST(body AS TEXT) AS body FROM tail_log WHERE kind = 'turn' ORDER BY g")
    .all() as { body: string }[];
  expect(rows.map(row => JSON.parse(row.body).text)).toEqual(['the end of the earlier transcript could not be read']);
  await rig.host.stop();
});

test('selecting a not-yet-created Codex source and learning its later identity is the same selection without a gap', async () => {
  const rig = tailRig({ translators: () => createCodexTranslator() });
  const old = '/demo/old.jsonl';
  const future = '/demo/future.jsonl';
  const message = (message: string) =>
    `${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } })}\n`;
  rig.files.append(old, message('invented old prompt'));
  const connection = await rig.connect();
  const follow = (file: string) =>
    connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'codex', file });
  expect((await follow(old)).ok).toBe(true);
  await settle();
  expect((await follow(future)).ok).toBe(true);
  rig.files.append(future, message('invented new prompt'));
  await settle();
  expect(rig.db.raw.query("SELECT count(*) AS n FROM tail_log WHERE kind = 'turn'").get()).toEqual({ n: 0 });
  expect(rig.db.raw.query("SELECT count(*) AS n FROM tail_log WHERE kind = 'user'").get()).toEqual({ n: 2 });
  await rig.host.stop();
});

for (const partial of [false, true])
  test(`a Codex switch reports exactly the bytes left behind: partial=${partial}`, async () => {
    const rig = tailRig({ translators: () => createCodexTranslator() });
    const old = '/demo/outgoing.jsonl';
    const next = '/demo/incoming.jsonl';
    const message = (text: string) =>
      `${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: text } })}\n`;
    rig.files.append(old, message('before') + (partial ? message('unfinished').trimEnd().slice(0, -1) : ''));
    rig.files.append(next, message('after'));
    await rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'codex', file: old });
    await settle();
    expect((await rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'codex', file: next }))?.ok).toBe(
      true,
    );
    await settle();
    expect((await rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'codex', file: next }))?.ok).toBe(
      true,
    );
    const kinds = rig.db.raw
      .query('SELECT kind FROM tail_log ORDER BY g')
      .all()
      .map(row => (row as { kind: string }).kind);
    await rig.host.stop();
    expect(kinds).toEqual(partial ? ['user', 'turn', 'user'] : ['user', 'user']);
  });

test('detach and resume of a partial Codex line keeps its turn context and writes no rotation gap', async () => {
  const rig = tailRig({ translators: () => createCodexTranslator() });
  const file = '/demo/resuming.jsonl';
  const event = (type: string, payload: object) => `${JSON.stringify({ type, payload })}\n`;
  const whole = event('event_msg', { type: 'user_message', message: 'invented resumed message' });
  const half = Math.floor(whole.length / 2);
  rig.files.append(file, event('event_msg', { type: 'task_started', turn_id: 'invented-turn' }) + whole.slice(0, half));
  const follow = () => rig.host.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'codex', file });
  const savedTurn = () => {
    const view = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
    const source = Object.values(JSON.parse(view.cursors).sources as Record<string, { cursor: string }>).at(-1);
    return source?.cursor ? (JSON.parse(source.cursor) as { t?: string }).t : undefined;
  };
  await follow();
  await settle();
  expect(savedTurn()).toBe('invented-turn');
  const detached = await rig.host.handlers['tails.detach']?.({ ferretId: 'oak' });
  expect(detached).toMatchObject({ ok: true, value: { unread: true } });
  expect(savedTurn()).toBe('invented-turn');
  await follow();
  rig.files.append(file, whole.slice(half));
  await settle();
  expect(rig.db.raw.query("SELECT count(*) AS n FROM tail_log WHERE kind = 'user'").get()).toEqual({ n: 1 });
  expect(rig.db.raw.query("SELECT count(*) AS n FROM tail_log WHERE record_id LIKE 'gap:%'").get()).toEqual({ n: 0 });
  expect(savedTurn()).toBe('invented-turn');
  await rig.host.stop();
});
