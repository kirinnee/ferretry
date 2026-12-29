import { describe, expect, test } from 'bun:test';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { requiredSections, triageDepth, type TriageRecord } from '../../../contract/index.ts';
import { as, boot, makeTask, triagedBefore } from './harness.ts';

const CLEAR = {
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
};

type Answer = {
  task: { id: string; laneId: string; lane?: string; work?: { stage: string }; history: { type: string }[] };
  route?: string;
  made: { id: string }[];
};

const owner = { headers: as('owner') };

/** The yes a task needs to leave spec: a spec with every section its depth asks for, then the owner's approval (which moves it on). */
const yes = async (host: Awaited<ReturnType<typeof boot>>['host'], id: string): Promise<void> => {
  const sections = requiredSections('make', triageDepth(CLEAR as unknown as TriageRecord));
  const markdown = [
    '# Spec',
    ...sections.flatMap(name => [`## ${name}`, 'said', '']),
    '## Fits with the open work',
    '- nothing fits: these tests are about something else',
    '',
  ].join('\n');
  expect((await host.request('PUT', `/v1/board/tasks/${id}/spec`, { body: { markdown }, ...owner })).status).toBe(200);
  expect((await host.request('POST', `/v1/board/tasks/${id}/spec/approve`, { body: {}, ...owner })).status).toBe(200);
};

describe('board daemon half: triage and stage moves (Work E2)', () => {
  test('the owner triages a task, moves it through its stages and reads them back from the stored file', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);

    const triaged = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      ...owner,
    });
    expect(triaged.status).toBe(200);
    const answer = triaged.json<Answer>();
    expect(answer.route).toBe('spec');
    expect(answer.made).toEqual([]);
    // It needs a plan: its triage puts it at its spec, and a move there by hand is still taken and writes nothing.
    expect(answer.task.work?.stage).toBe('spec');
    expect(answer.task.lane).toBe('spec');

    for (const stage of ['spec', 'work', 'built', 'done']) {
      if (stage === 'work') {
        await yes(host, made.id);
        continue;
      }
      const moved = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: { stage }, ...owner });
      expect(moved.status).toBe(200);
      expect(moved.json<Answer>().task.work?.stage).toBe(stage);
    }

    // The stage and the lane are in the row, the events parse back from the stored history.
    const stored = await store.get(made.id as never);
    expect(stored?.work?.stage).toBe('done');
    expect(stored?.laneId).toBe('done');
    expect(stored?.history.map(event => event.type)).toEqual([
      'created',
      'triaged',
      'staged', // spec
      'spec-written',
      'note', // the owner's yes has no topic to be asked on: the note says so, and the yes below is his
      'spec-approved',
      'staged', // work, by the yes
      'staged', // built
      'staged', // done
    ]);

    const read = await host.request('GET', `/v1/board/tasks/${made.id}`, owner);
    expect(read.json<Answer>().task.lane).toBe('done');
  });

  test('an emergency makes the mitigation child and the parent waits on it; both are read back from sqlite', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);

    const triaged = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: { ...CLEAR, emergency: true } },
      ...owner,
    });
    expect(triaged.status).toBe(200);
    const answer = triaged.json<Answer>();
    expect(answer.route).toBe('mitigate-first');
    const child = answer.made[0]?.id ?? '';
    expect(child).toMatch(/^F[1-9][0-9]*$/);

    const stored = await store.get(child as never);
    expect(stored?.work).toEqual({
      kind: 'act',
      stage: 'triage',
      emergency: true,
      priority: 'urgent',
      origin: { kind: 'mitigation', of: made.id },
    });
    expect(stored?.parent).toEqual({ id: made.id });
    const parent = await store.get(made.id as never);
    expect(parent?.dependsOn.map(each => each.task.id)).toEqual([child]);

    // The parent does not leave triage while the mitigation is open: mitigate first, then investigate.
    const blocked = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: 'spec' },
      ...owner,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json<{ code: string }>().code).toBe('blocked-by');
    expect(blocked.json<{ error: string }>().error).toContain('mitigation');

    // The mitigation's own triage keeps its emergency and makes no mitigation of its own.
    const again = await host.request('POST', `/v1/board/tasks/${child}/triage`, {
      body: { triage: { ...CLEAR, kind: 'act' } },
      ...owner,
    });
    expect(again.status).toBe(200);
    expect(again.json<Answer>().made).toEqual([]);
    expect((await store.get(child as never))?.work?.emergency).toBe(true);
  });

  test('reparenting the mitigation to nowhere does not release the emergency: the parent is still refused (probe a)', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const triaged = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: { ...CLEAR, emergency: true } },
      ...owner,
    });
    const child = triaged.json<Answer>().made[0]?.id ?? '';
    expect((await store.get(made.id as never))?.work?.made).toEqual([child]);

    const moved = await host.request('POST', `/v1/board/tasks/${child}`, {
      body: { action: 'reparent', parent: null },
      ...owner,
    });
    expect(moved.status).toBe(200);
    expect((await store.get(child as never))?.parent).toBeNull();

    const blocked = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: 'spec' },
      ...owner,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json<{ code: string }>().code).toBe('blocked-by');
    expect(blocked.json<{ error: string }>().error).toContain('mitigation');
  });

  test('reparenting the scoping find-out does not let a vague task clear its discovery or reach spec (probe b)', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const vague = {
      ...CLEAR,
      clarity: {
        answers: { ...CLEAR.clarity.answers, doneCheckable: false, noBlockingUnknowns: false },
        goalUnclear: true,
      },
      assumptions: [{ text: 'the goal is not stated', blocking: true }],
      discovery: ['scoping'],
    };
    const child = (await makeTask(host, { title: 'Scope it', parent: { id: made.id } })).id;
    await triagedBefore(store, made.id, vague as TriageRecord, { stage: 'triage', scoping: child });
    const stage = (body: unknown) =>
      host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: body as never, ...owner });

    const moved = await host.request('POST', `/v1/board/tasks/${child}`, {
      body: { action: 'reparent', parent: null },
      ...owner,
    });
    expect(moved.status).toBe(200);
    expect((await stage({ stage: 'discovery' })).status).toBe(200);

    const cleared = await stage({
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the goal is not stated'] },
    });
    expect(cleared.status).toBe(409);
    expect(cleared.json<{ error: string }>().error).toContain('its scoping');
    expect((await stage({ stage: 'spec' })).status).not.toBe(200);
  });

  test('a triage that raises one assumption text twice is refused with a sentence and makes nothing', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const twice = {
      ...CLEAR,
      emergency: true,
      clarity: {
        answers: { ...CLEAR.clarity.answers, approachKnown: false, noBlockingUnknowns: false },
        goalUnclear: false,
      },
      discovery: ['investigation'],
      assumptions: [
        { text: 'the queue is the cause', blocking: true },
        { text: 'the queue is the cause', blocking: false },
      ],
    };

    const refused = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: twice },
      ...owner,
    });

    expect(refused.status).toBe(400);
    expect(refused.json<{ error: string }>().error).toContain('"the queue is the cause" is raised twice');
    expect((await store.childrenOf([made.id as never])).length).toBe(0);
  });

  test('refusals are answered with their code: a bad body, a missing task, a stage the table refuses, failed', async () => {
    const { host } = await boot();
    const made = await makeTask(host);
    const triage = (id: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}/triage`, { body: body as never, ...owner });
    const stage = (id: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}/stage`, { body: body as never, ...owner });

    expect((await triage(made.id, { triage: { kind: 'nope' } })).status).toBe(400);
    expect((await triage(made.id, {})).status).toBe(400);
    expect((await triage('F999', { triage: CLEAR })).status).toBe(404);
    expect((await triage('nonsense', { triage: CLEAR })).status).toBe(400);
    expect((await stage(made.id, { stage: 'spec' })).status).toBe(400);
    await triage(made.id, { triage: CLEAR });
    const jump = await stage(made.id, { stage: 'done' });
    expect(jump.status).toBe(400);
    expect(jump.json<{ error: string }>().error).toContain('no-such-move');
    const failed = await stage(made.id, { stage: 'failed' });
    expect(failed.status).toBe(400);
    expect(failed.json<{ error: string }>().error).toContain('only by the scheduler');
    expect((await stage(made.id, { stage: 'nonsense' })).status).toBe(400);
    expect((await stage(made.id, { stage: 'spec', extra: 1 })).status).toBe(400);
  });

  test('a ferret with no standing on the task is refused, its owner ferret is not', async () => {
    const { host } = await boot();
    const made = await makeTask(host);

    const stranger = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers: as('ferret:nobody'),
    });
    expect(stranger.status).toBe(403);

    const holder = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers: as('ferret:f1'),
    });
    expect(holder.status).toBe(200);
  });

  test('a triage that is refused leaves no child, and one that is accepted makes exactly one (clear, then emergency)', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const triage = (body: unknown, id = 'a') =>
      host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
        body: body as never,
        headers: { ...as('owner'), 'x-fy-request-id': id },
      });

    expect((await triage({ triage: CLEAR }, 'clear')).status).toBe(200);
    const emergency = await triage({ triage: { ...CLEAR, emergency: true } }, 'emergency');

    expect(emergency.status).toBe(200);
    expect(emergency.json<Answer>().made.length).toBe(1);
    const parent = await store.get(made.id as never);
    expect(parent?.dependsOn.length).toBe(1);
    expect((await store.childrenOf([made.id as never])).length).toBe(1);

    // The same two requests again answer the FIRST write each time, whatever was triaged since.
    const replayClear = await triage({ triage: CLEAR }, 'clear');
    expect(replayClear.json<Answer>().route).toBe('spec');
    expect(replayClear.json<Answer>().made).toEqual([]);
    const replayEmergency = await triage({ triage: { ...CLEAR, emergency: true } }, 'emergency');
    expect(replayEmergency.json<Answer>().route).toBe('mitigate-first');
    expect(replayEmergency.json<Answer>().made).toEqual(emergency.json<Answer>().made);
    expect((await store.childrenOf([made.id as never])).length).toBe(1);
  });

  test('a one-word 200-character title still makes its child: the generated title fits the title schema', async () => {
    const { host } = await boot();
    const long = 'x'.repeat(200);
    const made = await makeTask(host, { title: long });

    const emergency = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: { ...CLEAR, emergency: true } },
      ...owner,
    });

    expect(emergency.status).toBe(200);
    const child = emergency.json<Answer>().made[0]?.id ?? '';
    const read = await host.request('GET', `/v1/board/tasks/${child}`, owner);
    expect(read.json<{ task: { title: string } }>().task.title.length).toBeLessThanOrEqual(200);
  });

  test('a discovery that fanned out waits on its own children, and a task that is not its own is refused', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const stranger = await makeTask(host, { title: 'Somebody else' });
    const kid = await makeTask(host, { title: 'Add logging', parent: { id: made.id } });
    const partly = {
      ...CLEAR,
      clarity: {
        ...CLEAR.clarity,
        answers: { ...CLEAR.clarity.answers, approachKnown: false, noBlockingUnknowns: false },
      },
      assumptions: [{ text: 'the queue is the cause', blocking: true }],
      discovery: ['investigation'],
    };
    const post = (path: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${made.id}/${path}`, { body: body as never, ...owner });
    await triagedBefore(store, made.id, partly as TriageRecord);
    const fan = (children: string[]) => ({
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children } },
    });

    const refused = await post('stage', fan([stranger.id]));
    const fanned = await post('stage', fan([kid.id]));
    const clear = await post('stage', {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'] },
    });

    expect(refused.status).toBe(400);
    expect(fanned.status).toBe(200);
    expect((await store.get(made.id as never))?.dependsOn).toMatchObject([
      { task: { id: kid.id }, until: 'done-after' },
    ]);
    expect(clear.status).toBe(409);
    expect(clear.json<{ code: string }>().code).toBe('blocked-by');
  });

  test('a retried request carrying the same id answers the first one and writes nothing more', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const headers = { ...as('owner'), 'x-fy-request-id': 'click-1' };

    const first = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, { body: { triage: CLEAR }, headers });
    const second = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers,
    });

    expect([first.status, second.status]).toEqual([200, 200]);
    const stored = await store.get(made.id as never);
    expect(stored?.history.filter(event => event.type === 'triaged').length).toBe(1);
  });

  test('a replay answers the response the first write gave, never the task as a later write left it (G7)', async () => {
    const { host } = await boot();
    const made = await makeTask(host);
    await host.request('POST', `/v1/board/tasks/${made.id}/triage`, { body: { triage: CLEAR }, ...owner });
    const headers = { ...as('owner'), 'x-fy-request-id': 'to-built' };
    const stage = (name: string, withHeaders = owner) =>
      host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: { stage: name }, ...withHeaders });

    await yes(host, made.id);
    const first = await stage('built', { headers });
    await stage('done');
    const again = await stage('built', { headers });

    expect(first.json<Answer>().task.work?.stage).toBe('built');
    expect(again.json<Answer>().task.work?.stage).toBe('built');
    expect((await host.request('GET', `/v1/board/tasks/${made.id}`, owner)).json<Answer>().task.work?.stage).toBe(
      'done',
    );
  });

  test('a fan-out is held by the children it STORED: built, or an edge deleted, does not release it (G2, G3)', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const kid = await makeTask(host, { title: 'Add logging', parent: { id: made.id } });
    const partly = {
      ...CLEAR,
      clarity: {
        ...CLEAR.clarity,
        answers: { ...CLEAR.clarity.answers, approachKnown: false, noBlockingUnknowns: false },
      },
      assumptions: [{ text: 'the queue is the cause', blocking: true }],
      discovery: ['investigation'],
    };
    const post = (id: string, path: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}/${path}`, { body: body as never, ...owner });
    await triagedBefore(store, made.id, partly as TriageRecord);
    await post(kid.id, 'triage', { triage: { ...CLEAR, kind: 'make' } });
    await post(made.id, 'stage', {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children: [kid.id] } },
    });
    const clear = {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'] },
    };

    // the child is built (not done), and the edge is deleted
    expect((await post(kid.id, 'stage', { stage: 'spec' })).status).toBe(200);
    await yes(host, kid.id);
    expect((await post(kid.id, 'stage', { stage: 'built' })).status).toBe(200);
    const undepend = await host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'undepend', task: { id: kid.id }, reason: 'not needed' } as never,
      ...owner,
    });
    const held = await post(made.id, 'stage', clear);
    expect(undepend.status).toBe(200);
    expect(held.status).toBe(409);
    expect((await store.get(made.id as never))?.work?.discovery?.outcome?.outcome).toBe('fanned-out');

    expect((await post(kid.id, 'stage', { stage: 'done' })).status).toBe(200);
    expect((await post(made.id, 'stage', clear)).status).toBe(200);
  });
});

// 3492 round 5
describe('board daemon half: archived boards and waits that are already there (Work E2, round 5)', () => {
  const folder = '/work/badge';

  /** A registered project on the PR flow with its lanes confirmed, whose archive the test can switch on and off. */
  const onProject = async () => {
    const real = fakeProjects({ folders: [folder] } as never);
    const state = { archived: false };
    const projects = {
      ...real,
      find: async (id: Parameters<typeof real.find>[0]) => {
        const found = await real.find(id);
        return found === undefined || !state.archived ? found : { ...found, archivedAt: '2026-12-18T09:00:00.000Z' };
      },
    } as typeof real;
    const world = await boot({ uses: { projects } });
    const registered = await real.register({ kind: 'existing-folder', path: folder });
    if (!registered.ok) throw new Error(registered.error.message);
    const projectId = registered.value.id;
    for (const [action, extra, key] of [
      ['propose', { template: 'pr', renames: {} }, 'lanes-propose'],
      ['confirm', { version: 1 }, 'lanes-confirm'],
    ] as const) {
      await world.host.request('POST', `/v1/board/projects/${projectId}/lanes`, {
        body: { action, ...extra } as never,
        headers: { ...as('owner'), 'x-fy-request-id': key },
      });
      await world.host.settle();
    }
    return { ...world, projectId, state };
  };

  test('an archived project refuses a triage that would make a child and a stage move, and makes no child (403)', async () => {
    const { host, store, projectId, state } = await onProject();
    const first = await makeTask(host, { projectId, title: 'First' });
    const second = await makeTask(host, { projectId, title: 'Second' });
    expect(
      (await host.request('POST', `/v1/board/tasks/${second.id}/triage`, { body: { triage: CLEAR }, ...owner })).status,
    ).toBe(200);
    const note = (id: string) =>
      host.request('POST', `/v1/board/tasks/${id}`, { body: { action: 'note', text: 'hello' } as never, ...owner });
    state.archived = true;

    const ordinary = await note(first.id);
    const emergency = await host.request('POST', `/v1/board/tasks/${first.id}/triage`, {
      body: { triage: { ...CLEAR, emergency: true } },
      ...owner,
    });
    const moved = await host.request('POST', `/v1/board/tasks/${second.id}/stage`, {
      body: { stage: 'spec' },
      ...owner,
    });

    expect(ordinary.status).toBe(403);
    expect(emergency.status).toBe(403);
    expect(emergency.json<{ error: string }>().error).toContain('is archived');
    expect(moved.status).toBe(403);
    expect((await store.childrenOf([first.id as never])).length).toBe(0);
    expect((await store.get(first.id as never))?.work.stage).toBe('triage');
    expect((await store.get(second.id as never))?.work?.stage).toBe('spec');
    state.archived = false;
    expect(
      (await host.request('POST', `/v1/board/tasks/${second.id}/stage`, { body: { stage: 'spec' }, ...owner })).status,
    ).toBe(200);
  });

  test('a fan-out behind an owner-overridden spec-after wait is refused and records nothing; blockedBy and the stored task agree', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const kid = await makeTask(host, { title: 'Add logging', parent: { id: made.id } });
    const partly = {
      ...CLEAR,
      clarity: {
        ...CLEAR.clarity,
        answers: { ...CLEAR.clarity.answers, approachKnown: false, noBlockingUnknowns: false },
      },
      assumptions: [{ text: 'the queue is the cause', blocking: true }],
      discovery: ['investigation'],
    };
    const post = (path: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${made.id}/${path}`, { body: body as never, ...owner });
    await triagedBefore(store, made.id, partly as TriageRecord);
    const depended = await host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'depend', task: { id: kid.id }, until: 'spec-after', override: { reason: 'go ahead' } } as never,
      ...owner,
    });
    expect(depended.status).toBe(200);

    const fanned = await post('stage', {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children: [kid.id] } },
    });
    const view = await host.request('GET', `/v1/board/tasks/${made.id}`, owner);
    const stored = await store.get(made.id as never);
    const clear = await post('stage', {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'] },
    });

    expect(fanned.status).toBe(400);
    expect(fanned.json<{ error: string }>().error).toContain(
      `already waits on &${kid.id} (spec-after, overridden by the owner)`,
    );
    expect(stored?.work?.discovery?.outcome).toBeNull();
    expect(stored?.dependsOn).toMatchObject([{ task: { id: kid.id }, until: 'spec-after' }]);
    expect(view.json<{ task: { blockedBy: unknown[] } }>().task.blockedBy).toEqual([]);
    // Nothing was recorded, so a clear is not held by a fan-out nobody can see: the board and the record agree.
    expect(clear.status).toBe(200);
  });
});
