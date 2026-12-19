import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { requiredSections, triageDepth, type TriageRecord } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

const CLEAR: TriageRecord = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
} as TriageRecord;

const SPEC = [
  '# Make spec',
  ...requiredSections('make', triageDepth(CLEAR)).flatMap(name => [`## ${name}`, 'said', '']),
].join('\n');
const owner = { headers: as('owner') };

/** The board's view of Asks with a topic reader added (the stub store has none): every other member is the view's own. */
const withTopicFields = (view: AsksApiV2, topicFields: NonNullable<AsksApiV2['topicFields']>): AsksApiV2 =>
  new Proxy(view, {
    get: (target, property) => {
      if (property === 'topicFields') return topicFields;
      const member = Reflect.get(target, property) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  });

type Answer = {
  task: {
    id: string;
    work?: { stage: string; spec?: { version: number; approved?: { via: string } } };
    history: { type: string }[];
  };
  approval: { state: string; approver: string; reasons: { code: string }[] };
  retriage: { id: string }[];
};

/** A made task, triaged and moved to spec: the point a spec is written. */
const atSpec = async (world: Awaited<ReturnType<typeof boot>>, extra: Record<string, unknown> = {}) => {
  const made = await makeTask(world.host, extra);
  await world.host.request('POST', `/v1/board/tasks/${made.id}/triage`, { body: { triage: CLEAR }, ...owner });
  const moved = await world.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
    body: { stage: 'spec' },
    ...owner,
  });
  expect(moved.status).toBe(200);
  return made.id;
};

/** A task a ferret made on its own, on a topic, standing at spec. */
const agentTask = async (
  world: Awaited<ReturnType<typeof boot>>,
  topic: { ferret: string; id: string },
): Promise<string> => {
  const made = await makeTask(world.host, { title: 'Tidy badges' });
  // The board is off for a ferret here, so the task is made as the owner and stored as the ferret's own idea on its topic.
  await world.store.write(made.id as never, async current => ({
    task: { ...(current as object), askedBy: 'agent', work: { kind: 'make', stage: 'triage', topic } } as never,
    result: undefined,
  }));
  await world.host.request('POST', `/v1/board/tasks/${made.id}/triage`, { body: { triage: CLEAR }, ...owner });
  await world.host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: { stage: 'spec' }, ...owner });
  return made.id;
};

const write = async (world: Awaited<ReturnType<typeof boot>>, id: string, markdown = SPEC) =>
  await world.host.request('PUT', `/v1/board/tasks/${id}/spec`, { body: { markdown }, ...owner });

describe('board daemon half: the spec and its yes (Work E3p)', () => {
  test('an owner-origin spec raises ONE ask; the owner’s answer, applied once, moves the task from spec to work', async () => {
    const world = await boot();
    const id = await atSpec(world);

    const written = await write(world, id);
    expect(written.status).toBe(200);
    expect(written.json<Answer>().approval).toMatchObject({ state: 'waiting-owner', approver: 'owner' });
    await write(world, id, SPEC);
    const asks = world.openAsks().filter(ask => ask.raiseKey?.startsWith('board.spec:'));
    // The second write is version 2: its question replaced the first's, so one is open.
    expect(asks.map(ask => ask.raiseKey)).toEqual([`board.spec:${id}:v2`]);

    const stuck = await world.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage: 'work' },
      ...owner,
    });
    expect(stuck.status).toBe(409);

    const ask = asks[0];
    if (ask === undefined) throw new Error('no ask was raised');
    await world.ownerAnswer(ask.id, 'Approve', undefined, 'host', 'click-1');
    await world.ownerAnswer(ask.id, 'Approve', undefined, 'host', 'click-1');
    const stored = await world.store.get(id as never);
    expect(stored?.work?.stage).toBe('work');
    expect(stored?.work?.spec?.approved?.via).toBe('owner');
    expect(stored?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
  });

  test('an agent-origin spec on a topic left to run on its own runs on with no ask; a topic with no word is asked once', async () => {
    const topic = { ferret: 'f1', id: 'A7' };
    const word: { autonomy: 'own' | 'ask' | undefined } = { autonomy: 'own' };
    const world = await boot({
      through: view => withTopicFields(view, async () => ({ autonomy: word.autonomy, pinned: [], title: 'Badges' })),
    });
    const made = await agentTask(world, topic);

    const free = await write(world, made);
    expect(free.json<Answer>().approval).toMatchObject({ state: 'approved', approver: 'none' });
    expect(free.json<Answer>().task.work?.stage).toBe('work');
    expect(world.openAsks().filter(ask => ask.raiseKey?.startsWith('board.'))).toEqual([]);

    word.autonomy = undefined;
    const second = await agentTask(world, topic);
    const asked = await write(world, second);
    expect(asked.json<Answer>().approval.reasons.map(reason => reason.code)).toEqual(['topic-asks']);
    await write(world, second);
    const keys = world.openAsks().map(ask => ask.raiseKey);
    expect(keys.filter(key => key === 'board.autonomy:A7')).toHaveLength(1);
  });

  test('a change of mind returns the task to spec at the next version and asks about the new one', async () => {
    const world = await boot();
    const id = await atSpec(world);
    await write(world, id);
    const ask = world.openAsks().find(each => each.raiseKey === `board.spec:${id}:v1`);
    if (ask === undefined) throw new Error('no ask was raised');
    await world.ownerAnswer(ask.id, 'Approve');

    const changed = await world.host.request('POST', `/v1/board/tasks/${id}/supersede`, {
      body: { words: 'use sqlite after all' },
      ...owner,
    });

    expect(changed.status).toBe(200);
    const answer = changed.json<Answer>();
    expect(answer.task.work).toMatchObject({ stage: 'spec', spec: { version: 2 } });
    expect(answer.task.work?.spec?.approved).toBeUndefined();
    expect(world.openAsks().map(each => each.raiseKey)).toContain(`board.spec:${id}:v2`);
  });

  test('the owner’s yes is the owner’s alone: a ferret may not approve an owner-origin spec', async () => {
    const world = await boot();
    const id = await atSpec(world);
    await write(world, id);

    const refused = await world.host.request('POST', `/v1/board/tasks/${id}/spec/approve`, {
      body: {},
      headers: as('ferret:f1'),
    });

    expect(refused.status).toBe(403);
    const yes = await world.host.request('POST', `/v1/board/tasks/${id}/spec/approve`, { body: {}, ...owner });
    expect(yes.status).toBe(200);
    expect(yes.json<Answer>().task.work?.stage).toBe('work');
  });
});
