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
    readonly earlier?: readonly { readonly words: string }[];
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
  return await made('/v1/agendas', wren, {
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
