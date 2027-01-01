import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const topicOf = async (who: object, title: string) =>
  (jsonBody(await send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs: [] } })) as { id: string }).id;

const item = (topic: string, title: string, over: Record<string, unknown>) =>
  itemFile({
    topic,
    title,
    type: 'got-it',
    about: 'Why it matters.',
    where: 'Where it stands.',
    need: 'Press Got it.',
    tabs: 'not-needed',
    after: 'It will be done.',
    ...over,
  });

const raise = async (who: object, body: Record<string, unknown>) => {
  const made = await send('POST', '/v1/agendas', who, { item: body });
  expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
  return (jsonBody(made) as { id: string }).id;
};
const readOf = async (id: string) =>
  jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as {
    state: string;
    etag: string;
    agenda: { whereWeAre: string; rounds: { action: { type: string }; reply?: unknown }[] };
  };

describe('done --result on an agenda', () => {
  test('an unanswered item becomes a Got it that says he did not answer, in place', async () => {
    const lead = agentIn('f-fin-1');
    const topic = await topicOf(lead, 'Finish work');
    const id = await raise(
      lead,
      item(topic, 'Pick a relay', {
        type: 'choice',
        options: [{ label: 'Small' }, { label: 'Large' }],
        recommended: 'Small',
        why: 'It is cheaper.',
      }),
    );
    const done = await topics.finishAgenda(id as never, 'We went with the small one.', {
      requestId: 'fin-1',
      by: 'f-fin-1',
    });
    expect(done.finished).toBe(true);
    const after = await readOf(id);
    expect(after.state).toBe('open');
    expect(after.agenda.rounds.at(-1)?.action.type).toBe('got-it');
    expect(after.agenda.whereWeAre).toContain('You did not answer this: Pick a relay');
    expect(after.agenda.whereWeAre).toContain('We went with the small one.');
  });

  test('a long result is cut at a word and says where the rest is', async () => {
    const lead = agentIn('f-fin-long');
    const topic = await topicOf(lead, 'Finish long');
    const id = await raise(lead, item(topic, 'Say it long', {}));
    const long = 'The change is in and the checks all passed. '.repeat(20).trim();
    await topics.finishAgenda(id as never, long, { requestId: 'fin-long', by: 'f-fin-long' });
    const tail = '… The rest is in the tab What came out.';
    const where = (await readOf(id)).agenda.whereWeAre;
    expect(where.length).toBeLessThanOrEqual(320);
    expect(where.endsWith(tail)).toBe(true);
    const body = where.slice(0, -tail.length);
    expect(`You did not answer this: Say it long. ${long}`.startsWith(body)).toBe(true);
    expect(`You did not answer this: Say it long. ${long}`.charAt(body.length)).toBe(' ');
  });

  test('the same words again are one write', async () => {
    const lead = agentIn('f-fin-2');
    const topic = await topicOf(lead, 'Finish twice');
    const id = await raise(lead, item(topic, 'Say it once', {}));
    const first = await topics.finishAgenda(id as never, 'All done.', { requestId: 'fin-2a', by: 'f-fin-2' });
    const again = await topics.finishAgenda(id as never, 'All done.', { requestId: 'fin-2b', by: 'f-fin-2' });
    expect([first.finished, again.finished]).toEqual([true, false]);
    expect((await readOf(id)).agenda.rounds).toHaveLength(1);
  });

  test('a to-do they answered with steps still open ends, and says which were not done', async () => {
    const lead = agentIn('f-fin-3');
    const topic = await topicOf(lead, 'Finish steps');
    const id = await raise(
      lead,
      item(topic, 'Three jobs', {
        type: 'todo',
        steps: [
          { id: 'one', text: 'Do the first job' },
          { id: 'two', text: 'Do the second job' },
          { id: 'three', text: 'Do the third job' },
        ],
      }),
    );
    for (const [step, text] of [
      ['one', 'Do the first job'],
      ['two', 'Do the second job'],
    ] as const)
      expect((await send('PUT', `/v1/agendas/${id}/ticks`, human, { round: 1, step, text, done: true })).status).toBe(
        200,
      );
    const before = await readOf(id);
    const reply = await send('POST', `/v1/agendas/${id}/answer`, human, {
      etag: before.etag,
      reply: { type: 'form', values: { steps: ['Do the first job', 'Do the second job'] } },
    });
    expect(reply.status).toBe(200);
    const done = await topics.finishAgenda(id as never, 'The rest is not needed.', {
      requestId: 'fin-3',
      by: 'f-fin-3',
    });
    expect(done.finished).toBe(true);
    const after = await readOf(id);
    expect(after.agenda.rounds).toHaveLength(2);
    expect(after.agenda.whereWeAre).toContain('The rest is not needed.');
    expect(after.agenda.whereWeAre).toContain('Not done: “Do the third job”.');
    // The same result again is nothing, and another one keeps what was not done.
    const finish = async (result: string) =>
      (await topics.finishAgenda(id as never, result, { requestId: crypto.randomUUID(), by: 'f-fin-3' })).finished;
    expect(await finish('The rest is not needed.')).toBe(false);
    expect((await readOf(id)).agenda.whereWeAre).toBe(after.agenda.whereWeAre);
    expect(await finish('The rest comes later.')).toBe(true);
    const last = (await readOf(id)).agenda.whereWeAre;
    expect(last).toEndWith('The rest comes later.\n\nNot done: “Do the third job”.');
    // The ferret hears that the line stays, and the way it is told is taken: the file without it is written.
    const third = await topics.finishAgenda(id as never, 'The third is done too.', {
      requestId: 'fin-3c',
      by: 'f-fin-3',
    });
    expect(third.hint).toBe(
      `^${id} still says under your result: Not done: “Do the third job”. If that is done by now, take the line out: fy agenda show ${id} --yaml > f; change now; fy agenda put ${id} --file f.`,
    );
    const without = await send('PUT', `/v1/agendas/${id}`, lead, {
      etag: (await readOf(id)).etag,
      item: item(topic, 'Three jobs', { where: 'Finished: The third is done too.' }),
    });
    expect([without.status, without.status === 200 ? '' : JSON.stringify(without.body)]).toEqual([200, '']);
    expect((await readOf(id)).agenda.whereWeAre).not.toContain('Not done');
    const plain = await topics.finishAgenda(id as never, 'All three are done.', { requestId: 'fin-3d', by: 'f-fin-3' });
    expect(plain).toEqual({ finished: true });
    await topics.finishAgenda(id as never, 'The rest comes later.\n\nNot done: “Do the third job”.', {
      requestId: 'fin-3e',
      by: 'f-fin-3',
    });
    // So does a long one, whose words stand on a tab.
    const long = 'The rest waits for the rain to stop. '.repeat(20).trim();
    expect([await finish(long), await finish(long)]).toEqual([true, false]);
    expect(JSON.stringify(await readOf(id))).toContain('Not done: “Do the third job”.');
  });

  test('an answered item keeps his answer and the Got it is the next round', async () => {
    const lead = agentIn('f-fin-4');
    const topic = await topicOf(lead, 'Finish answered');
    const id = await raise(lead, item(topic, 'Heads up', {}));
    const before = await readOf(id);
    expect(
      (await send('POST', `/v1/agendas/${id}/answer`, human, { etag: before.etag, reply: { type: 'got-it' } })).status,
    ).toBe(200);
    await topics.finishAgenda(id as never, 'It is all finished.', { requestId: 'fin-4', by: 'f-fin-4' });
    const after = await readOf(id);
    expect(after.agenda.rounds).toHaveLength(2);
    expect(after.agenda.rounds[0]?.reply).toBeDefined();
    expect(after.agenda.whereWeAre).toContain('Finished: It is all finished.');
  });

  test('a to-do of ONE step that he answered with Got it is finished, not refused as having an open step', async () => {
    const lead = agentIn('f-fin-5');
    const topic = await topicOf(lead, 'Finish one step');
    const id = await raise(
      lead,
      item(topic, 'Restart it', { type: 'todo', steps: [{ id: 'restart', text: 'Restart the laptop' }] }),
    );
    const before = await readOf(id);
    expect(
      (await send('POST', `/v1/agendas/${id}/answer`, human, { etag: before.etag, reply: { type: 'got-it' } })).status,
    ).toBe(200);
    const done = await topics.finishAgenda(id as never, 'It restarted fine.', { requestId: 'fin-5', by: 'f-fin-5' });
    expect(done.finished).toBe(true);
  });

  test('an answered choice finished once stays "Finished:" on a retry and after his Got it, and a bare done or stale withdraw never removes it', async () => {
    const lead = agentIn('f-fin-6');
    const topic = await topicOf(lead, 'Finish retry');
    const id = await raise(
      lead,
      item(topic, 'Pick a size', {
        type: 'choice',
        options: [{ label: 'Small' }, { label: 'Large' }],
        recommended: 'Small',
        why: 'It is cheaper.',
      }),
    );
    const before = await readOf(id);
    expect(
      (
        await send('POST', `/v1/agendas/${id}/answer`, human, {
          etag: before.etag,
          reply: { type: 'choice', choice: 'small' },
        })
      ).status,
    ).toBe(200);
    const meta = { requestId: 'fin-6', by: 'f-fin-6' };
    expect((await topics.finishAgenda(id as never, 'We shipped the small one.', meta)).finished).toBe(true);
    const mid = await readOf(id);
    expect(mid.agenda.whereWeAre.startsWith('Finished: ')).toBe(true);
    // The same words again, and a bare withdraw: nothing changes.
    expect(
      (await topics.finishAgenda(id as never, 'We shipped the small one.', { ...meta, requestId: 'fin-6b' })).finished,
    ).toBe(false);
    await rig.service().close('asks', id as never, { reason: 'withdrawn' }, { requestId: 'fin-6c', by: 'f-fin-6' });
    expect((await readOf(id)).state).toBe('open');
    // His Got it, then the same words again: still nothing, and the lead did not flip.
    const open = await readOf(id);
    expect(
      (await send('POST', `/v1/agendas/${id}/answer`, human, { etag: open.etag, reply: { type: 'got-it' } })).status,
    ).toBe(200);
    expect(
      (await topics.finishAgenda(id as never, 'We shipped the small one.', { ...meta, requestId: 'fin-6d' })).finished,
    ).toBe(false);
    expect((await readOf(id)).agenda.whereWeAre.startsWith('Finished: ')).toBe(true);
  });
});
