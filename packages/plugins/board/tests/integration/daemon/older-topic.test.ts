import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import type { Task } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A wish for a topic that is older than the ferret, through the real Board half, its routes and its store. The chat and the topics are made up. */
const LEAD = ferretId('f1');
const WISH = 'Tell me when a new fruit is there.';
const TOPICS = [
  { id: 'A20', title: 'Garden shop' },
  { id: 'A3', title: 'Garden' },
  /** The project's own approvals topic, which is the Board's. */
  { id: 'A50', title: 'Approvals' },
];

const world = async () => {
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const state = { down: false };
  const through = (view: AsksApiV2): AsksApiV2 =>
    new Proxy(view, {
      get: (target, name) => {
        const topic = (id: string) => TOPICS.find(each => each.id === id);
        if (name === 'find')
          return async (query: { type?: string[]; state?: string[] }) => {
            if (query.type?.includes('topic') !== true) return await target.find(query as never);
            if (state.down) throw new Error('asks is busy');
            if (JSON.stringify(query.state) !== '["open"]') throw new Error('only open topics may be asked for');
            return {
              rows: TOPICS.map(each => ({
                ...{ raisedBy: each.id === 'A50' ? 'daemon' : 'agent', raiser: each.id === 'A50' ? 'board' : 'f7' },
                ...each,
              })),
              next: null,
            };
          };
        if (name === 'show')
          return async (id: string) =>
            topic(id) === undefined
              ? await target.show(id as never)
              : {
                  id,
                  state: 'open',
                  type: 'topic',
                  raisedBy: 'agent',
                  from: 'f7',
                  about: { kind: 'ferret', ref: 'f7' },
                };
        if (name === 'readTopic')
          return async (id: string) => ({
            id,
            state: 'open',
            lead: 'f7',
            topic: { title: topic(id)?.title },
            agendas: [],
          });
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  const w = await boot({ store: new StubAsksV2Store(), through, uses: { conversation: talk } });
  time.now = () => w.host.clock.now();
  await w.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const { id } = await makeTask(w.host, { ask: { text: WISH, source: 'owner' } });
  const says = async (message: string, by: object = { kind: 'owner' }) => {
    await w.host.clock.advance(1_000);
    await talk.send(LEAD, by as never, { message });
    await w.host.clock.advance(1_000);
  };
  return {
    ...{ state, says },
    task: async () => (await w.store.get(id as never)) as Task,
    triage: async (topic: string, record = triage({ kind: 'watch' })) =>
      await w.host.request('POST', `/v1/board/tasks/${id}/triage`, {
        body: { triage: record, topic },
        headers: as('ferret:f1'),
      }),
  };
};

describe('a wish for a topic the ferret did not raise', () => {
  test('the owner names it: a Watch stands there with its triage, and a second read of the store keeps who named it', async () => {
    const w = await world();
    await w.says('For the topic Garden shop: Tell me when a new fruit is there.');
    const answer = await w.triage('A20');
    expect([answer.status, answer.status === 200 ? '' : answer.body]).toEqual([200, '']);
    const task = await w.task();
    expect(task.work.topic).toEqual({ ferret: 'f7', id: 'A20' });
    expect(task.facts?.topicNamed).toBe(true);
    expect(task.facts?.topicAt).toBeDefined();
  });

  test('he names it in a later message: only one that names the task counts, for the other may be about another wish', async () => {
    const w = await world();
    await w.says('For the topic Garden shop: make the door wider.');
    const other = await w.triage('A20');
    expect([other.status, other.body]).toEqual([
      400,
      expect.stringContaining("the owner's message does not name the topic #T20"),
    ]);
    await w.says('&F10 goes on #T20.');
    expect((await w.triage('A20')).status).toBe(400);
    await w.says('&F1 goes on #T20.');
    expect((await w.triage('A20')).status).toBe(200);
  });

  test('nobody puts a task on the Board’s own approvals topic by its name', async () => {
    const w = await world();
    await w.says('For the topic Approvals: Tell me when a new fruit is there.');
    const answer = await w.triage('A50');
    expect([answer.status, answer.body]).toEqual([
      400,
      expect.stringContaining('#T50 is not an open topic you can use'),
    ]);
  });

  test('only a ferret names it: refused, though the same words stand in a message', async () => {
    const w = await world();
    await w.says('For the topic Garden shop: Tell me when a new fruit is there.', { kind: 'ferret', ferret: 'f7' });
    const answer = await w.triage('A20');
    expect(answer.status).toBe(400);
    expect(answer.body).toContain("the owner's message does not name the topic #T20");
    expect((await w.task()).work.triage).toBeUndefined();
  });

  test('the topics cannot be read: the ferret is told to run it again, and then it goes', async () => {
    const w = await world();
    await w.says('On #T20: Tell me when a new fruit is there.');
    w.state.down = true;
    const refused = await w.triage('A20');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('cannot be read right now (asks is busy): run the same command again in a moment');
    w.state.down = false;
    expect((await w.triage('A20')).status).toBe(200);
  });
});
