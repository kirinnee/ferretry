/**
 * The split gate against Asks' REAL topics and agendas (Work wiring E7b, review round 1): a real `asks.sqlite` on its worker thread, the
 * real `TopicsService` and its real routes (create, answer, whole write), read by the board's own `AsksTopics` through the view's
 * `readTopic` / `readAgenda`. No map stands in for Asks and no round shape is invented: the owner's yes is the reply Asks itself
 * records, and the rewrites that try to widen it are the ones Asks itself takes or refuses.
 */
import { AsksChangedV2, markOf } from '@ferretry/core-asks/contract/v2';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../../core/asks/daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import {
  agentIn,
  human,
  jsonBody,
  routeDispatcher,
} from '../../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { SPLIT_NOT_NOW, SPLIT_YES, type Task, type TaskId, splitAgendaTitle } from '../../../contract/index.ts';
import { workTask } from '../../support/work.ts';
import { as, boot } from './harness.ts';

let rig: AsksRig;
let asks: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig();
  asks = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => void rig.published.changed.push(payload) },
    activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never,
  });
  call = routeDispatcher(topicRoutes(asks));
});
afterAll(async () => await rig.dispose());

const LEAD = 'lead';
type Who = CallStanding;
const send = async (method: string, path: string, who: Who, body?: unknown) =>
  await call({ method, path, query: [], headers: who, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const choice = (yes: string) => ({
  type: 'choice',
  options: [
    { id: SPLIT_YES, label: 'Split' },
    { id: SPLIT_NOT_NOW, label: 'Not now' },
  ],
  recommended: yes,
  why: 'The topic is too big.',
});
const FIRST_ROUND = [{ action: choice(SPLIT_YES), after: 'The tasks move.' }];

// Each test names its topics differently: a ferret's second open topic with the same title is refused as a repeat (the near check), by design.

const topicOf = async (title: string): Promise<{ id: string }> =>
  jsonBody(
    await send('POST', '/v1/topics', agentIn(LEAD), { topic: { title, premise: title, context: '', tabs: [] } }),
  ) as { id: string };

interface Agenda {
  readonly id: string;
  readonly etag: string;
}
const agendaBody = (topic: string, title: string, tasks: string[], rounds: unknown[] = FIRST_ROUND) => ({
  title,
  topic,
  premise: title,
  context: '',
  whereWeAre: 'waiting',
  rounds,
  links: { tasks, artifacts: [] },
});
const raise = async (topic: string, title: string, tasks: string[], rounds?: unknown[]): Promise<Agenda> =>
  jsonBody(
    await send('POST', '/v1/agendas', agentIn(LEAD), { agenda: agendaBody(topic, title, tasks, rounds), urgency: 1 }),
  ) as unknown as Agenda;
const readAgenda = async (id: string): Promise<Agenda> =>
  jsonBody(await send('GET', `/v1/agendas/${id}`, agentIn(LEAD))) as unknown as Agenda;
const ownerSays = async (agenda: Agenda, picked: string) =>
  await send('POST', `/v1/agendas/${agenda.id}/answer`, human, {
    etag: agenda.etag,
    reply: { type: 'choice', choice: picked },
  });
/**
 * A lead's rewrite, as `fy topic agenda put` makes it: the daemon refuses a part written word for word as it was unless the writer says it is
 * still true, and names the parts; the writer then says so and sends it again.
 */
const rewrite = async (agenda: Agenda, body: unknown) => {
  const put = async (stillTrue?: string[]) =>
    await send('PUT', `/v1/agendas/${agenda.id}`, agentIn(LEAD), {
      etag: agenda.etag,
      agenda: body,
      ...(stillTrue === undefined ? {} : { stillTrue }),
    });
  const first = await put();
  const named = /--still-true ([\w,]+)/u.exec(first.body)?.[1];
  return first.status === 400 && named !== undefined ? await put(named.split(',')) : first;
};

const task = (id: string, topic: string): Task =>
  ({ ...workTask({ stage: 'spec', topic: { ferret: LEAD, id: topic } }), id: id as TaskId }) as never;

/** The board over its real store, its `readTopic` / `readAgenda` answered by the real Asks above. */
const world = async () => {
  const booted = await boot({
    through: view =>
      new Proxy(view, {
        get: (target, key) => {
          if (key === 'readTopic') return async (id: string) => await asks.readTopic(id as never, { existing: false });
          if (key === 'readAgenda')
            return async (id: string) => await asks.readAgenda(id as never, { existing: false });
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }),
  });
  const put = async (one: Task): Promise<void> => {
    await booted.store.write(one.id, async () => ({ task: one as never, result: null }));
  };
  const move = async (from: string, body: unknown, caller = `ferret:${LEAD}`) =>
    await booted.host.request('POST', `/v1/board/topics/${from}/move`, { body, headers: as(caller) });
  return { ...booted, put, move };
};

describe('the split gate over Asks’ real agendas', () => {
  test('the owner’s yes, as Asks records it, lets the lead move exactly the tasks and the topic it was asked about', async () => {
    const w = await world();
    const big = await topicOf('Big topic');
    const small = await topicOf('Small topic');
    await w.put(task('F1', big.id));
    await w.put(task('F2', big.id));
    const agenda = await raise(big.id, splitAgendaTitle('Big topic', 'Small topic'), ['F1']);
    const ask = { to: small.id, tasks: ['F1'], agenda: agenda.id };
    // not answered yet: refused
    expect((await w.move(big.id, ask)).status).toBe(403);
    expect((await ownerSays(agenda, SPLIT_YES)).status).toBe(200);
    // a task the owner was not shown is refused even with the yes
    const unasked = await w.move(big.id, { ...ask, tasks: ['F1', 'F2'] });
    expect([unasked.status, unasked.body]).toEqual([403, expect.stringContaining('was not among the tasks')]);
    const moved = await w.move(big.id, ask);
    expect([moved.status, moved.body]).toEqual([200, expect.any(String)]);
    expect(moved.json()).toMatchObject({ from: big.id, to: small.id, moved: ['F1'] });
    expect((await w.store.get('F1' as TaskId))!.work!.topic).toEqual({ ferret: LEAD, id: small.id });
  });

  test('a “not now” is no yes', async () => {
    const w = await world();
    const big = await topicOf('Harbour cranes');
    const small = await topicOf('Lighthouse lamps');
    await w.put(task('F1', big.id));
    const agenda = await raise(big.id, splitAgendaTitle('Harbour cranes', 'Lighthouse lamps'), ['F1']);
    expect((await ownerSays(agenda, SPLIT_NOT_NOW)).status).toBe(200);
    expect((await w.move(big.id, { to: small.id, tasks: ['F1'], agenda: agenda.id })).status).toBe(403);
  });

  test('the lead cannot widen the yes after it: the rewrite of the answered agenda is refused and the larger split stays refused', async () => {
    const w = await world();
    const big = await topicOf('Orchard fences');
    const small = await topicOf('Mill wheels');
    const other = await topicOf('Bakery ovens');
    for (const id of ['F1', 'F2', 'F3']) await w.put(task(id, big.id));
    const title = splitAgendaTitle('Orchard fences', 'Mill wheels');
    const agenda = await raise(big.id, title, ['F1']);
    expect((await ownerSays(agenda, SPLIT_YES)).status).toBe(200);
    const answered = await readAgenda(agenda.id);
    // More tasks, and another target, written over the owner's yes with the same rounds: Asks takes none of it.
    const widened = await rewrite(
      answered,
      agendaBody(big.id, splitAgendaTitle('Orchard fences', 'Bakery ovens'), ['F1', 'F2', 'F3']),
    );
    expect([widened.status, widened.body]).toEqual([409, expect.stringContaining('add a round to change it')]);
    expect((await rewrite(answered, agendaBody(big.id, title, ['F1', 'F2', 'F3']))).status, 'tasks alone').toBe(409);
    // So neither split the owner never saw goes through.
    expect((await w.move(big.id, { to: other.id, tasks: ['F2', 'F3'], agenda: agenda.id })).status).toBe(403);
    expect((await w.move(big.id, { to: small.id, tasks: ['F2'], agenda: agenda.id })).status).toBe(403);
    // The split the owner did say yes to still goes through.
    expect((await w.move(big.id, { to: small.id, tasks: ['F1'], agenda: agenda.id })).status).toBe(200);
  });

  test('a write that ADDS the next round reopens the agenda: the gate refuses until the owner answers again', async () => {
    const w = await world();
    const big = await topicOf('Canal locks');
    const small = await topicOf('Window glass');
    for (const id of ['F1', 'F2']) await w.put(task(id, big.id));
    const title = splitAgendaTitle('Canal locks', 'Window glass');
    const agenda = await raise(big.id, title, ['F1']);
    expect((await ownerSays(agenda, SPLIT_YES)).status).toBe(200);
    const answered = await readAgenda(agenda.id);
    // a second question the owner has not been asked yet (the same question with the same options is "already answered")
    const again = {
      ...choice(SPLIT_YES),
      options: [
        { id: SPLIT_YES, label: 'Split now' },
        { id: SPLIT_NOT_NOW, label: 'Wait' },
      ],
    };
    const next = [...FIRST_ROUND, { action: again, after: 'Then F2 moves too.' }];
    const added = await rewrite(answered, agendaBody(big.id, title, ['F1', 'F2'], next));
    expect([added.status, added.body]).toEqual([200, expect.any(String)]);
    // The first yes was to F1 alone; the agenda now waits on the owner again, so nothing moves on it.
    expect((await w.move(big.id, { to: small.id, tasks: ['F1'], agenda: agenda.id })).status).toBe(403);
    const reopened = await readAgenda(agenda.id);
    expect((await ownerSays(reopened, SPLIT_YES)).status).toBe(200);
    // The new yes covers what the agenda now shows.
    expect((await w.move(big.id, { to: small.id, tasks: ['F1', 'F2'], agenda: agenda.id })).status).toBe(200);
  });
});

describe('a task nobody works on, over Asks’ real items', () => {
  const GOT_IT = { type: 'got-it' };

  /** The board over the real Asks, its lead ended long ago: the tasks the Warden is given, read again after a change in Asks. */
  const ended = async () => {
    const ferrets = new FakeFerrets();
    Object.assign(ferrets, { rosterComplete: async () => true });
    ferrets.add({ id: ferretId(LEAD), state: 'working' });
    const w = await boot({
      realFerrets: { plugins: [], fakes: { ferrets } },
      through: view =>
        new Proxy(view, {
          get: (target, key) => {
            // As Asks hands it to a plugin: each open question with the task it names, and none for a thing that only tells.
            if (key === 'openTaskLinks')
              return async (after: never, limit: number) => {
                const page = await rig.service().openTaskLinks(after, limit);
                const links = page.rows.flatMap(({ id, from, task: named, waiting, told }) => {
                  const mark = markOf({ waiting, raisedByHelper: false, told });
                  return mark === null ? [] : [{ ask: `A${String(id)}`, from: from ?? undefined, task: named, mark }];
                });
                return { links, next: page.next };
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
          },
        }),
    });
    const named = async (): Promise<readonly string[]> => {
      w.host.emit(AsksChangedV2, { ask: 'A1' as never } as never);
      await w.host.settle();
      await w.host.clock.advance(6 * 60_000);
      return (await w.board().orphanedCards()).cards.map(card => card.id as string).toSorted();
    };
    return {
      ...w,
      named,
      ends: () => ferrets.setState(ferretId(LEAD), 'stopped'),
      put: async (id: string) => {
        const one = {
          ...workTask({ stage: 'work' }),
          ...{ id: id as TaskId, laneId: 'doing', owner: LEAD, assignee: LEAD },
        };
        await w.store.write(id as TaskId, async () => ({ task: one as never, result: null }));
      },
    };
  };

  test('is not named while an item of the ferret that ended waits for the owner, and is once it was answered or closed', async () => {
    const w = await ended();
    const topic = await topicOf('Rain barrels');
    for (const id of ['F71', 'F72', 'F73', 'F74', 'F75', 'F76']) await w.put(id);
    const answered = await raise(topic.id, 'Which barrel is it?', ['F71']);
    const closed = await raise(topic.id, 'How deep is the pond?', ['F72']);
    // One that only tells wakes nobody.
    await raise(topic.id, 'The hose is mended', ['F73'], [{ action: GOT_IT, after: 'Nothing.' }]);
    // One item about two tasks, which the owner put on Later: it comes back by the clock.
    const later = await raise(topic.id, 'Where do the bulbs go?', ['F75', 'F76']);
    const put = { etag: later.etag, reply: { type: 'later' } };
    expect((await send('POST', `/v1/agendas/${later.id}/answer`, human, put)).status).toBe(200);
    w.ends();
    expect(await w.named()).toEqual(['F73', 'F74']);

    expect((await ownerSays(answered, SPLIT_YES)).status).toBe(200);
    await rig
      .service()
      .view('asks')
      .close(closed.id as never, { reason: 'dismissed' }, { requestId: 'close-pond', by: 'host' });
    expect(await w.named()).toEqual(['F71', 'F72', 'F73', 'F74']);
    await w.host.stop();
  });
});
