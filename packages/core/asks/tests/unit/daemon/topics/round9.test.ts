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
  expect(rows).toMatchObject({ ok: true, value: [{ summary: 'a'.repeat(159), why: premise }] });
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
  await restarted.reconcileArchivedTopics(CUTOFF);
  expect((await restarted.readTopic(live.id, { existing: false }))?.state).toBe('open');
  expect((await restarted.readTopic(idle.id, { existing: false }))?.state).toBe('archived');
  const before = await Promise.all([
    restarted.readTopic(live.id, { existing: false }),
    restarted.readTopic(idle.id, { existing: false }),
  ]);
  const messages = await rig.db().read('SELECT * FROM ask_messages', []);
  await restarted.dueTopics(CUTOFF, 200);
  await restarted.reconcileArchivedTopics(CUTOFF);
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

test('archive reconciliation walks beyond the first 200 recent topics', async () => {
  const before = '2026-12-01T00:00:00.000Z';
  await write(rig, [
    {
      sql: `INSERT INTO asks (id, kind, state, title, why, urgency, waiting, about_kind, raised_by, raiser, raised_at, closed_at, version, summary, wording)
      WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n WHERE v < 201)
      SELECT 10000 + v, 'topic', 'archived', 'Page', 'p', 1, 'ferret', 'machine', 'daemon', 'asks', ?, ?, 2, 'p', 'page' FROM n`,
      params: [before, NOW],
    },
    {
      sql: `INSERT INTO ask_objects(ask_id, topic_id, body_json, updated_at) SELECT id, NULL, '{"tabs":[]}', ? FROM asks WHERE id > 10000`,
      params: [before],
    },
  ]);
  for (let id = 10001; id <= 10201; id += 1) running.add(`A${id}`);
  await makeService().reconcileArchivedTopics(CUTOFF);
  expect(await rig.db().read('SELECT count(*) AS n FROM asks WHERE id > 10000 AND state = ?', ['open'])).toMatchObject({
    ok: true,
    value: [{ n: 201 }],
  });
});
