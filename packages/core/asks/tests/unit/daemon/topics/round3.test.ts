/**
 * Review round 3 of the topics and agendas (PR 3520). CLASS A: an agenda round is answered EXACTLY ONCE, whatever the requests that
 * try, across restarts and across fresh request ids (the answer id its raiser receives is made from the agenda and the round).
 * CLASS B (snapshots): a topic or agenda is read as one moment, never a row from one version and a document from another.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { agendaAnswerId } from '../../../../daemon/lib/agenda-answers.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const NOW = () => new Date().toISOString();

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
const warnings: string[] = [];

/** The services over the rig's database as it is now (a restart makes new ones over the same file). */
const wire = (): void => {
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
};
beforeAll(async () => {
  rig = await asksRig({ now: NOW, applyDeadlineMs: 60, warn: message => void warnings.push(message) });
  wire();
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: unknown, body?: unknown, requestId?: string) =>
  await call({
    method,
    path,
    query: [],
    headers: (requestId === undefined ? who : { ...(who as object), 'x-fy-request-id': requestId }) as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] as unknown[] };
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Ship now' },
    { id: 'monday', label: 'Ship Monday' },
  ],
  recommended: 'monday',
  why: 'Friday deploys are risky.',
};
const GOT_IT = { action: { type: 'got-it' }, after: 'Closed.' };
const body = (topic: string, rounds: unknown[]) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
  links: { tasks: [], artifacts: [] },
});
const makeTopic = async () =>
  jsonBody(await send('POST', '/v1/topics', agentIn(LEAD), { topic: TOPIC, newItem: { reason: 'fixture' } })) as {
    id: string;
    etag: string;
  };
const makeAgenda = async (topic: string, rounds: unknown[] = [{ action: CHOICE, after: 'It goes out.' }]) =>
  jsonBody(await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: body(topic, rounds) })) as {
    id: string;
    etag: string;
  };
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readAgenda = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;
const choose = (id: string, etag: string, choice: string, requestId?: string) =>
  send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'choice', choice } }, requestId);
const rewrite = (id: string, etag: string, topic: string, rounds: unknown[]) =>
  send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), { etag, agenda: body(topic, rounds) });
const until = async (done: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 5000 && !(await done()); tries += 1) await new Promise(resolve => setImmediate(resolve));
};

/** A raiser that applies an answer by its id, once (the contract's idempotent `apply`), and may be held. */
const raiser = () => {
  const applied = new Map<string, string>();
  const calls: string[] = [];
  let hold: Promise<void> | undefined;
  let release = (): void => undefined;
  /** What the next calls do, in order, before it goes back to applying. */
  const behaviour = { next: [] as ('refused' | 'throws')[] };
  return {
    applied,
    calls,
    holdOn: () => {
      hold = new Promise<void>(resolve => (release = resolve));
    },
    release: () => release(),
    behaviour,
    source: {
      apply: async (applying: { answerId: string; answer: { choice?: string } }) => {
        calls.push(applying.answerId);
        await hold;
        const turn = behaviour.next.shift();
        if (turn === 'throws') throw new Error('the raiser fell over');
        if (turn === 'refused') return { refused: 'not now' };
        if (!applied.has(applying.answerId)) applied.set(applying.answerId, applying.answer.choice ?? '');
        return 'applied' as const;
      },
    },
  };
};

describe('an agenda round takes ONE answer (r3 class A)', () => {
  test('r1 #1 restart probe: the reply that outlived its deadline is settled with the raiser, and a fresh request id with another choice is refused', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const first = raiser();
    first.holdOn();
    rig.service().view(LEAD).registerSource(first.source);
    expect((await choose(made.id, made.etag, 'now', 'one')).status).toBe(503);
    // The daemon stops and starts again: nothing in memory knows the answer is out; the round does.
    await rig.restart();
    wire();
    first.release();
    rig.service().view(LEAD).registerSource(first.source);
    const monday = await choose(made.id, made.etag, 'monday', 'a-fresh-request-id');
    expect([monday.status, monday.body]).toEqual([409, expect.stringContaining('was answered')]);
    expect(monday.body).toContain('now');
    // The raiser applied ONE answer to the round, by the id made from the agenda and the round.
    expect([...first.applied]).toEqual([[agendaAnswerId(made.id, 0), 'now']]);
    const read = await readAgenda(made.id);
    expect(read).toMatchObject({ state: 'answered', closedAs: 'answered' });
    expect(read.answering).toBeUndefined();
    expect(read.agenda.rounds[0].reply.answer).toMatchObject({ choice: 'now' });
    // The request that was given up on is the one answer: its retry reads the stamp.
    expect((await choose(made.id, made.etag, 'now', 'one')).status).toBe(200);
    expect(first.applied.size).toBe(1);
  });

  test('after a restart a raiser that is still slow keeps the round pending: every reply is refused until it settles', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const slow = raiser();
    slow.holdOn();
    rig.service().view(LEAD).registerSource(slow.source);
    expect((await choose(made.id, made.etag, 'now')).status).toBe(503);
    await rig.restart();
    wire();
    rig.service().view(LEAD).registerSource(slow.source);
    // the first act after the restart asks the raiser again, by the same id, and gives up on it at the deadline
    expect((await choose(made.id, made.etag, 'monday')).status).toBe(503);
    const refused = await choose(made.id, made.etag, 'monday');
    expect([refused.status, refused.body]).toEqual([409, expect.stringContaining('an answer is being applied')]);
    // the same reply is refused too: no retry joins the attempt that is out
    expect((await choose(made.id, made.etag, 'now')).status).toBe(409);
    slow.release();
    await until(async () => (await readAgenda(made.id)).state === 'answered');
    expect([...slow.applied.values()]).toEqual(['now']);
    expect(new Set(slow.calls)).toEqual(new Set([agendaAnswerId(made.id, 0)]));
  });

  test('after a restart with no raiser to ask, the round stays pending and refuses any other reply', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const gone = raiser();
    gone.holdOn();
    rig.service().view(LEAD).registerSource(gone.source);
    expect((await choose(made.id, made.etag, 'now')).status).toBe(503);
    await rig.restart();
    wire();
    const refused = await choose(made.id, made.etag, 'monday');
    expect([refused.status, refused.body]).toEqual([409, expect.stringContaining('an answer is being applied')]);
    expect((await readAgenda(made.id)).answering).toBe(true);
    gone.release();
  });

  test('after a restart a raiser that refuses or fails what it was given leaves the round open: the owner may answer again', async () => {
    const topic = await makeTopic();
    for (const outcome of ['refused', 'throws'] as const) {
      const made = await makeAgenda(topic.id);
      const before = raiser();
      before.holdOn();
      rig.service().view(LEAD).registerSource(before.source);
      expect((await choose(made.id, made.etag, 'now')).status).toBe(503);
      await rig.restart();
      wire();
      // the raiser as it is after the restart: it turns down what it is asked again
      const after = raiser();
      after.behaviour.next.push(outcome);
      rig.service().view(LEAD).registerSource(after.source);
      // the round is settled first (the raiser turns it down: open again), then this reply is the round's first
      const again = await choose(made.id, made.etag, 'monday');
      expect(again.status).toBe(200);
      expect(await readAgenda(made.id)).toMatchObject({ state: 'answered' });
      expect([...after.applied.values()]).toEqual(['monday']);
      before.release();
    }
  });

  test('after a restart a rewrite of the agenda settles the answer that was out first, then is refused or goes on from the recorded round', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const slow = raiser();
    slow.holdOn();
    rig.service().view(LEAD).registerSource(slow.source);
    expect((await choose(made.id, made.etag, 'now')).status).toBe(503);
    await rig.restart();
    wire();
    slow.release();
    rig.service().view(LEAD).registerSource(slow.source);
    const read = await readAgenda(made.id);
    expect(read.answering).toBe(true);
    const next = await rewrite(made.id, read.etag, topic.id, [{ action: CHOICE, after: 'It goes out.' }, GOT_IT]);
    // settled (answered) before the write: the rewrite at the old etag finds the agenda moved on, never a lost reply
    expect(next.status).toBe(409);
    const after = await readAgenda(made.id);
    expect(after).toMatchObject({ state: 'answered' });
    expect(after.agenda.rounds[0].reply.answer).toMatchObject({ choice: 'now' });
    expect(
      (await rewrite(made.id, after.etag, topic.id, [{ action: CHOICE, after: 'It goes out.' }, GOT_IT])).status,
    ).toBe(200);
  });

  test('r3 withdraw probe: a close or an owner dismissal while the answer is out is refused, naming it; the raiser lands it and it is recorded', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const slow = raiser();
    slow.holdOn();
    rig.service().view(LEAD).registerSource(slow.source);
    expect((await choose(made.id, made.etag, 'now')).status).toBe(503);
    const view = rig.service().view('asks');
    const closed = await view
      .close(made.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-r3', by: 'host' })
      .catch((caught: unknown) => caught);
    expect(closed).toMatchObject({ code: 'busy', message: expect.stringContaining('an answer is being applied') });
    const dismissed = await view
      .ownerAction({ action: 'dismiss', ask: made.id as never }, { requestId: 'owner-dismiss-r3', by: 'host' })
      .catch((caught: unknown) => caught);
    expect(dismissed).toMatchObject({ code: 'busy' });
    slow.release();
    await until(async () => (await readAgenda(made.id)).state === 'answered');
    expect(await readAgenda(made.id)).toMatchObject({ state: 'answered', closedAs: 'answered' });
    expect([...slow.applied.values()]).toEqual(['now']);
  });

  test('a fresh request id with the SAME reply never joins the attempt that is out: it is refused, and the one attempt is the answer', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const slow = raiser();
    slow.holdOn();
    rig.service().view(LEAD).registerSource(slow.source);
    expect((await choose(made.id, made.etag, 'now', 'first')).status).toBe(503);
    const retry = await choose(made.id, made.etag, 'now', 'second');
    expect([retry.status, retry.body]).toEqual([
      409,
      expect.stringContaining('an answer is being applied; read it again shortly'),
    ]);
    slow.release();
    await until(async () => (await readAgenda(made.id)).answering === undefined);
    expect(slow.applied.size).toBe(1);
    expect(new Set(slow.calls)).toEqual(new Set([agendaAnswerId(made.id, 0)]));
    // the same reply again, and another one: the round is answered once
    expect((await choose(made.id, made.etag, 'now', 'third')).status).toBe(200);
    const other = await choose(made.id, made.etag, 'monday', 'fourth');
    expect([other.status, other.body]).toEqual([409, expect.stringContaining('was answered')]);
    expect(
      (await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: made.etag, reply: { type: 'later' } }))
        .status,
    ).toBe(409);
    expect(slow.applied.size).toBe(1);
  });

  test('every round has its own answer id: a thread that goes on is answered again, once per round', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const quick = raiser();
    rig.service().view(LEAD).registerSource(quick.source);
    expect((await choose(made.id, made.etag, 'now')).status).toBe(200);
    const read = await readAgenda(made.id);
    expect(
      (
        await rewrite(made.id, read.etag, topic.id, [
          { action: CHOICE, after: 'It goes out.' },
          { action: CHOICE, after: 'Done.' },
        ])
      ).status,
    ).toBe(200);
    const second = await readAgenda(made.id);
    expect((await choose(made.id, second.etag, 'monday')).status).toBe(200);
    expect([...quick.applied]).toEqual([
      [agendaAnswerId(made.id, 0), 'now'],
      [agendaAnswerId(made.id, 1), 'monday'],
    ]);
  });

  test('a reply that outlives its deadline and whose request id is used again with another reply is a different request, refused', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const slow = raiser();
    slow.holdOn();
    rig.service().view(LEAD).registerSource(slow.source);
    expect((await choose(made.id, made.etag, 'now', 'same-id')).status).toBe(503);
    expect((await choose(made.id, made.etag, 'monday', 'same-id')).status).toBe(409);
    slow.release();
    await until(async () => (await readAgenda(made.id)).state === 'answered');
  });
});

describe('a topic or agenda is read as one moment (r3 class B #4, r4 #4)', () => {
  /** A store whose first read transaction is preceded by `between` (a writer that got in): one transaction sees one moment. */
  const splitRead = (between: () => Promise<void>) => {
    const real = rig.store();
    let armed = true;
    return new TopicsService({
      store: {
        ask: (id: number) => real.ask(id),
        one: (plan: never) => real.one(plan),
        rows: (plan: never) => real.rows(plan),
        together: async (plans: never) => {
          if (armed) {
            armed = false;
            await between();
          }
          return await real.together(plans);
        },
      } as never,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
  };

  test('the reviewer probe: the row is answered, a round is appended, the document is read: the pair is one moment', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: GOT_IT.action, after: 'Closed.' }]);
    expect(
      (await send('POST', `/v1/agendas/${made.id}/answer`, human, { etag: made.etag, reply: { type: 'got-it' } }))
        .status,
    ).toBe(200);
    const answered = await readAgenda(made.id);
    const reader = splitRead(async () => {
      expect(
        (await rewrite(made.id, answered.etag, topic.id, [GOT_IT, { action: CHOICE, after: 'Out.' }])).status,
      ).toBe(200);
    });
    const read = await reader.readAgenda(made.id as never, { existing: true });
    // the new round is a choice, still waiting: no reply of the first round is attached to it
    expect(read?.agenda.rounds).toHaveLength(2);
    expect(read?.state).toBe('open');
    expect(read?.agenda.rounds[1]?.reply).toBeUndefined();
    expect(read?.action.type).toBe('choice');
  });

  test('a topic read splits the same way: its etag and tabs come from one version', async () => {
    const topic = await makeTopic();
    const read = jsonBody(await send('GET', `/v1/topics/${topic.id}`, human)) as { etag: string };
    const reader = splitRead(async () => {
      expect(
        (
          await send('PUT', `/v1/topics/${topic.id}`, agentIn(LEAD), {
            etag: read.etag,
            topic: { ...TOPIC, tabs: [{ id: 't1', title: 'Status', type: 'status', body: 'new' }] },
          })
        ).status,
      ).toBe(200);
    });
    const seen = await reader.readTopic(topic.id as never, { existing: true });
    expect(seen?.etag).toBe(`${topic.id}.v2`);
    expect(seen?.topic.tabs).toHaveLength(1);
  });

  test('a topic, an agenda and an absent id are each read in ONE transaction: the row and its document in the one call', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    const real = rig.store();
    const calls: string[] = [];
    const reader = new TopicsService({
      store: {
        ask: (id: number) => real.ask(id),
        one: (plan: never) => real.one(plan),
        rows: (plan: never) => real.rows(plan),
        together: (plans: never) => {
          calls.push('together');
          return real.together(plans);
        },
      } as never,
      asks: rig.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    expect(await reader.readAgenda(made.id as never, { existing: true })).toMatchObject({ id: made.id });
    expect(await reader.readTopic(topic.id as never, { existing: true })).toMatchObject({ id: topic.id });
    expect(await reader.readTopic('A999999' as never, { existing: true })).toBeUndefined();
    expect(calls).toEqual(['together', 'together', 'together']);
  });
});

describe('the retention runner asks again without listing again (r3 class B ii)', () => {
  test('an agenda that moved after it was listed is refused on EVERY attempt, the immediate retry included; a new listing archives it', async () => {
    const { AsksRetentionDb } = await import('../../../../daemon/adapters/store/retention-db.ts');
    const { asksArchivable } = await import('../../../../daemon/lib/retention/index.ts');
    const topic = await makeTopic();
    const quick = raiser();
    rig.service().view(LEAD).registerSource(quick.source);
    const first = await makeAgenda(topic.id);
    const second = await makeAgenda(topic.id);
    expect((await choose(first.id, first.etag, 'now')).status).toBe(200);
    expect((await choose(second.id, second.etag, 'now')).status).toBe(200);
    const archivable = asksArchivable({
      store: new AsksRetentionDb(rig.store()),
      publish: { changed: () => undefined, archived: () => undefined },
    });
    // The runner's page: both listed at the cutoff, the first one's thread then goes on and is answered again.
    const listed = (await archivable.due('archive', '2999-01-01T00:00:00.000Z' as never, 500)).map(item => item.id);
    expect(listed).toEqual(expect.arrayContaining([first.id, second.id]));
    const read = await readAgenda(first.id);
    expect(
      (
        await rewrite(first.id, read.etag, topic.id, [
          { action: CHOICE, after: 'It goes out.' },
          { action: CHOICE, after: 'Done.' },
        ])
      ).status,
    ).toBe(200);
    const again = await readAgenda(first.id);
    expect((await choose(first.id, again.etag, 'monday')).status).toBe(200);
    // The runner: the first is refused, the second is archived, so the first gets ONE more ask, with no new listing.
    expect(await archivable.archive(first.id)).toMatchObject({ done: false, why: 'in_use' });
    expect(await archivable.archive(second.id)).toEqual({ done: true });
    expect(await archivable.archive(first.id)).toMatchObject({ done: false, why: 'in_use' });
    expect((await readAgenda(first.id)).state).toBe('answered');
    expect((await readAgenda(first.id)).agenda.rounds).toHaveLength(2);
    // It needs a new eligible listing.
    await archivable.due('archive', '2999-01-01T00:00:00.000Z' as never, 500);
    expect(await archivable.archive(first.id)).toEqual({ done: true });
  });
});
