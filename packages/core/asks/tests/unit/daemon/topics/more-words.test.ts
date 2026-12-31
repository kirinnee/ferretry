/**
 * ONE MORE LINE of the owner on an item they answered a moment ago, over the real store: it goes to the item's ferret by the answer's own road, so the two
 * arrive in the order they were written, and it moves nothing on the item.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { AskFerretStoppedError } from '../../../../contract/v2/index.ts';
import { TOLD_TAIL } from '../../../../contract/v2/reply-part.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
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
  });
  call = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown, requestId?: string) =>
  await call({
    method,
    path,
    headers: { ...who, ...(requestId === undefined ? {} : { 'x-fy-request-id': requestId }) } as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const made = async (path: string, who: object, body: unknown): Promise<string> => {
  const response = await send('POST', path, who, body);
  expect([response.status, response.status === 200 ? '' : String(response.body)]).toEqual([200, '']);
  return (jsonBody(response) as { id: string }).id;
};
const itemOf = async (title: string): Promise<string> => {
  const wren = agentIn(WREN);
  const topic = await made('/v1/topics', wren, {
    topic: { title, premise: `${title}.`, context: '', tabs: [] },
  });
  return await made('/v1/agendas', wren, {
    item: itemFile({
      topic,
      title,
      type: 'got-it',
      about: 'Why it matters.',
      where: 'Where it stands.',
      need: 'Press Got it.',
      tabs: 'not-needed',
      after: 'It will be done.',
    }),
  });
};
/** What the machine types into its ferrets, in the order it does. */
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

test('two lines written one after the other reach the ferret of that item in that order, and the item stays as the first left it', async () => {
  const id = await itemOf('Paint the fence');
  const path = `/v1/agendas/${id}/answer`;
  const { etag } = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
  expect((await send('POST', path, human, { etag, reply: { type: 'words', text: 'Green, please.' } })).status).toBe(
    200,
  );
  const answered = await rig.service().row(id);
  for (const more of ['And the gate too.', 'Not the hinges.'])
    expect(jsonBody(await send('POST', path, human, { more }))).toEqual({ added: true, told: WREN });

  expect(await delivered()).toEqual([
    `${WREN}: The owner answered ^${id} (Paint the fence) (${TOLD_TAIL}): in their own words\nGreen, please.\n\nWhat you asked: Press Got it.`,
    `${WREN}: ^${id} And the gate too.`,
    `${WREN}: ^${id} Not the hinges.`,
  ]);
  const after = await rig.service().row(id);
  expect([after?.state, after?.version]).toEqual([answered?.state, answered?.version]);
  expect(after?.state).toBe('answered');
});

test('a line on an item that still waits for its answer goes nowhere, and says that Send answers it', async () => {
  const id = await itemOf('Stack the wood');
  const refused = await send('POST', `/v1/agendas/${id}/answer`, human, { more: 'And cover it.' });
  expect([refused.status, String(refused.body)]).toEqual([409, expect.stringContaining('waits for an answer again')]);
  expect(await delivered()).toEqual([]);
});

test('one line sent twice under its one id, as after a reload in the middle, is one line at the ferret', async () => {
  const id = await itemOf('Sweep the yard');
  const path = `/v1/agendas/${id}/answer`;
  const { etag } = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
  await send('POST', path, human, { etag, reply: { type: 'words', text: 'Today.' } });
  for (const _ of [1, 2])
    expect(jsonBody(await send('POST', path, human, { more: 'Before noon.' }, 'one-line-1'))).toEqual({
      added: true,
      told: WREN,
    });
  expect((await delivered()).filter(line => line.includes('Before noon.'))).toEqual([`${WREN}: ^${id} Before noon.`]);
});

test('the item says once that the answer and the line after it wait, and once that they did not arrive', async () => {
  const id = await itemOf('Mend the shed');
  const path = `/v1/agendas/${id}/answer`;
  const { etag } = jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string };
  await send('POST', path, human, { etag, reply: { type: 'words', text: 'The roof first.' } });
  await send('POST', path, human, { more: 'Then the door.' });
  const drain = new OutboxDrainer({
    store: rig.store(),
    nowMs: () => Date.now(),
    warn: () => undefined,
    waits: async ({ effectId }) => await rig.service().answerWaits(effectId, 'Wren'),
    delivery: () => ({ send: async () => Promise.reject(new AskFerretStoppedError('stopped')) }),
  });
  await drain.drain();
  const lines = async (): Promise<readonly string[]> =>
    (
      await rig.store().rows<{ text: string }>({
        sql: "SELECT text FROM ask_messages WHERE ask_id = ? AND who = 'asks' ORDER BY seq LIMIT 50",
        params: [Number(id.slice(1))],
      })
    ).map(row => row.text);
  expect(await lines()).toEqual(['Wren is stopped, so your answer waits. Start it and your answer arrives.']);
  await rig.service().answerNeverArrived(`more:${id}/x`, 'Wren');
  await rig.service().answerNeverArrived(`more:${id}/y`, 'Wren');
  expect((await lines()).slice(1)).toEqual(['Wren is gone, so your answer did not arrive.']);
});

test('a ferret writes no line in the name of the owner, an empty line is none, and an item no ferret raised takes none', async () => {
  const id = await itemOf('Oil the gate');
  const path = `/v1/agendas/${id}/answer`;
  expect((await send('POST', path, agentIn(WREN), { more: 'Yes, all of it.' })).status).toBe(403);
  expect((await send('POST', path, human, { more: '  ' })).status).toBe(400);
  const own = await rig
    .service()
    .view('board')
    .raise(
      {
        kind: 'notice',
        about: { kind: 'ferret', ref: WREN },
        raisedBy: 'daemon',
        title: 'The board says so',
        why: 'For you to know.',
      },
      { requestId: 'more-1' },
    );
  expect((await send('POST', `/v1/agendas/${own}/answer`, human, { more: 'Thanks' })).status).toBe(400);
  expect(await delivered()).toEqual([]);
});
