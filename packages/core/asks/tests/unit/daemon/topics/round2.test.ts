/**
 * Review round 2 of the topics and agendas (PR 3520): one test per named case, each of which failed before its fix.
 * CLASS A (answer vs rewrite): a round is open, answering, or answered; CLASS B (archive vs activity): one guarded archive.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  MAX_ONE_OFF_KEY,
  type TopicActivitySource,
  oneOffHash,
  oneOffKey,
  oneOffProducerKey,
} from '../../../../contract/v2/index.ts';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { openItems } from '../../../../daemon/lib/routes/open-items.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { asksArchivable } from '../../../../daemon/lib/retention/index.ts';
import { withTopics } from '../../../../daemon/lib/retention/topics-archivable.ts';
import { AsksService } from '../../../../daemon/lib/service.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const FAR = '2999-01-01T00:00:00.000Z';
const NOW = () => new Date().toISOString();

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let board: TopicActivitySource = { runningOn: async () => 0 };
let watching: readonly string[] = [];
const warnings: string[] = [];

beforeAll(async () => {
  rig = await asksRig({ now: NOW, applyDeadlineMs: 60, warn: message => void warnings.push(message) });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) =>
      key === 'board'
        ? { runningOn: (id: string, watches?: readonly string[]) => board.runningOn(id, watches) }
        : { active: async () => watching }) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (
  method: string,
  path: string,
  who: Parameters<typeof call>[0] extends infer R ? (R extends { headers?: infer H } ? H : never) : never,
  body?: unknown,
  requestId?: string,
) =>
  await call({
    method,
    path: path.split('?')[0] as string,
    query: [...new URLSearchParams(path.split('?')[1] ?? '')],
    headers: (requestId === undefined ? who : { ...(who as object), 'x-fy-request-id': requestId }) as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] as unknown[] };
const body = (topic: string, rounds: unknown[] = [{ action: { type: 'got-it' }, after: 'Closed.' }]) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds,
  links: { tasks: [], artifacts: [] },
});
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
const makeTopic = async (who: Parameters<typeof send>[2] = agentIn(LEAD)) =>
  jsonBody(await send('POST', '/v1/topics', who, { topic: TOPIC, newItem: { reason: 'fixture' } })) as {
    id: string;
    etag: string;
  };
const makeAgenda = async (topic: string, rounds?: unknown[], who: Parameters<typeof send>[2] = agentIn(LEAD)) => {
  const made = await send('POST', '/v1/agendas', who, { agenda: body(topic, rounds) });
  expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
  return jsonBody(made) as { id: string; etag: string };
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readAgenda = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as any;
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const readTopic = async (id: string) => jsonBody(await send('GET', `/v1/topics/${id}`, human)) as any;
const answer = (id: string, etag: string, reply: unknown, requestId?: string) =>
  send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply }, requestId);
const rewrite = (id: string, etag: string, topic: string, rounds: unknown[]) =>
  send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), { etag, agenda: body(topic, rounds) });
const until = async (done: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 5000 && !(await done()); tries += 1) await new Promise(resolve => setImmediate(resolve));
};
const gate = () => {
  let release!: () => void;
  const open = new Promise<void>(resolve => (release = resolve));
  return { open, release };
};
const sourceOf = (apply: Parameters<ReturnType<AsksRig['service']>['view']>[0] extends never ? never : unknown) =>
  rig
    .service()
    .view(LEAD)
    .registerSource({ apply } as never);

describe('an agenda round is open, answering, then answered (class A)', () => {
  test('GPT 1: a reply that outlived its deadline holds the round: a rewrite is refused, the late success is recorded on THAT round', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    const applied: string[] = [];
    const held = gate();
    sourceOf(async (applying: { ask: string }) => {
      applied.push(applying.ask);
      await held.open;
      return 'applied';
    });
    const timedOut = await answer(made.id, made.etag, { type: 'choice', choice: 'now' }, 'late-1');
    expect(timedOut.status).toBe(503);
    expect(await readAgenda(made.id)).toMatchObject({ state: 'open', answering: true });
    // The rewrite that used to take effect (and drop the reply the raiser is about to land) is now refused.
    const refused = await rewrite(made.id, made.etag, topic.id, [GOT_IT]);
    expect([refused.status, refused.body]).toEqual([
      409,
      expect.stringContaining('an answer is being applied; read it again shortly'),
    ]);
    held.release();
    await until(async () => (await readAgenda(made.id)).state === 'answered');
    const read = await readAgenda(made.id);
    expect(read).toMatchObject({ state: 'answered', closedAs: 'answered' });
    expect(read.answering).toBeUndefined();
    expect(read.agenda.rounds[0].reply.answer).toMatchObject({ effect: 'choose', choice: 'now' });
    expect(applied).toEqual([made.id]);
    // The request that was given up on is the one answer: its retry reads the stamp, nothing is applied twice.
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' }, 'late-1')).status).toBe(200);
    expect(applied).toEqual([made.id]);
    // And the thread goes on from the recorded round.
    const next = await rewrite(made.id, read.etag, topic.id, [{ action: CHOICE, after: 'It goes out.' }, GOT_IT]);
    expect(next.status).toBe(200);
  });

  test('GPT 1: a later reply is refused while the round is answering', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: { type: 'later' }, after: 'Back.' }]);
    const held = gate();
    sourceOf(async () => {
      await held.open;
      return 'applied';
    });
    // A `later` round is snoozed, never applied: the only answers that wait on a raiser are the others, so make the round a choice.
    const choice = await makeAgenda(topic.id, [{ action: CHOICE, after: 'Out.' }]);
    expect((await answer(choice.id, choice.etag, { type: 'choice', choice: 'now' })).status).toBe(503);
    const refused = await answer(choice.id, choice.etag, { type: 'later' });
    // the round that IS answering takes no later: nothing parks it until the answer is recorded
    expect(refused.status).toBe(409);
    held.release();
    await until(async () => (await readAgenda(choice.id)).state === 'answered');
    expect((await readAgenda(made.id)).state).toBe('open');
  });

  test('GPT 1: a late reply the raiser REFUSES, or that FAILS, leaves the round open again and the rewrite possible', async () => {
    const topic = await makeTopic();
    for (const outcome of ['refused', 'failed'] as const) {
      const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
      const held = gate();
      sourceOf(async () => {
        await held.open;
        if (outcome === 'failed') throw new Error('the raiser fell over');
        return { refused: 'not now' };
      });
      expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(503);
      expect((await readAgenda(made.id)).answering).toBe(true);
      held.release();
      await until(async () => (await readAgenda(made.id)).answering === undefined);
      expect(await readAgenda(made.id)).toMatchObject({ state: 'open' });
      expect((await rewrite(made.id, made.etag, topic.id, [{ action: CHOICE, after: 'Changed.' }])).status).toBe(200);
    }
  });

  test('GPT 1: a refusal inside the deadline, and a raiser that throws inside it, leave the round open at once', async () => {
    const topic = await makeTopic();
    for (const outcome of ['refused', 'throws'] as const) {
      const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
      sourceOf(async () => {
        if (outcome === 'throws') throw new Error('down');
        return { refused: 'not now' };
      });
      expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(
        outcome === 'throws' ? 500 : 409,
      );
      expect((await readAgenda(made.id)).answering).toBeUndefined();
      expect((await rewrite(made.id, made.etag, topic.id, [{ action: CHOICE, after: 'Changed.' }])).status).toBe(200);
    }
  });

  test('GPT 1 (r3): an agenda cannot be closed while its answer is out: the close is refused and the answer is recorded when the raiser lands it', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    const held = gate();
    sourceOf(async () => {
      await held.open;
      return 'applied';
    });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(503);
    await expect(
      rig
        .service()
        .view('asks')
        .close(made.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-late', by: 'host' }),
    ).rejects.toMatchObject({ code: 'busy' });
    held.release();
    await until(async () => (await readAgenda(made.id)).answering === undefined);
    expect(await readAgenda(made.id)).toMatchObject({ state: 'answered', closedAs: 'answered' });
  });

  test('GPT 1: a late answer that can be recorded nowhere is said in the log, never thrown', async () => {
    const own = await asksRig({ now: NOW, applyDeadlineMs: 30, warn: message => void warnings.push(message) });
    const mine = new TopicsService({
      store: own.store(),
      asks: own.service(),
      clock: { now: NOW },
      publish: { changed: () => undefined },
      activity: (() => 'unavailable') as never,
    });
    const route = routeDispatcher(topicRoutes(mine, undefined, false));
    const post = (method: string, path: string, payload: unknown, who: never = agentIn(LEAD) as never) =>
      route({ method, path, query: [], headers: who, body: JSON.stringify(payload) });
    const t = jsonBody(await post('POST', '/v1/topics', { topic: TOPIC, newItem: { reason: 'fixture' } })) as {
      id: string;
    };
    const a = jsonBody(
      await post('POST', '/v1/agendas', { agenda: body(t.id, [{ action: CHOICE, after: 'Out.' }]) }),
    ) as {
      id: string;
      etag: string;
    };
    const held = gate();
    own
      .service()
      .view(LEAD)
      .registerSource({
        apply: async () => {
          await held.open;
          return 'applied';
        },
      });
    expect(
      (
        await post(
          'POST',
          `/v1/agendas/${a.id}/answer`,
          { etag: a.etag, reply: { type: 'choice', choice: 'now' } },
          human as never,
        )
      ).status,
    ).toBe(503);
    await own.dispose();
    held.release();
    await until(async () => warnings.some(line => line.includes('could not be recorded')));
    expect(
      warnings.some(line => line.includes(`${a.id} could not be recorded`) || line.includes('could not be recorded')),
    ).toBe(true);
  });

  test('Opus 1: an agenda on an OLD item moves on to its second round; round 1 keeps its reply and the agenda is open again', async () => {
    const old = await rig
      .service()
      .view('plugin-old')
      .raise(
        { kind: 'notice', title: 'An old notice', why: 'It was raised before topics.', raisedBy: 'daemon' } as never,
        {
          requestId: 'old-notice-r2',
        },
      );
    const made = jsonBody(await send('POST', '/v1/agendas', human, { agenda: body(old as string) })) as {
      id: string;
      etag: string;
    };
    expect((await answer(made.id, made.etag, { type: 'got-it' })).status).toBe(200);
    const read = await readAgenda(made.id);
    expect(read.state).toBe('answered');
    const next = await send('PUT', `/v1/agendas/${made.id}`, human, {
      etag: read.etag,
      agenda: body(old as string, [GOT_IT, { action: { type: 'got-it' }, after: 'Again.' }]),
    });
    expect([next.status, next.status === 200 ? '' : next.body]).toEqual([200, '']);
    const again = await readAgenda(made.id);
    expect(again.state).toBe('open');
    expect(again.agenda.rounds).toHaveLength(2);
    expect(again.agenda.rounds[0].reply).toMatchObject({ answer: { effect: 'done' } });
  });

  test('GPT 3: a later reply to a round that was already answered is refused, not reported as parked', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: { type: 'later' }, after: 'Back.' }]);
    // answer it as a closed round: a later round that was answered some other way cannot be snoozed afterwards
    await rig
      .service()
      .view('asks')
      .close(made.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-3', by: 'host' });
    const late = await answer(made.id, made.etag, { type: 'later' });
    expect([late.status, late.body]).toEqual([409, expect.stringContaining('closed')]);
    const got = await makeAgenda(topic.id);
    expect((await answer(got.id, got.etag, { type: 'got-it' })).status).toBe(200);
    expect((await answer(got.id, got.etag, { type: 'later' })).status).toBe(409);
  });

  test('the owner puts an item off and brings it back by the plain verbs, on a ferret’s list and on the machine’s: the time a Later sets', async () => {
    const topic = await makeTopic();
    const asks = () => rig.service().view('asks');
    const by = (requestId: string, who = 'host') => ({ requestId, by: who });
    const roads = {
      list: async (ref: string, until: string | null, requestId: string, who?: string) =>
        await asks().snooze(ref as never, { until: until as never }, by(requestId, who)),
      machine: async (ref: string, until: string | null, requestId: string, who?: string) =>
        void (await asks().ownerAction(
          until === null
            ? { action: 'unsnooze', ask: ref as never }
            : { action: 'snooze', ask: ref as never, until: until as never },
          by(requestId, who),
        )),
    };
    rig.leads.set(LEAD, 'f-boss');
    sourceOf(async () => 'applied');
    for (const [name, put] of Object.entries(roads)) {
      const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'Out.' }]);
      await put(made.id, FAR, `${name}-off`);
      expect(await readAgenda(made.id)).toMatchObject({ state: 'open', waiting: 'snoozed' });
      expect((await asks().show(made.id as never))?.snoozedUntil).toBe(FAR);
      await put(made.id, null, `${name}-back`);
      const back = await readAgenda(made.id);
      expect(back).toMatchObject({ state: 'open', waiting: 'owner' });
      // Neither its own ferret nor the lead above may: a lead's Later answers a round that asks for one.
      for (const who of [LEAD, 'f-boss'])
        await expect(put(made.id, FAR, `${name}-${who}`, who)).rejects.toThrow('may not');
      // The question is the one it was, and it takes its answer.
      expect((await answer(made.id, back.etag, { type: 'choice', choice: 'now' })).status).toBe(200);
      // A closed item is not said to sleep.
      await expect(put(made.id, FAR, `${name}-late`)).rejects.toThrow('that ask is closed');
      await put(made.id, null, `${name}-late-back`);
      expect(await readAgenda(made.id)).toMatchObject({ state: 'answered' });
    }
    rig.leads.delete(LEAD);
  });

  test('an item written on the Agenda is in the number a command says after an act, open or put off; the topic it stands on is not', async () => {
    const asks = rig.service().view('asks');
    const counted = async () => {
      const { items, ...count } = await openItems(
        query => asks.find(query),
        LEAD,
        async () => 'plain',
      );
      expect(items.some(item => item.type === 'topic')).toBe(false);
      return count;
    };
    const before = await counted();
    const topic = await makeTopic();
    expect(await counted()).toEqual(before);
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'Out.' }]);
    expect(await counted()).toEqual({ ...before, open: before.open + 1 });
    await asks.snooze(made.id as never, { until: FAR as never }, { requestId: 'count-off', by: 'host' });
    expect(await counted()).toEqual({ ...before, putOff: before.putOff + 1 });
  });

  test('the plain verb waits while an answer is being applied, as a Later does', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'Out.' }]);
    const held = gate();
    sourceOf(async () => {
      await held.open;
      return 'applied';
    });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'now' })).status).toBe(503);
    const asks = rig.service().view('asks');
    await expect(
      asks.snooze(made.id as never, { until: FAR as never }, { requestId: 'busy-1', by: 'host' }),
    ).rejects.toThrow('an answer is being applied');
    await expect(
      asks.ownerAction(
        { action: 'snooze', ask: made.id as never, until: FAR as never },
        { requestId: 'busy-2', by: 'host' },
      ),
    ).rejects.toThrow('an answer is being applied');
    held.release();
    await until(async () => (await readAgenda(made.id)).state === 'answered');
  });

  test('GPT 3: the replay of a later is the ORIGINAL answer, until included, even after the agenda was unsnoozed; another etag is another request', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: { type: 'later' }, after: 'Back.' }]);
    const first = await answer(made.id, made.etag, { type: 'later' }, 'later-replay');
    const parked = jsonBody(first) as { answered: boolean; until: string };
    expect(parked.until).toMatch(/^20/u);
    await rig
      .service()
      .view('asks')
      .ownerAction({ action: 'unsnooze', ask: made.id as never }, { requestId: 'unsnooze-3', by: 'host' });
    const replay = await answer(made.id, made.etag, { type: 'later' }, 'later-replay');
    expect(jsonBody(replay)).toEqual(parked);
    const other = await answer(made.id, `${made.id}.v9`, { type: 'later' }, 'later-replay');
    expect(other.status).toBe(409);
  });

  test('only the owner Later fits every round: a lead keeps the old rule (its later must fit a round that asks for it)', async () => {
    const topic = await makeTopic();
    rig.leads.set(LEAD, 'f-boss');
    const boss = agentIn('f-boss');
    const asLead = (id: string, etag: string) =>
      send('POST', `/v1/agendas/${id}/answer`, boss, { etag, reply: { type: 'later' } });
    for (const round of [{ action: CHOICE, after: 'Out.' }, GOT_IT]) {
      const made = await makeAgenda(topic.id, [round]);
      const refused = await asLead(made.id, made.etag);
      expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('the reply is later')]);
      // the owner, on the same round, is taken
      expect((await answer(made.id, made.etag, { type: 'later' })).status).toBe(200);
    }
    const asked = await makeAgenda(topic.id, [{ action: { type: 'later' }, after: 'Back.' }]);
    expect((await asLead(asked.id, asked.etag)).status).toBe(200);
  });

  test('Later fits every open round (the owner said so on 2026-12-23): a choice, a got-it and a form park, and the same question comes back', async () => {
    const topic = await makeTopic();
    const FORM = {
      action: { type: 'form', fields: [{ id: 'region', type: 'text', label: 'Where?' }] },
      after: 'Back.',
    };
    for (const round of [{ action: CHOICE, after: 'Out.' }, GOT_IT, FORM]) {
      const made = await makeAgenda(topic.id, [round]);
      const parked = await answer(made.id, made.etag, { type: 'later' });
      expect(parked.status).toBe(200);
      expect((jsonBody(parked) as { until: string }).until).toMatch(/^20/u);
      await rig
        .service()
        .view('asks')
        .ownerAction({ action: 'unsnooze', ask: made.id as never }, { requestId: `unsnooze-${made.id}`, by: 'host' });
      // It is not used up: the round is the one question it was, and it is still open to be answered.
      const back = await readAgenda(made.id);
      expect(back.state).toBe('open');
      expect(JSON.stringify((back as { action?: unknown }).action)).toContain(round.action.type);
    }
  });
});

describe('archive is optimistic with one guarded check (class B)', () => {
  const prune = async (id: string) => await topics.archiveTopic(id, FAR);

  test('GPT 5: the watches still active are counted with the board, by their card, whatever lane the card is in', async () => {
    const asked: (readonly string[] | undefined)[] = [];
    board = {
      runningOn: async (_topic, watches) => {
        asked.push(watches);
        return watches?.includes('F1') ? 1 : 0;
      },
    };
    watching = ['F1'];
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('in_use');
    expect(asked[0]).toEqual(['F1']);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    watching = [];
    expect(await prune(topic.id)).toBe('archived');
  });

  test('GPT 5: an owner that cannot say keeps the topic: no Loops, a Loops that fails', async () => {
    board = { runningOn: async () => 0 };
    const topic = await makeTopic();
    const store = { ...rig.store() } as never;
    const withLoops = (loops: unknown) =>
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: ((key: string) => (key === 'board' ? board : loops)) as never,
      });
    expect(store).toBeDefined();
    expect(await withLoops('unavailable').archiveTopic(topic.id, FAR)).toBe('in_use');
    expect(
      await withLoops({
        active: async () => {
          throw new Error('loops is down');
        },
      }).archiveTopic(topic.id, FAR),
    ).toBe('in_use');
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
  });

  test('GPT 6: a task that attaches between the count and the archive brings the topic back at once', async () => {
    const topic = await makeTopic();
    let reads = 0;
    board = {
      runningOn: async () => {
        reads += 1;
        return reads === 1 ? 0 : 1;
      },
    };
    expect(await prune(topic.id)).toBe('in_use');
    expect(reads).toBe(2);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
  });

  test('GPT 6: a task that attaches AFTER the archive wakes the archived topic; an open topic, an agenda and a non-topic are left alone', async () => {
    board = { runningOn: async () => 0 };
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('archived');
    // nothing runs on it: a touch (a task that just closed) leaves it archived; a task that runs on it brings it back
    await topics.touch(topic.id as never);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'archived' });
    board = { runningOn: async () => 1 };
    await topics.touch(topic.id as never);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    board = { runningOn: async () => 0 };
    await topics.touch(topic.id as never);
    const agenda = await makeAgenda(topic.id);
    await topics.touch(agenda.id as never);
    expect(await readAgenda(agenda.id)).toMatchObject({ state: 'open' });
    await expect(topics.touch('nope' as never)).rejects.toThrow();
    // woken, then archived again, then woken again: a stamp per archive, never a replay of the first wake
    await send('POST', `/v1/agendas/${agenda.id}/answer`, human, { etag: agenda.etag, reply: { type: 'got-it' } });
    expect(await prune(topic.id)).toBe('archived');
    board = { runningOn: async () => 1 };
    await topics.touch(topic.id as never);
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
    board = { runningOn: async () => 0 };
  });

  test('GPT 6: the view a plugin holds can touch a topic awake', async () => {
    board = { runningOn: async () => 0 };
    const topic = await makeTopic();
    expect(await prune(topic.id)).toBe('archived');
    expect(await readTopic(topic.id)).toMatchObject({ state: 'archived' });
  });

  test('GPT 7: an old archive candidate does not close an agenda that was answered again after it was listed', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id);
    expect((await answer(made.id, made.etag, { type: 'got-it' })).status).toBe(200);
    const retention = new AsksRetentionDb(rig.store());
    const archivable = asksArchivable({
      store: retention,
      publish: { changed: () => undefined, archived: () => undefined },
    });
    const listed = (await archivable.due('archive', FAR as never, 500)).map(candidate => candidate.id);
    expect(listed).toContain(made.id);
    // the thread goes on and is answered again, after the listing
    const read = await readAgenda(made.id);
    expect((await rewrite(made.id, read.etag, topic.id, [GOT_IT, { action: CHOICE, after: 'Out.' }])).status).toBe(200);
    const second = await readAgenda(made.id);
    expect((await answer(made.id, second.etag, { type: 'choice', choice: 'now' })).status).toBe(200);
    const outcome = await archivable.archive(made.id);
    expect(outcome).toMatchObject({ done: false, why: 'in_use' });
    expect((await readAgenda(made.id)).state).toBe('answered');
    // listed again, it is archived
    await archivable.due('archive', FAR as never, 500);
    expect(await archivable.archive(made.id)).toEqual({ done: true });
  });

  test('GPT 7: a topic written after the job listed it is not archived on that listing', async () => {
    board = { runningOn: async () => 0 };
    const topic = await makeTopic();
    const archivable = withTopics(
      asksArchivable({
        store: new AsksRetentionDb(rig.store()),
        publish: { changed: () => undefined, archived: () => undefined },
      }),
      topics,
      { changed: () => undefined, archived: () => undefined },
    );
    const listed = await archivable.due('archive', FAR as never, 500);
    expect(listed.map(candidate => candidate.id)).toContain(topic.id);
    const read = await readTopic(topic.id);
    expect(
      (
        await send('PUT', `/v1/topics/${topic.id}`, agentIn(LEAD), {
          etag: read.etag,
          topic: { ...TOPIC, premise: 'New.' },
        })
      ).status,
    ).toBe(200);
    expect(await archivable.archive(topic.id)).toMatchObject({ done: false, why: 'in_use' });
    expect(await readTopic(topic.id)).toMatchObject({ state: 'open' });
  });
});

describe('a pick-many answer stays a list (GPT 4)', () => {
  const form = {
    type: 'form',
    fields: [
      {
        id: 'regions',
        type: 'many',
        label: 'Regions',
        options: [{ label: 'EU' }, { label: 'US' }, { label: 'EU, US' }],
      },
    ],
  };

  test('["EU","US"] and ["EU, US"] are two different answers in the answer, the receipt, the raiser input and the history', async () => {
    const topic = await makeTopic();
    const seen: unknown[] = [];
    sourceOf(async (applying: { answer: { values?: unknown } }) => {
      seen.push(applying.answer.values);
      return 'applied';
    });
    const one = await makeAgenda(topic.id, [{ action: form, after: 'Done.' }]);
    const two = await makeAgenda(topic.id, [{ action: form, after: 'Done.' }]);
    expect((await answer(one.id, one.etag, { type: 'form', values: { regions: ['EU', 'US'] } })).status).toBe(200);
    expect((await answer(two.id, two.etag, { type: 'form', values: { regions: ['EU, US'] } })).status).toBe(200);
    expect((await readAgenda(one.id)).agenda.rounds[0].reply.answer.values).toEqual({ regions: ['EU', 'US'] });
    expect((await readAgenda(two.id)).agenda.rounds[0].reply.answer.values).toEqual({ regions: ['EU, US'] });
    expect(seen).toEqual([{ regions: ['EU', 'US'] }, { regions: ['EU, US'] }]);
    const feed = await rig.service().view(LEAD).answers({});
    const values = feed.rows.map(row => (row as { answer?: { values?: unknown } }).answer?.values);
    expect(values).toContainEqual({ regions: ['EU', 'US'] });
    expect(values).toContainEqual({ regions: ['EU, US'] });
  });

  test('a ferret told of the answer reads the list as words', async () => {
    const { deliveryText } = await import('../../../../contract/v2/index.ts');
    expect(
      deliveryText('^A1', 'T', { effect: 'done', values: { regions: ['EU', 'US'], note: 'ok' } }, 'host'),
    ).toContain('regions: EU, US\nnote: ok');
  });
});

describe('a one-off request id fits every limit (GPT 8)', () => {
  const request = (key: string) => ({
    key,
    title: 'One off',
    premise: 'A request',
    after: 'Goes on',
  });

  test('a key with a slash, and a key of the largest size, are made once, retried, and closed by key', async () => {
    const long = `vault.input:${'k'.repeat(173)}`;
    expect(long.length).toBe(MAX_ONE_OFF_KEY);
    for (const key of ['source/request-123', long]) {
      const first = await topics.oneOff('vault', request(key), { by: 'vault' });
      const again = await topics.oneOff('vault', request(key), { by: 'vault' });
      expect(again).toEqual(first);
      expect(oneOffKey(key).length).toBeLessThanOrEqual(192);
      expect(oneOffKey(key)).toBe(`oneoff:${key}`);
      expect(oneOffProducerKey(oneOffKey(key))).toBe(key);
      const found = await rig
        .service()
        .view('vault')
        .find({ key: oneOffKey(key), state: ['open'], limit: 1 });
      expect(found.rows.map(row => row.id)).toEqual([first.agenda]);
      await rig
        .service()
        .view('vault')
        .close(first.agenda as never, { reason: 'withdrawn' }, { requestId: `close-${oneOffHash(key)}` });
      const closed = await rig
        .service()
        .view('vault')
        .find({ key: oneOffKey(key), state: ['open'], limit: 1 });
      expect(closed.rows).toEqual([]);
    }
    expect(oneOffHash('a')).not.toBe(oneOffHash('b'));
  });
});

describe('an answer that finds the round moved as it starts is refused (class A)', () => {
  test('the answering mark is written only at the version the answer was read at', async () => {
    const topic = await makeTopic();
    const made = await makeAgenda(topic.id, [{ action: CHOICE, after: 'It goes out.' }]);
    // A store whose guarded mark finds the ask moved (another writer got in between the read and the mark).
    const real = rig.store();
    const moved = new AsksService({
      store: {
        ask: (id: number) => real.ask(id),
        one: (plan: never) => real.one(plan),
        seen: (actor: string, requestId: string) => real.seen(actor, requestId),
        commit: async () => ({ ok: false, error: { kind: 'stale', statement: 0 } }),
      } as never,
      redaction: { read: () => undefined } as never,
      lineage: { isLeadOf: async () => false },
      clock: { now: NOW, nowMs: () => Date.now(), after: () => () => undefined },
      publish: { answered: () => undefined, changed: () => undefined },
      tellers: new Set(),
    });
    moved.view(LEAD).registerSource({ apply: async () => 'applied' });
    const error = await moved
      .answerAgenda(
        'asks',
        made.id as never,
        { effect: 'choose', choice: 'now' },
        `${made.id}.v1`,
        { requestId: 'moved-1', by: 'host' },
        () => undefined,
      )
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'ask_changed' });
  });
});
