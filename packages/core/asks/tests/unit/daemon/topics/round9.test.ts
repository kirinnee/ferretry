import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = '2026-12-18T00:00:00.000Z';
const CUTOFF = '2026-12-11T00:00:00.000Z';
let rig: AsksRig;
const running = new Set<string>();
let onRead: (() => Promise<void>) | undefined;
let boardDown = false;
let changed: () => void = () => undefined;
const makeService = () =>
  new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => changed() },
    activity: ((key: string) =>
      key === 'board'
        ? {
            runningOn: async (topic: string) => {
              if (boardDown) throw new Error('board is upgrading');
              const n = running.has(topic) ? 1 : 0;
              await onRead?.();
              return n;
            },
          }
        : { active: async () => [] }) as never,
  });
beforeAll(async () => {
  rig = await asksRig({ now: () => NOW });
});
afterAll(async () => await rig.dispose());

test('159 ASCII units plus an emoji produce a lossless topic summary in SQLite', async () => {
  const call = routeDispatcher(topicRoutes(makeService()));
  const premise = `${'a'.repeat(159)}😀tail`;
  const made = await call({
    method: 'POST',
    path: '/v1/topics',
    query: [],
    headers: human as never,
    body: JSON.stringify({ topic: { title: 'Unicode', premise, tabs: [] } }),
  });
  expect(made.status).toBe(200);
  const { id } = jsonBody(made) as { id: string };
  const rows = await rig
    .db()
    .read<{ summary: string; why: string; bytes: string }>(
      'SELECT summary, why, hex(summary) AS bytes FROM asks WHERE id = ?',
      [Number(id.slice(1))],
    );
  expect(rows).toMatchObject({ ok: true, value: [{ summary: `${'a'.repeat(159)}…`, why: premise }] });
  if (rows.ok) expect(rows.value[0]?.bytes).not.toContain('EFBFBD');
});

test('a whole agenda PUT with due: Tomorrow refuses the unknown round field with HTTP 400 naming due', async () => {
  const call = routeDispatcher(topicRoutes(makeService()));
  const send = async (method: string, path: string, body: unknown) =>
    await call({
      method,
      path,
      query: [],
      headers: human as never,
      body: JSON.stringify(body),
    });
  const madeTopic = await send('POST', '/v1/topics', { topic: { title: 'Strict', premise: 'p', tabs: [] } });
  const topic = jsonBody(madeTopic) as { id: string };
  const agenda = {
    title: 'Strict round',
    topic: topic.id,
    premise: 'p',
    whereWeAre: 'w',
    rounds: [{ action: { type: 'got-it' }, after: 'a' }],
  };
  const made = jsonBody(await send('POST', '/v1/agendas', { agenda })) as { id: string; etag: string };
  const put = await send('PUT', `/v1/agendas/${made.id}`, {
    etag: made.etag,
    agenda: { ...agenda, rounds: [{ ...agenda.rounds[0], due: 'Tomorrow' }] },
  });
  expect(put.status).toBe(400);
  expect(JSON.stringify(jsonBody(put))).toContain('due');
});

test('close and owner notes at 2048 units never split a character in SQLite', async () => {
  const asks = rig.service().view('asks');
  for (const length of [2_047, 2_048, 2_049]) {
    const note = `${'a'.repeat(length - 2)}😀`;
    const id = await asks.raise(
      { kind: 'notice', title: 'Note', why: 'w', raisedBy: 'daemon' },
      { requestId: `unicode-close-${length}` },
    );
    await asks.close(id, { reason: 'withdrawn', note }, { requestId: `unicode-close-note-${length}` });
    const stored = await rig
      .db()
      .read<{ text: string; bytes: string }>('SELECT text, hex(text) AS bytes FROM ask_messages WHERE ask_id = ?', [
        Number(id.slice(1)),
      ]);
    expect(stored.ok).toBe(true);
    if (stored.ok) {
      expect(stored.value[0]?.text).toBe(length <= 2_048 ? note : 'a'.repeat(length - 2));
      expect(stored.value[0]?.bytes).not.toContain('EFBFBD');
    }
    const owner = await asks.raise(
      { kind: 'notice', title: 'Owner note', why: 'w', raisedBy: 'daemon' },
      { requestId: `unicode-owner-${length}` },
    );
    await asks.ownerAction(
      { action: 'resolve', ask: owner, note },
      { requestId: `unicode-owner-note-${length}`, by: 'host' },
    );
    const agent = await rig
      .service()
      .view('f1')
      .raise(
        { kind: 'notice', title: 'Agent note', why: 'w', raisedBy: 'agent', from: 'f1' },
        { requestId: `unicode-say-${length}` },
      );
    await rig.service().say(agent, note, { requestId: `unicode-say-note-${length}`, by: 'f1' });
    const derived = await rig
      .db()
      .read<{ text: string; bytes: string }>(
        'SELECT text, hex(text) AS bytes FROM ask_messages WHERE ask_id IN (?, ?)',
        [Number(owner.slice(1)), Number(agent.slice(1))],
      );
    expect(derived).toMatchObject({
      ok: true,
      value: [
        { text: length <= 2_048 ? note : 'a'.repeat(length - 2) },
        { text: length <= 2_048 ? note : 'a'.repeat(length - 2) },
      ],
    });
    if (derived.ok) expect(derived.value.every(row => !row.bytes.includes('EFBFBD'))).toBe(true);
    const refused = await rig
      .service()
      .say(agent, `${'a'.repeat(3_000)}\ud800`, { requestId: `unicode-say-malformed-${length}`, by: 'f1' })
      .catch(error => error);
    expect(refused.message).toContain('lone surrogate');
  }
});

test('an interrupted archive with newly attached work is reopened at startup; an idle archive stays archived; a second pass changes nothing', async () => {
  const topics = makeService();
  running.clear();
  const live = await topics.createTopic(
    'asks',
    { topic: { title: 'Live', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-live' },
  );
  const idle = await topics.createTopic(
    'asks',
    { topic: { title: 'Idle', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-idle' },
  );
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id IN (?, ?)',
      params: ['2026-12-01T00:00:00.000Z', Number(live.id.slice(1)), Number(idle.id.slice(1))],
    },
  ]);
  // Board reads zero. Work attaches and touch runs while the topic is open. The process stops after SQLite commits.
  onRead = async () => {
    onRead = undefined;
    running.add(live.id);
    await topics.touch(live.id);
  };
  changed = () => {
    throw new Error('process stopped after archive commit');
  };
  const stopped = await topics.archiveTopic(live.id, CUTOFF).catch(error => error as Error);
  expect(stopped).toBeInstanceOf(Error);
  expect((stopped as Error).message).toContain('process stopped');
  changed = () => undefined;
  expect(await topics.archiveTopic(idle.id, CUTOFF)).toBe('archived');
  await rig.restart();
  const restarted = makeService();
  // The startup pass uses the same method as the scheduled retention listing.
  await restarted.reconcileArchivedTopics();
  expect((await restarted.readTopic(live.id, { existing: false }))?.state).toBe('open');
  expect((await restarted.readTopic(idle.id, { existing: false }))?.state).toBe('archived');
  const before = await Promise.all([
    restarted.readTopic(live.id, { existing: false }),
    restarted.readTopic(idle.id, { existing: false }),
  ]);
  const messages = await rig.db().read('SELECT * FROM ask_messages', []);
  await restarted.dueTopics(CUTOFF, 200);
  await restarted.reconcileArchivedTopics();
  expect(
    await Promise.all([
      restarted.readTopic(live.id, { existing: false }),
      restarted.readTopic(idle.id, { existing: false }),
    ]),
  ).toEqual(before);
  expect(await rig.db().read('SELECT * FROM ask_messages', [])).toEqual(messages);
  const notes = await rig
    .db()
    .read<{ text: string }>('SELECT text FROM ask_messages WHERE ask_id = ?', [Number(live.id.slice(1))]);
  expect(notes).toMatchObject({ ok: true, value: [{ text: expect.stringContaining('Topic reopened:') }] });
});

const markers = async () =>
  await rig
    .db()
    .read<{ ask_id: number; verify_pending: string | null }>(
      'SELECT ask_id, verify_pending FROM ask_objects WHERE verify_pending IS NOT NULL ORDER BY ask_id',
      [],
    );
const reopenNotes = async () =>
  await rig.db().read<{ n: number }>("SELECT count(*) AS n FROM ask_messages WHERE text LIKE 'Topic reopened:%'", []);

test('an archive under a one-day archiveAfter survives a restart: still archived, no message, no new stamp', async () => {
  const topics = makeService();
  running.clear();
  const idle = await topics.createTopic(
    'asks',
    { topic: { title: 'Short age', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-short-age' },
  );
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?',
      params: ['2026-12-15T00:00:00.000Z', Number(idle.id.slice(1))],
    },
  ]);
  expect(await topics.archiveTopic(idle.id, '2026-12-17T00:00:00.000Z')).toBe('archived');
  const stamp = await rig.db().read('SELECT closed_at, version FROM asks WHERE id = ?', [Number(idle.id.slice(1))]);
  const notes = await reopenNotes();
  await rig.restart();
  const restarted = makeService();
  await restarted.reconcileArchivedTopics();
  await restarted.dueTopics('2026-12-17T00:00:00.000Z', 200);
  expect((await restarted.readTopic(idle.id, { existing: false }))?.state).toBe('archived');
  expect(await rig.db().read('SELECT closed_at, version FROM asks WHERE id = ?', [Number(idle.id.slice(1))])).toEqual(
    stamp,
  );
  expect(await reopenNotes()).toEqual(notes);
  // The second activity read finished, so nothing is owed.
  expect(await markers()).toMatchObject({ ok: true, value: [] });
});

test('a Board that cannot answer leaves archived topics untouched, marked or not, and the pass asks each marked one once and carries on', async () => {
  const topics = makeService();
  running.clear();
  const unmarked = await topics.createTopic(
    'asks',
    { topic: { title: 'Unmarked', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-down-unmarked' },
  );
  const marked = await topics.createTopic(
    'asks',
    { topic: { title: 'Marked', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-down-marked' },
  );
  const second = await topics.createTopic(
    'asks',
    { topic: { title: 'Second', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-down-second' },
  );
  const ids = [unmarked, marked, second].map(topic => Number(topic.id.slice(1)));
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id IN (?, ?, ?)',
      params: ['2026-12-01T00:00:00.000Z', ...ids],
    },
  ]);
  for (const topic of [unmarked, marked, second]) expect(await topics.archiveTopic(topic.id, CUTOFF)).toBe('archived');
  // The archives above cleared their marks; two are interrupted again (the marks a crash leaves).
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET verify_pending = ? WHERE ask_id IN (?, ?)',
      params: ['2026-12-18T00:00:01.000Z', ids[1], ids[2]],
    },
  ]);
  const before = await rig.db().read('SELECT id, state, version, closed_at FROM asks WHERE id IN (?, ?, ?)', ids);
  const notes = await reopenNotes();
  let reads = 0;
  boardDown = true;
  onRead = undefined;
  const counting = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) =>
      key === 'board'
        ? {
            runningOn: async () => {
              reads += 1;
              throw new Error('board is upgrading');
            },
          }
        : { active: async () => [] }) as never,
  });
  await counting.reconcileArchivedTopics();
  await counting.dueTopics(CUTOFF, 200);
  boardDown = false;
  expect(reads).toBe(2);
  expect(await rig.db().read('SELECT id, state, version, closed_at FROM asks WHERE id IN (?, ?, ?)', ids)).toEqual(
    before,
  );
  expect(await reopenNotes()).toEqual(notes);
  expect(await markers()).toMatchObject({ ok: true, value: [{ ask_id: ids[1] }, { ask_id: ids[2] }] });
  // The owners answer again: nothing runs, so the marks are cleared and the topics stay archived.
  await makeService().reconcileArchivedTopics();
  expect(await markers()).toMatchObject({ ok: true, value: [] });
  expect(await rig.db().read('SELECT id, state, version, closed_at FROM asks WHERE id IN (?, ?, ?)', ids)).toEqual(
    before,
  );
});

test('an archive whose second activity read cannot be answered stays archived and marked', async () => {
  const topics = makeService();
  running.clear();
  const topic = await topics.createTopic(
    'asks',
    { topic: { title: 'Unknown after', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'archive-unknown-after' },
  );
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?',
      params: ['2026-12-01T00:00:00.000Z', Number(topic.id.slice(1))],
    },
  ]);
  onRead = async () => {
    onRead = undefined;
    boardDown = true;
  };
  expect(await topics.archiveTopic(topic.id, CUTOFF)).toBe('archived');
  boardDown = false;
  expect((await topics.readTopic(topic.id, { existing: false }))?.state).toBe('archived');
  expect(await markers()).toMatchObject({ ok: true, value: [{ ask_id: Number(topic.id.slice(1)) }] });
  await topics.reconcileArchivedTopics();
  expect(await markers()).toMatchObject({ ok: true, value: [] });
});

test('reconciliation walks beyond the first 200 marked topics', async () => {
  const before = '2026-12-01T00:00:00.000Z';
  await write(rig, [
    {
      sql: `INSERT INTO asks (id, kind, state, title, why, urgency, waiting, about_kind, raised_by, raiser, raised_at, closed_at, version, summary, wording)
      WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n WHERE v < 201)
      SELECT 10000 + v, 'topic', 'archived', 'Page', 'p', 1, 'ferret', 'machine', 'daemon', 'asks', ?, ?, 2, 'p', 'page' FROM n`,
      params: [before, NOW],
    },
    {
      sql: `INSERT INTO ask_objects(ask_id, topic_id, body_json, updated_at, verify_pending) SELECT id, NULL, '{"tabs":[]}', ?, ? FROM asks WHERE id > 10000`,
      params: [before, NOW],
    },
  ]);
  for (let id = 10001; id <= 10201; id += 1) running.add(`A${id}`);
  await makeService().reconcileArchivedTopics();
  expect(await rig.db().read('SELECT count(*) AS n FROM asks WHERE id > 10000 AND state = ?', ['open'])).toMatchObject({
    ok: true,
    value: [{ n: 201 }],
  });
  expect(await markers()).toMatchObject({ ok: true, value: [] });
});
