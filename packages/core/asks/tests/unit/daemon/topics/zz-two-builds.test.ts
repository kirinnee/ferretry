/** THROWAWAY: a home written by one build, read by another. FY_TWO=write|read, FY_TWO_HOME=<folder>. */
import { expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const home = process.env.FY_TWO_HOME as string;
const LEAD = 'f-two';
const NOW = () => new Date().toISOString();
const say = (...w: unknown[]) => console.log('TWO', ...w.map(x => (typeof x === 'string' ? x : JSON.stringify(x))));
const base = { about: 'You asked for it.', where: 'Nothing is done.', tabs: 'not-needed', after: 'I start.' };
const pick = (title: string) => ({ ...base, title, type: 'choice', need: 'Pick one.', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 'Yes', why: 'It is the plan.' });

test(`two builds: ${process.env.FY_TWO}`, async () => {
  const rig = await asksRig({ now: NOW, home });
  const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;
  const topics = new TopicsService({ store: rig.store(), asks: rig.service(), clock: { now: NOW }, publish: { changed: () => undefined }, activity: idle });
  const viaTopics = routeDispatcher(topicRoutes(topics, undefined, false));
  const viaAsks = routeDispatcher(
    askRoutes(rig.service(), {
      sessions: { has: async () => true }, subFerrets: NO_SUB_FERRETS, focus: { focusOf: async () => null }, near: false,
      reach: { mayTouch: async () => true, startedByWarden: async () => false },
    } as never, { now: NOW }),
  );
  const send = async (method: string, path: string, who: object, body?: unknown) =>
    await viaTopics({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const etag = async (id: string) => (jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { etag: string }).etag;
  if (process.env.FY_TWO === 'write') {
    const topic = (jsonBody(await send('POST', '/v1/topics', agentIn(LEAD), { topic: { title: 'The doors', premise: 'P', tabs: [] } })) as { id: string }).id;
    const ids: string[] = [];
    for (const [n, then] of ['answered in words', 'and a result', 'and a new question'].entries()) {
      const made = await send('POST', '/v1/agendas', agentIn(LEAD), { item: { ...pick(`Door ${n}: ${then}?`), topic } });
      expect(made.status).toBe(200);
      const id = (jsonBody(made) as { id: string }).id;
      ids.push(id);
      const gave = await send('POST', `/v1/agendas/${id}/answer`, human, { etag: await etag(id), reply: { type: 'words', text: 'Green, but only the outside.' } });
      expect(gave.status).toBe(200);
      if (n === 1) expect(await topics.finishAgenda(id as never, 'The door is green.', { requestId: 'two-done', by: LEAD })).toEqual({ finished: true });
      if (n === 2) {
        const put = await send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), { etag: await etag(id), item: { ...pick('A second coat?'), topic, about: 'You said: green.' } });
        expect([put.status, JSON.stringify(put.body)]).toEqual([200, expect.any(String)]);
      }
    }
    await Bun.write(`${home}/two.json`, JSON.stringify({ ids, topic }));
    await rig.dispose();
    say('written', ids);
    return;
  }
  const { ids, topic } = (await Bun.file(`${home}/two.json`).json()) as { ids: string[]; topic: string };
  for (const id of ids) {
    const page = await send('GET', `/v1/agendas/${id}`, human);
    const body = jsonBody(page) as { state: string; waiting: string; agenda: { rounds: { reply?: unknown }[] } };
    say('page', id, page.status, body.state, body.waiting, body.agenda.rounds.map(r => r.reply ?? null));
    expect(page.status).toBe(200);
    const doc = await viaAsks({ method: 'GET', path: `/v1/ferrets/${LEAD}/agenda/${id}`, headers: human as never, query: [] });
    say('page through the old door', id, doc.status);
  }
  const list = await viaAsks({ method: 'GET', path: `/v1/ferrets/${LEAD}/agenda`, headers: human as never, query: [] });
  const listed = JSON.stringify(jsonBody(list));
  say('list body', listed.slice(0, 900));
  say('list', list.status, ids.map(id => listed.includes(`"${id}"`)));
  const onTopic = await send('GET', `/v1/topics/${topic}`, human);
  const there = JSON.stringify(jsonBody(onTopic));
  say('topic body', there.slice(0, 900));
  say('topic', onTopic.status, ids.map(id => there.includes(`"${id}"`)));
  expect([list.status, onTopic.status]).toEqual([200, 200]);
  for (const id of ids) expect([id, listed.includes(`"${id}"`) || there.includes(`"${id}"`)]).toEqual([id, true]);
  // and the older build can go on with it: a Got it and an answer
  if (process.env.FY_TWO === 'look') return void (await rig.dispose());
  const id = ids[1] as string;
  const pressed = await send('POST', `/v1/agendas/${id}/answer`, human, { etag: await etag(id), reply: { type: 'got-it' } });
  say('pressed on the older build', pressed.status);
  expect(pressed.status).toBe(200);
  await rig.dispose();
}, 60_000);
