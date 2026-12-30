/**
 * A QUESTION BACK DOES NOT END THE ITEM, over the real store: words that ask something wait on the ferret and leave the item open with its question and
 * options; the ferret answers ON the item; one it never answers comes back by itself with an honest line; his press is always the answer.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_ANSWER_LINE, STOPPED_LINE } from '../../../../daemon/lib/topics/asked-back.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const WREN = 'f-wren';
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    nameOf: async ferret => (ferret === WREN ? 'Wren' : undefined),
  });
  call = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const made = async (path: string, who: object, body: unknown): Promise<string> => {
  const response = await send('POST', path, who, body);
  expect([response.status, response.status === 200 ? '' : String(response.body)]).toEqual([200, '']);
  return (jsonBody(response) as { id: string }).id;
};

interface Read {
  readonly state: string;
  readonly waiting: string;
  readonly etag: string;
  readonly action: { readonly type: string; readonly options?: readonly { readonly label: string }[] };
  readonly agenda: { readonly whereWeAre: string; readonly rounds: readonly { readonly reply?: unknown }[] };
  readonly asked?: {
    readonly words: string;
    readonly count: number;
    readonly earlier?: readonly { readonly words: string; readonly answer?: { readonly words: string } }[];
    readonly answer?: {
      readonly by: string;
      readonly name?: string;
      readonly words: string;
      readonly lost?: true;
      readonly stopped?: true;
    };
  };
}
const read = async (id: string): Promise<Read> =>
  jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as unknown as Read;

/** An item of the ferret with a question and two options, the kind he answers by a press. */
const itemOf = async (title: string): Promise<string> => {
  const wren = agentIn(WREN);
  const topic = await made('/v1/topics', wren, { topic: { title, premise: `${title}.`, context: '', tabs: [] } });
  const id = await made('/v1/agendas', wren, {
    item: itemFile({
      topic,
      title,
      type: 'choice',
      about: 'Why it matters.',
      context: 'We are choosing a stove for the workshop and the two on the list differ in size.',
      where: 'Two shops have both of them, and the older one went out of stock this week.',
      need: 'Which one?',
      options: [
        { label: 'Small one', detail: 'It costs less.' },
        { label: 'Large one', detail: 'It lasts longer.' },
      ],
      recommended: 'Small one',
      why: 'It is cheaper.',
      tabs: 'not-needed',
      after: 'It will be done.',
    }),
  });
  topicsOf.set(id, { topic, title });
  return id;
};
const topicsOf = new Map<string, { topic: string; title: string }>();

const answers = async (id: string) => {
  const standing = (await read(id)).asked;
  return [
    ...(standing?.earlier ?? []).map(each => [each.words, each.answer?.words]).reverse(),
    [standing?.words, standing?.answer?.words],
  ];
};

const words = async (id: string, text: string) => {
  const done = await send('POST', `/v1/agendas/${id}/answer`, human, {
    etag: (await read(id)).etag,
    reply: { type: 'words', text },
  });
  expect([done.status, done.status === 200 ? '' : String(done.body)]).toEqual([200, '']);
};
const press = async (id: string, choice: string) => {
  const done = await send('POST', `/v1/agendas/${id}/answer`, human, {
    etag: (await read(id)).etag,
    reply: { type: 'choice', choice },
  });
  expect([done.status, done.status === 200 ? '' : String(done.body)]).toEqual([200, '']);
};
const reply = async (id: string, text: string, who: object = agentIn(WREN)) =>
  await send('POST', `/v1/agendas/${id}/reply`, who, { text });
/** What waits on an answer of the ferret on THIS item (the file's items share one store). */
const pendingOn = async (id: string) => (await topics.pendingAsks(WREN)).filter(each => each.id === id);
const delivered = async (): Promise<readonly string[]> => {
  const sent: string[] = [];
  await new OutboxDrainer({
    store: rig.store(),
    nowMs: () => Date.now(),
    warn: message => void sent.push(`warned: ${message}`),
    delivery: () => ({ send: async (ferret, text) => void sent.push(`${ferret}: ${text}`) }),
  }).drain();
  return sent;
};

describe('words that ask something back', () => {
  test('keep the item open on its ferret, with its question and options, and tell the ferret how to answer on it', async () => {
    const id = await itemOf('Pick a size');
    const before = await read(id);
    await words(id, 'What did we do last year?');
    const after = await read(id);
    expect([after.state, after.waiting]).toEqual(['open', 'ferret']);
    expect(after.action).toEqual(before.action);
    expect(after.agenda.whereWeAre).toBe(before.agenda.whereWeAre);
    expect(after.agenda.rounds.every(round => round.reply === undefined)).toBe(true);
    expect(after.asked).toMatchObject({ words: 'What did we do last year?', count: 1 });
    const told = await delivered();
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(
      `${WREN}: The owner answered ^${id} (Pick a size): needs-info\nWhat did we do last year?`,
    );
    expect(told[0]).toContain(`fy agenda reply ^${id} "<your answer>"`);
    expect(told[0]).toContain('Small one');
  });

  test('without a question mark are the answer, as they always were', async () => {
    const id = await itemOf('Pick a colour');
    await words(id, 'The green one, please.');
    const after = await read(id);
    expect(after.state).toBe('answered');
    expect(after.asked).toBeUndefined();
  });

  test('his press is the answer while the ferret has not written, and what it writes later brings nothing back', async () => {
    const id = await itemOf('Pick a door');
    await words(id, 'Which door is older?');
    await press(id, 'small-one');
    expect((await read(id)).state).toBe('answered');
    const late = await reply(id, 'The left one is older.');
    expect(late.status).toBe(409);
    expect(String(late.body)).toContain('already answered');
    const after = await read(id);
    expect(after.state).toBe('answered');
    expect(after.asked).toBeUndefined();
  });
});

describe('the ferret answers on the item', () => {
  test('its words stand beside the item, the turn goes to the owner, and the question and options are as they were', async () => {
    const id = await itemOf('Pick a path');
    await words(id, 'Is the long way safer?');
    const waiting = await read(id);
    const done = await reply(id, 'Yes: it avoids the ford.');
    expect(done.status).toBe(200);
    const back = await read(id);
    expect([back.state, back.waiting]).toEqual(['open', 'owner']);
    expect(back.action).toEqual(waiting.action);
    expect(back.agenda.whereWeAre).toBe(waiting.agenda.whereWeAre);
    expect(back.asked).toMatchObject({
      words: 'Is the long way safer?',
      answer: { by: WREN, name: 'Wren', words: 'Yes: it avoids the ford.' },
    });
    expect(back.asked?.answer?.lost).toBeUndefined();
  });

  test('the same request is one answer', async () => {
    const id = await itemOf('Pick a hat');
    await words(id, 'Which hat is warm?');
    const first = await call({
      method: 'POST',
      path: `/v1/agendas/${id}/reply`,
      headers: { ...agentIn(WREN), 'x-fy-request-id': 'reply-once' } as never,
      body: JSON.stringify({ text: 'The wool one.' }),
    });
    const again = await call({
      method: 'POST',
      path: `/v1/agendas/${id}/reply`,
      headers: { ...agentIn(WREN), 'x-fy-request-id': 'reply-once' } as never,
      body: JSON.stringify({ text: 'The wool one.' }),
    });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(jsonBody(again)).toEqual(jsonBody(first));
  });

  test('is refused where nothing was asked, from the owner, and from a ferret that is not the item’s', async () => {
    const id = await itemOf('Pick a lamp');
    expect((await reply(id, 'Unasked.')).status).toBe(400);
    await words(id, 'Is the lamp bright?');
    expect((await reply(id, 'Yes.', human)).status).toBe(403);
    expect((await reply(id, 'Yes.', agentIn('f-other'))).status).toBe(403);
    expect((await read(id)).waiting).toBe('ferret');
  });

  test('a second answer to the same question is refused, and a new question is answered again', async () => {
    const id = await itemOf('Pick a rope');
    await words(id, 'Is it long enough?');
    expect((await reply(id, 'Ten metres.')).status).toBe(200);
    expect((await reply(id, 'Ten metres, I said.')).status).toBe(400);
    await words(id, 'And is it strong?');
    expect((await read(id)).waiting).toBe('ferret');
    expect((await reply(id, 'Rated for a ton.')).status).toBe(200);
    expect((await read(id)).asked?.answer?.words).toBe('Rated for a ton.');
  });
});

describe('asked three times', () => {
  test('it stands three times in order, the newest first, and the ferret is told each in the order they were written', async () => {
    const id = await itemOf('Pick a boat');
    await words(id, 'First: how big is it?');
    await words(id, 'Second: how old is it?');
    await words(id, 'Third: who owns it?');
    const standing = await read(id);
    expect(standing.waiting).toBe('ferret');
    expect(standing.asked).toMatchObject({ words: 'Third: who owns it?', count: 3 });
    expect(standing.asked?.earlier?.map(each => each.words)).toEqual([
      'Second: how old is it?',
      'First: how big is it?',
    ]);
    const told = await delivered();
    expect(told.slice(-3).map(text => text.split('\n')[1])).toEqual([
      'First: how big is it?',
      'Second: how old is it?',
      'Third: who owns it?',
    ]);
    expect((await reply(id, 'Small, old, mine.')).status).toBe(200);
    expect((await read(id)).waiting).toBe('owner');
  });
});

describe('a ferret that never answers', () => {
  test('gives the item back by itself, with the same options and the honest line, once', async () => {
    const id = await itemOf('Pick a tent');
    await words(id, 'Does it leak?');
    const waiting = await read(id);
    const seen = (await pendingOn(id))[0]?.askedAt as string;
    expect(await pendingOn(id)).toEqual([{ id, title: 'Pick a tent', ferret: WREN, askedAt: seen }]);
    expect(await topics.giveBackAsked(id as never, seen)).toBe(true);
    const back = await read(id);
    expect([back.state, back.waiting]).toEqual(['open', 'owner']);
    expect(back.action).toEqual(waiting.action);
    expect(back.asked?.answer).toMatchObject({ by: WREN, lost: true, words: NO_ANSWER_LINE('Wren') });
    expect(await topics.giveBackAsked(id as never, seen)).toBe(false);
    expect(await pendingOn(id)).toEqual([]);
  });

  test('of a ferret that is stopped says so, with the options as they were, and it may still answer when started', async () => {
    const id = await itemOf('Pick a stove');
    await words(id, 'Does it burn wood?');
    const waiting = await read(id);
    const seen = (await pendingOn(id))[0]?.askedAt as string;
    expect(await topics.giveBackAsked(id as never, seen, 'stopped')).toBe(true);
    const back = await read(id);
    expect([back.state, back.waiting]).toEqual(['open', 'owner']);
    expect(back.action).toEqual(waiting.action);
    expect(back.asked?.answer).toMatchObject({ lost: true, stopped: true, words: STOPPED_LINE('Wren') });
    expect((await reply(id, 'Wood and coal.')).status).toBe(200);
    expect((await read(id)).asked?.answer).toMatchObject({ words: 'Wood and coal.' });
  });

  test('leaves alone an item the ferret answered, one he chose on, and one nobody asked about', async () => {
    const answered = await itemOf('Pick a pan');
    await words(answered, 'Is it heavy?');
    const seenAnswered = (await pendingOn(answered))[0]?.askedAt as string;
    await reply(answered, 'Light.');
    expect(await topics.giveBackAsked(answered as never, seenAnswered)).toBe(false);
    const chosen = await itemOf('Pick a pot');
    await words(chosen, 'Is it new?');
    const seenChosen = (await pendingOn(chosen))[0]?.askedAt as string;
    await press(chosen, 'small-one');
    expect(await topics.giveBackAsked(chosen as never, seenChosen)).toBe(false);
    const quiet = await itemOf('Pick a mug');
    expect(await topics.giveBackAsked(quiet as never, new Date().toISOString())).toBe(false);
    expect((await read(quiet)).waiting).toBe('owner');
  });

  test('may still answer late: its words come to him then, as a fresh answer', async () => {
    const id = await itemOf('Pick a kettle');
    await words(id, 'Is it electric?');
    const seen = (await pendingOn(id))[0]?.askedAt as string;
    await topics.giveBackAsked(id as never, seen);
    expect((await reply(id, 'Yes, 2 kW.')).status).toBe(200);
    const after = await read(id);
    expect([after.state, after.waiting]).toEqual(['open', 'owner']);
    expect(after.asked?.answer).toMatchObject({ words: 'Yes, 2 kW.' });
    expect(after.asked?.answer?.lost).toBeUndefined();
  });
});

describe('two questions before the ferret writes', () => {
  test('Q1 Q2 A1 A2: both answers are taken and each stands under its own question, in order', async () => {
    const id = await itemOf('Pick a scarf');
    await words(id, 'Is it warm?');
    await words(id, 'Is it waterproof?');
    expect((await reply(id, 'Very warm.')).status).toBe(200);
    // The turn is his at each answer; the second question still stands without an answer.
    expect((await read(id)).waiting).toBe('owner');
    expect(await answers(id)).toEqual([
      ['Is it warm?', 'Very warm.'],
      ['Is it waterproof?', undefined],
    ]);
    expect((await pendingOn(id)).map(each => each.id)).toEqual([id]);
    expect((await reply(id, 'Not at all.')).status).toBe(200);
    expect(await answers(id)).toEqual([
      ['Is it warm?', 'Very warm.'],
      ['Is it waterproof?', 'Not at all.'],
    ]);
    expect(await pendingOn(id)).toEqual([]);
  });

  test('Q1 A1 and then another answer is refused as it always was; the same with a give-back before the answer', async () => {
    const id = await itemOf('Pick a coat');
    await words(id, 'Is it long?');
    expect((await reply(id, 'To the knee.')).status).toBe(200);
    expect((await reply(id, 'To the knee, I said.')).status).toBe(400);
    const gone = await itemOf('Pick a cap');
    await words(gone, 'Is it red?');
    const seen = (await pendingOn(gone))[0]?.askedAt as string;
    expect(await topics.giveBackAsked(gone as never, seen)).toBe(true);
    expect((await reply(gone, 'It is blue.')).status).toBe(200);
    expect((await reply(gone, 'It is blue, I said.')).status).toBe(400);
  });

  test('Q1 Q2 A1 and then his press ends it: the second answer is refused', async () => {
    const id = await itemOf('Pick a bag');
    await words(id, 'Is it big?');
    await words(id, 'Is it light?');
    expect((await reply(id, 'Big.')).status).toBe(200);
    await press(id, 'small-one');
    expect((await read(id)).state).toBe('answered');
    expect((await reply(id, 'Light.')).status).toBe(409);
  });

  test('Q1, the give-back, Q2, then one answer: it stands under Q2 and nothing is pending; without Q2 it stands under Q1', async () => {
    const id = await itemOf('Pick a lantern');
    await words(id, 'Is it bright?');
    const seen = (await pendingOn(id))[0]?.askedAt as string;
    expect(await topics.giveBackAsked(id as never, seen)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 5));
    await words(id, 'Is it cheap?');
    expect((await reply(id, 'Cheap and bright.')).status).toBe(200);
    expect(await answers(id)).toEqual([
      ['Is it bright?', undefined],
      ['Is it cheap?', 'Cheap and bright.'],
    ]);
    expect(await pendingOn(id)).toEqual([]);
    const alone = await itemOf('Pick a bulb');
    await words(alone, 'Is it warm white?');
    const seenAlone = (await pendingOn(alone))[0]?.askedAt as string;
    expect(await topics.giveBackAsked(alone as never, seenAlone)).toBe(true);
    expect((await reply(alone, 'Yes, warm.')).status).toBe(200);
    expect(await answers(alone)).toEqual([['Is it warm white?', 'Yes, warm.']]);
  });

  test('one answer to two questions: the reply says which one is still open', async () => {
    const id = await itemOf('Pick a stool');
    await words(id, 'Is it tall?');
    await words(id, 'Is it wooden?');
    const done = await reply(id, 'Tall and wooden.');
    expect(jsonBody(done)).toMatchObject({ open: 'Is it wooden?' });
  });

  test('a give-back that saw an older question than the newest is not made: the new question is looked at next', async () => {
    const id = await itemOf('Pick a pen');
    await words(id, 'Is it blue?');
    const first = (await pendingOn(id))[0]?.askedAt as string;
    await new Promise(resolve => setTimeout(resolve, 5));
    await words(id, 'Is it refillable?');
    expect(await topics.giveBackAsked(id as never, first)).toBe(false);
    expect((await read(id)).waiting).toBe('ferret');
  });
});

describe('only the owner’s words are a question back', () => {
  test('a request that ran out of time writes an act of its own: the page says nothing was asked, nothing is pending, and a reply is refused', async () => {
    const id = await itemOf('Pick a rake');
    const number = Number(id.slice(1));
    const at = NOW();
    const done = await rig.store().commit({
      request: { caller: 'asks', requestId: `expired-${id}`, digest: 'x', result: '{}' },
      statements: [
        {
          sql: `INSERT INTO ask_acts (answer_id, seq, ask_id, raiser, raise_key, by, effect, answer_json, at)
                VALUES (?, (SELECT value + 1 FROM counters WHERE name = 'owner-seq'), ?, 'requests', 'k', 'asks', 'needs-info', ?, ?)`,
          params: [
            `expired-${id}`,
            number,
            JSON.stringify({ effect: 'needs-info', text: 'expired: park was used' }),
            at,
          ],
          expectChanges: 1,
        },
        { sql: "UPDATE counters SET value = value + 1 WHERE name = 'owner-seq'", params: [], expectChanges: 1 },
      ],
    });
    expect(done.ok).toBe(true);
    expect((await read(id)).asked).toBeUndefined();
    expect(await pendingOn(id)).toEqual([]);
    expect((await reply(id, 'Here you are.')).status).toBe(400);
    const [stored] = await rig
      .store()
      .rows<never>({ sql: 'SELECT * FROM asks WHERE id = ? LIMIT 1', params: [number] });
    expect(await topics.askedBackStands(stored as never)).toBe(false);
  });
});

describe('a list row of a question back', () => {
  test('on an item that stands on a Got it, it waits on its ferret and is no new answer; the ferret’s answer gives it back', async () => {
    const wren = agentIn(WREN);
    const topic = await made('/v1/topics', wren, {
      topic: { title: 'Why so slow', premise: 'Slow.', context: '', tabs: [] },
    });
    const id = await made('/v1/agendas', wren, {
      item: itemFile({
        topic,
        title: 'The page is slow',
        type: 'got-it',
        about: 'The page takes six seconds.',
        context: 'The shop page takes six seconds to open on a phone and the cause is not found yet.',
        where: 'The slow part is found: the pictures load before the text and nothing is changed yet.',
        need: 'Read it and press Got it.',
        tabs: 'not-needed',
        after: 'It will be fixed.',
      }),
    });
    await words(id, 'Why so slow?');
    const rowOf = async () =>
      (await rig.service().find('owner', { in: `ferret:${WREN}`, type: ['agenda'], limit: 200 })).rows.find(
        each => String(each.id) === id,
      );
    const row = await rowOf();
    expect(row?.waiting).toBe('ferret');
    expect(row?.gotIt).toBeUndefined();
    expect((await reply(id, 'The pictures load first.')).status).toBe(200);
    expect((await rowOf())?.waiting).toBe('owner');
  });
});

describe('whether a question back stands', () => {
  const rowOf = async (id: string) => {
    const row = await rig
      .store()
      .rows<never>({ sql: 'SELECT * FROM asks WHERE id = ? LIMIT 1', params: [Number(id.slice(1))] });
    return row[0] as never;
  };
  test('it stands from his question until the ferret answers it: a give-back does not free it, the answer of the ferret does', async () => {
    const id = await itemOf('Pick a flask');
    expect(await topics.askedBackStands(await rowOf(id))).toBe(false);
    await words(id, 'Does it keep tea hot?');
    expect(await topics.askedBackStands(await rowOf(id))).toBe(true);
    const seen = (await pendingOn(id))[0]?.askedAt as string;
    expect(await topics.giveBackAsked(id as never, seen)).toBe(true);
    expect(await topics.askedBackStands(await rowOf(id))).toBe(true);
    await words(id, 'And does it leak?');
    expect(await topics.askedBackStands(await rowOf(id))).toBe(true);
    expect((await reply(id, 'Hot for a day, and it does not leak.')).status).toBe(200);
    expect(await topics.askedBackStands(await rowOf(id))).toBe(false);
  });
});

describe('the ferret answers by writing the item, not by replying', () => {
  /** The same item written again by its own ferret with a third option: the way "Is there one in between?" is answered. */
  const putAgain = async (id: string, by: object = agentIn(WREN)) => {
    const there = topicsOf.get(id) as { topic: string; title: string };
    return await send('PUT', `/v1/agendas/${id}`, by, {
      etag: (await read(id)).etag,
      item: itemFile({
        topic: there.topic,
        title: there.title,
        type: 'choice',
        about: 'Why it matters.',
        context: 'We are choosing a stove for the workshop and the two on the list differ in size.',
        where: 'Two shops have both of them, and the older one went out of stock this week.',
        need: 'Which one?',
        options: [
          { label: 'Small one', detail: 'It costs less.' },
          { label: 'Middle one', detail: 'It is in between.' },
          { label: 'Large one', detail: 'It lasts longer.' },
        ],
        recommended: 'Middle one',
        why: 'It is in between.',
        tabs: 'not-needed',
        after: 'It will be done.',
      }),
    });
  };
  const finish = async (id: string, result: string) =>
    await topics.finishAgenda(id as never, result, { requestId: crypto.randomUUID(), by: WREN });

  test('a put after a question answers it: nothing is pending, nothing is given back, and the page says the ferret wrote the item anew', async () => {
    const id = await itemOf('Pick a drum');
    await words(id, 'Is there one in between?');
    expect((await pendingOn(id)).length).toBe(1);
    expect((await putAgain(id)).status).toBe(200);
    expect(await pendingOn(id)).toEqual([]);
    const seen = (await read(id)).asked;
    expect(seen?.answer).toMatchObject({ by: WREN, wrote: true, words: 'Wren wrote the item anew' });
    expect(
      await topics.askedBackStands(
        (
          await rig
            .store()
            .rows<never>({ sql: 'SELECT * FROM asks WHERE id = ? LIMIT 1', params: [Number(id.slice(1))] })
        )[0] as never,
      ),
    ).toBe(false);
  });

  test('a done after a question answers it, and the item comes to the owner as a new answer', async () => {
    const id = await itemOf('Pick a bell');
    await words(id, 'Can you just take the small one?');
    const done = await finish(id, 'I took the small one.');
    expect(done.finished).toBe(true);
    expect(await pendingOn(id)).toEqual([]);
    const after = await read(id);
    expect(after.waiting).toBe('owner');
    const mine = (await rig.service().find('owner', { in: `ferret:${WREN}`, type: ['agenda'], limit: 200 })).rows.find(
      each => String(each.id) === id,
    );
    expect(mine?.waiting).toBe('owner');
  });

  test('Q1, a put, Q2: only the second question is pending', async () => {
    const id = await itemOf('Pick a gong');
    await words(id, 'Is it loud?');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await putAgain(id)).status).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 5));
    await words(id, 'Is it heavy?');
    expect((await pendingOn(id)).length).toBe(1);
    expect(await answers(id)).toEqual([
      ['Is it loud?', 'Wren wrote the item anew'],
      ['Is it heavy?', undefined],
    ]);
  });

  test('a write of the program (a join) between is no answer', async () => {
    const id = await itemOf('Pick a horn');
    const other = await itemOf('Pick a flute');
    await words(id, 'Is it brass?');
    await new Promise(resolve => setTimeout(resolve, 5));
    await topics.joinItems(WREN, id as never, { from: [other as never], why: 'the same subject' });
    expect((await pendingOn(id)).length).toBe(1);
    expect((await read(id)).asked?.answer).toBeUndefined();
  });

  test('a write of another ferret is no answer either', async () => {
    const id = await itemOf('Pick a lyre');
    await words(id, 'Is it old?');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await putAgain(id, agentIn('f-other'))).status).toBeGreaterThanOrEqual(400);
    expect((await pendingOn(id)).length).toBe(1);
  });
});

describe('the page of the topic', () => {
  test('lists an item with a question back as waiting for the owner, not as a new answer; an item that sleeps with words stays one', async () => {
    const id = await itemOf('Pick a kite');
    const topic = (topicsOf.get(id) as { topic: string }).topic;
    const listed = async () =>
      (
        (jsonBody(await send('GET', `/v1/topics/${topic}`, human)) as { agendas: { id: string; waiting: string }[] })
          .agendas ?? []
      ).find(each => each.id === id)?.waiting;
    expect(await listed()).toBe('owner');
    await words(id, 'Is it red?');
    expect((await read(id)).waiting).toBe('ferret');
    expect(await listed()).toBe('owner');
    expect((await reply(id, 'It is red.')).status).toBe(200);
    expect(await listed()).toBe('owner');
  });
});
